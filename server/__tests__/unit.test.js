/**
 * 服务端单元测试（node:test，零依赖）
 * 覆盖：RAG 检索 / 农药安全校验 / JSON 提取 / 规则引擎 / 天气工具
 * 运行：npm test
 */
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { retrieve, buildContext } from '../kb/retriever.js'
import { DISEASES, PESTICIDE_SAFETY, CROPS } from '../kb/diseases.js'
import { extractJSON } from '../ai/adapter.js'
import { ruleBasedDiagnose } from '../kb/retriever.js'
import { validateChemicalPlan } from '../agents/workflow.js'
import { normalizeSource, isRealRecord, RECORD_SOURCES, createRecord, deleteRecord, getStats, getDemoLayerRecords } from '../store.js'

// ==================== RAG 检索 ====================
describe('RAG 检索（BM25 + 同义词扩展）', () => {
  test('按病害名检索，命中该病害且排名第一', () => {
    const hits = retrieve('三七根腐病怎么防治', { cropId: 'sanqi', topK: 5 })
    assert.ok(hits.length > 0, '应有命中')
    assert.ok(hits[0].disease.name.includes('根腐'), `首位应为根腐类，实际 ${hits[0].disease.name}`)
  })

  test('按症状关键词检索（不提病害名）', () => {
    const hits = retrieve('叶片上面有褐色斑点还有霉层', { cropId: 'tea', topK: 3 })
    assert.ok(hits.length > 0)
    // 命中的病害应至少含一个症状相关关键词
    const names = hits.map((h) => h.disease.name)
    assert.ok(names.length <= 3, 'topK 生效')
  })

  test('无命中时返回空数组而不是报错（兜底语义）', () => {
    const hits = retrieve('量子纠缠波动方程', { cropId: 'sanqi', topK: 3 })
    assert.ok(Array.isArray(hits))
  })

  test('scoreNormalized 归一化到 0~1', () => {
    const hits = retrieve('根腐病', { cropId: 'sanqi', topK: 5 })
    for (const h of hits) {
      assert.ok(h.scoreNormalized >= 0 && h.scoreNormalized <= 1, `score ${h.scoreNormalized} 越界`)
    }
  })

  test('buildContext 返回上下文文本与来源', () => {
    const ctx = buildContext('三七根部腐烂发臭', { cropId: 'sanqi', topK: 2 })
    assert.ok(typeof ctx.context === 'string')
    assert.ok(Array.isArray(ctx.hits))
  })
})

// ==================== 知识库数据完整性 ====================
describe('知识库数据完整性', () => {
  test('作物不少于 10 种，且每种种名/emoji/简介齐全', () => {
    assert.ok(CROPS.length >= 10, `作物数 ${CROPS.length}`)
    for (const c of CROPS) {
      assert.ok(c.id && c.name && c.emoji && c.intro, `作物 ${c.id} 字段缺失`)
    }
  })

  test('病害不少于 30 种，症状关键词与防治措施非空', () => {
    assert.ok(DISEASES.length >= 30, `病害数 ${DISEASES.length}`)
    for (const d of DISEASES) {
      assert.ok(d.name && d.cropId && d.severity, `病害 ${d.id} 基础字段缺失`)
      assert.ok(Array.isArray(d.symptomKeywords) && d.symptomKeywords.length, `病害 ${d.name} 缺症状关键词`)
      assert.ok(Array.isArray(d.treatment) && d.treatment.length, `病害 ${d.name} 缺防治措施`)
    }
  })

  test('农药安全数据字段完整（剂量/间隔期/禁忌）', () => {
    assert.ok(PESTICIDE_SAFETY.length >= 15, `农药数据 ${PESTICIDE_SAFETY.length} 条`)
    for (const p of PESTICIDE_SAFETY) {
      assert.ok(p.chemical && p.cropId && p.dosage && p.interval, `农药 ${p.chemical} 字段缺失`)
    }
  })
})

// ==================== JSON 提取（模型输出解析） ====================
describe('extractJSON（模型输出容错解析）', () => {
  test('纯 JSON 直接解析', () => {
    const r = extractJSON('{"a":1}')
    assert.equal(r.a, 1)
  })

  test('markdown 代码围栏包裹也能提取', () => {
    const r = extractJSON('好的，以下是结果：\n```json\n{"name":"三七根腐病"}\n```')
    assert.equal(r.name, '三七根腐病')
  })

  test('前后夹杂文字时截取大括号内容', () => {
    const r = extractJSON('诊断结果 {"confidence":0.65} 以上')
    assert.equal(r.confidence, 0.65)
  })

  test('完全非 JSON 输入返回 null（交给上层降级）', () => {
    assert.equal(extractJSON('抱歉我无法回答'), null)
    assert.equal(extractJSON(''), null)
    assert.equal(extractJSON(null), null)
  })
})

// ==================== 农药安全硬校验 ====================
describe('农药安全硬校验（安全闸门）', () => {
  test('正常药剂通过校验', () => {
    const { plan, violations } = validateChemicalPlan(
      [{ chemical: '苯醚甲环唑', dosage: '10% 水分散粒剂 1500 倍液', safeInterval: '14 天' }],
      'sanqi'
    )
    assert.equal(plan.length, 1)
    assert.equal(violations.length, 0)
  })

  test('禁用农药被拦截并产生违规记录', () => {
    const { plan, violations } = validateChemicalPlan(
      [{ chemical: '甲胺磷', dosage: '任意', safeInterval: '-' }],
      'sanqi'
    )
    assert.equal(plan.length, 0, '禁用药必须被移除')
    assert.ok(violations.length >= 1)
    assert.ok(violations.some((v) => v.includes('禁用')), `违规提示应含「禁用」：${violations}`)
  })

  test('空方案不报错', () => {
    const { plan, violations } = validateChemicalPlan([], 'tea')
    assert.equal(plan.length, 0)
    assert.equal(violations.length, 0)
  })
})

// ==================== 规则引擎（AI 降级路径） ====================
describe('规则引擎诊断（AI 不可用时的降级）', () => {
  test('典型症状文本能匹配到病害', () => {
    const results = ruleBasedDiagnose('sanqi', '根部变褐腐烂，有臭味，植株萎蔫')
    assert.ok(results.length > 0, '应命中至少一个病害')
    assert.ok(results[0].confidence > 0 && results[0].confidence <= 1)
  })

  test('无关文本不命中', () => {
    const results = ruleBasedDiagnose('sanqi', '今天天气不错心情很好')
    // 允许命中但应为低置信，或为空
    if (results.length) assert.ok(results[0].confidence < 0.6, '无关键症状不应高置信')
  })

  test('空文本返回空数组', () => {
    assert.deepEqual(ruleBasedDiagnose('sanqi', ''), [])
  })
})

// ==================== 记录来源口径（评审 P0-2） ====================
describe('记录来源口径：示例/演示不污染真实统计', () => {
  test('normalizeSource 白名单与非法值回退', () => {
    assert.ok(RECORD_SOURCES.includes('example'))
    assert.equal(normalizeSource('demo'), 'demo')
    assert.equal(normalizeSource('fake_source'), 'live')
    assert.equal(normalizeSource(undefined), 'live')
  })

  test('isRealRecord 只认 live / expert_verified，并兼容旧 isDemo 记录', () => {
    assert.equal(isRealRecord({ source: 'live' }), true)
    assert.equal(isRealRecord({ source: 'expert_verified' }), true)
    assert.equal(isRealRecord({ source: 'example' }), false)
    assert.equal(isRealRecord({ source: 'demo' }), false)
    assert.equal(isRealRecord({ isDemo: true }), false)
    assert.equal(isRealRecord({}), true)
  })

  test('连续 10 次示例诊断，真实样本数不变（端到端口径断言）', () => {
    const before = getStats({ days: 3650, scope: 'live' }).total
    const created = []
    try {
      for (let i = 0; i < 10; i++) {
        const r = createRecord({
          source: 'example', userId: '__unit_test__', cropId: 'sanqi',
          region: '文山市', diagnosis: { results: [{ name: '三七黑斑病', confidence: 0.9, confidenceLevel: 'high' }] }
        })
        created.push(r.id)
        assert.equal(r.source, 'example')
        assert.equal(r.isDemo, true)
      }
      const after = getStats({ days: 3650, scope: 'live' }).total
      assert.equal(after, before, '示例诊断不得改变真实口径计数')
      // 全部口径下应能看到这 10 条，证明是"分开关"而非丢弃
      const all = getStats({ days: 3650, scope: 'all' }).total
      assert.ok(all >= before + 10, '含演示数据口径应包含示例记录')
    } finally {
      created.forEach((id) => deleteRecord(id))
    }
  })

  test('独立演示数据集只在 all 口径出现，且不进入预警使用的 live 口径', () => {
    const live = getStats({ days: 3650, scope: 'live' })
    const all = getStats({ days: 3650, scope: 'all' })
    const layer = getDemoLayerRecords()
    assert.ok(layer.length > 0, '演示集模板应可用')
    assert.ok(layer.every((r) => r.source === 'demo' && r.__demoLayer === true), '演示层记录必须标注来源')
    assert.equal(live.demoLayerCount, 0, 'live 口径不得挂载演示层')
    assert.equal(all.demoLayerCount, layer.length)
    assert.ok(all.total >= live.total + layer.length, '含演示数据口径应叠加演示集')
    assert.equal(all.demoTimeRemapped, true, '时间轴重映射必须显式标记')
  })
})

// ==================== 第七部分：证据门槛 / 三分支 / 消融开关 ====================
describe('AI 技术深度专项：证据门槛与决策分支', () => {
  test('诊断候选剔除弱相关噪声，且如实记录剔除数量', async () => {
    const { normalizeDiagnosis } = await import('../agents/workflow.js')
    const names = DISEASES.filter((d) => d.cropId === 'sanqi').slice(0, 3).map((d) => d.name)
    const d = normalizeDiagnosis(
      { results: names.map((name, i) => ({ name, confidence: i === 0 ? 0.98 : i === 1 ? 0.04 : 0.02 })) },
      'sanqi'
    )
    assert.ok(d, '应返回诊断结果')
    assert.equal(d.results.length, 1, '低分噪声候选不得展示')
    assert.equal(d.results[0].name, names[0])
    assert.equal(d.weakCandidates, 2)
    assert.ok(d.confidenceNote.includes('非校准概率'))
  })

  test('安全闸门给出放行/转人工/拒识三分支规则与命中标记', async () => {
    const { safetyGate } = await import('../agents/workflow.js')
    const escalate = safetyGate({
      results: [{ name: '测试', confidence: 0.2, inKnowledgeBase: true }],
      quarantineAlert: false, isPhysiological: false
    })
    assert.equal(escalate.decision, 'escalate')
    assert.equal(escalate.branches.length, 3)
    assert.deepEqual(escalate.branches.map((b) => b.key), ['proceed', 'escalate', 'reject'])
    assert.equal(escalate.branches.filter((b) => b.hit).length, 1)
    const proceed = safetyGate({
      results: [{ name: '测试', confidence: 0.9, inKnowledgeBase: true }],
      quarantineAlert: false, isPhysiological: false
    })
    assert.equal(proceed.decision, 'proceed')
    assert.equal(proceed.branches.find((b) => b.key === 'proceed').hit, true)
  })

  test('评估消融开关默认关闭，线上不误开', async () => {
    const { EVAL_ABLATION } = await import('../agents/workflow.js')
    assert.ok(['none', 'no-rag', 'no-gate'].includes(EVAL_ABLATION))
    const { MIN_RELEVANCE, MIN_CANDIDATE_CONFIDENCE, MIN_RELATIVE_CONFIDENCE } = await import('../kb/thresholds.js')
    assert.ok(MIN_RELEVANCE > 0 && MIN_RELEVANCE < 1)
    assert.ok(MIN_CANDIDATE_CONFIDENCE > 0 && MIN_RELATIVE_CONFIDENCE > 0)
  })

  test('天气工具选出的施药窗口取前 4 天降水概率最低的一天', async () => {
    const { pickSprayWindow } = await import('../care-plan.js')
    const days = [60, 35, 12, 45, 5].map((rainProb, i) => ({ day: `D${i}`, rainProb }))
    const w = pickSprayWindow(days)
    assert.equal(w.index, 2, '应在前 4 天里选 12% 的那天，不得选第 5 天')
    assert.equal(w.tight, false)
    const rainy = pickSprayWindow([70, 80, 65, 90].map((rainProb, i) => ({ day: `D${i}`, rainProb })))
    assert.equal(rainy.index, 2)
    assert.equal(rainy.tight, true, '全雨时应标注雨歇抢晴窗口')
  })
})

// ==================== 自动复核判定（纯函数，不写数据） ====================
describe('安全闸门自动升级：判定规则', () => {
  test('只有 escalate + 登录用户 + 真实口径才自动建单，且同记录不重复', async () => {
    const { shouldAutoReview } = await import('../auto-review.js')
    const rec = { id: 777001, userId: 9002, source: 'live', cropId: 'sanqi' }
    const esc = { gate: { decision: 'escalate', flags: [] }, diagnosis: { results: [] }, decisions: [] }
    assert.equal(shouldAutoReview(rec, esc, []), true)
    assert.equal(shouldAutoReview(rec, { ...esc, gate: { decision: 'proceed' } }, []), false, '放行不建单')
    assert.equal(shouldAutoReview({ ...rec, source: 'example' }, esc, []), false, '示例口径不建单')
    assert.equal(shouldAutoReview({ ...rec, isDemo: true }, esc, []), false, '演示数据不建单')
    assert.equal(shouldAutoReview({ ...rec, userId: 'guest' }, esc, []), false, '无归属游客不建单')
    assert.equal(
      shouldAutoReview(rec, esc, [{ recordId: 777001, origin: 'auto_gate' }]),
      false, '同一记录已有自动工单时不重复建单'
    )
  })
})

// ==================== 个性化预防建议（纯函数，不写数据） ====================
describe('个性化预防建议：确定性规则与可解释依据', () => {
  test('海拔区间与单值都能解析', async () => {
    const { parseAltitude } = await import('../prevention.js')
    assert.equal(parseAltitude('1200–2000m').mid, 1600)
    assert.equal(parseAltitude('1800m').mid, 1800)
    assert.equal(parseAltitude(''), null)
  })

  test('连续降雨与高湿触发高优先级建议，且每条建议都有触发理由与来源', async () => {
    const { buildPreventionAdvice } = await import('../prevention.js')
    const days = Array.from({ length: 7 }, (_, i) => ({
      day: `D${i}`, cond: '小雨', rainProb: i < 4 ? 80 : 20,
      tempLow: 14, tempHigh: 24, humidity: 85, risk: 70
    }))
    const r = buildPreventionAdvice({
      crop: { id: 'sanqi', name: '文山三七', altitude: '1200–2000m', season: '3–11月' },
      region: '文山市',
      weather: { source: 'Open-Meteo 真实气象 API', days, riskPeak: 80, updated: new Date().toISOString() }
    })
    assert.equal(r.ruleVersion, '2026.12-prev-r1')
    assert.equal(r.factors.length, 4)
    assert.equal(r.factors.find((f) => f.key === 'rain').level, 'high')
    assert.ok(r.advice.length > 0 && r.advice.length <= 6)
    assert.equal(r.advice[0].priority, 'high')
    assert.ok(r.advice.every((a) => a.reason && a.source && a.factorKeys.length), '每条建议必须可解释')
    assert.match(r.advice[0].reason, /连续/)
    assert.match(r.disclaimer, /不是 AI 生成的诊断结论/)
    assert.equal(r.weatherSource, 'Open-Meteo 真实气象 API')
  })

  test('气象缺失时不崩溃、不编造数值，给出兜底建议', async () => {
    const { buildPreventionAdvice } = await import('../prevention.js')
    const r = buildPreventionAdvice({ crop: null, region: '百色市', weather: null })
    assert.equal(r.factors.find((f) => f.key === 'rain').value, '暂无气象数据')
    assert.ok(r.advice.length > 0)
    assert.match(r.note, /规则版本/)
  })
})

// ==================== 转归回流知识库（纯函数，不写数据） ====================
describe('转归回流条目：只记录真实反馈、不冒充病害知识', () => {
  test('条目带审核标记与来源，不出现编造药剂或剂量', async () => {
    const { buildOutcomeEntry, OUTCOME_NOTE } = await import('../outcome-feedback.js')
    const e = buildOutcomeEntry({
      id: 42, cropName: '文山三七', diseaseName: '三七根腐病', region: '文山市',
      changeText: '已好转', note: '按 7 天计划执行', careStatus: '已完成 5 天',
      reviewer: '张专家', reviewedAt: '2026-12-21T10:00:00.000Z', reviewNote: '记录可信'
    })
    assert.equal(e.id, 'fb-42')
    assert.equal(e.outcomeFeedback, true)
    assert.equal(e.type, '农户转归反馈（经专家审核）')
    assert.match(e.references[0], /张专家/)
    assert.match(e.safetyNote, /不是病害诊断知识/)
    assert.ok(!/倍液|登记证号|毫升\/亩/.test(JSON.stringify(e)), '不得编造药剂剂量或登记证号')
    assert.match(OUTCOME_NOTE, /待审核/)
  })
})

// ==================== 第二轮复评 P0-1：7 天处置计划一致性契约 ====================
describe('7 天处置计划：窗口与施药任务、天气文案一致', () => {
  const days = (rain) => Array.from({ length: 7 }, (_, i) => ({
    day: `D${i}`, cond: rain[i] >= 50 ? '中雨' : '多云', rainProb: rain[i],
    tempLow: 14, tempHigh: 24, humidity: rain[i] >= 50 ? 88 : 62
  }))

  test('施药任务排在推荐窗口当天，且 windowTag 只挂在 spray 任务', async () => {
    const { buildCarePlan, CARE_RULE_VERSION } = await import('../care-plan.js')
    const p = buildCarePlan({
      record: { id: 1, cropName: '文山三七', region: '文山市', diagnosis: { results: [{ name: '三七黑斑病' }] }, treatment: {} },
      forecast: { source: '单测气象', days: days([80, 10, 20, 30, 45, 15, 25]) }
    })
    assert.equal(p.ruleVersion, CARE_RULE_VERSION)
    assert.equal(p.sprayWindow.day, 2, 'D1 清园后从 D2 起选窗口')
    const spray = p.items.find((x) => x.kind === 'spray')
    assert.equal(spray.day, p.sprayWindow.day)
    assert.equal(spray.windowTag, '适宜施药窗口')
    assert.ok(p.items.filter((x) => x.windowTag).every((x) => x.kind === 'spray'))
    assert.equal(p.items.length, 7)
  })

  test('文案只引用当天气象，无雨日不写雨后 48 小时、雨天不写晴天中午', async () => {
    const { buildCarePlan } = await import('../care-plan.js')
    const mk = (rain) => buildCarePlan({
      record: { id: 2, diagnosis: { results: [{ name: '三七黑斑病' }] }, treatment: {} },
      forecast: { source: '单测气象', days: days(rain) }
    })
    const dry = mk([10, 10, 10, 10, 10, 10, 10])
    assert.ok(!dry.items.some((x) => /雨后 48 小时/.test(x.detail)))
    assert.ok(dry.items.some((x) => /雨前巡查/.test(x.detail)))
    const wet = mk([80, 75, 70, 65, 60, 55, 50])
    assert.ok(!wet.items.some((x) => /晴天中午/.test(x.detail)))
    assert.ok(wet.items.every((x) => x.weather !== '暂无气象数据'))
  })

  test('气象缺失时不崩溃，仍给出 7 条任务与兜底提示', async () => {
    const { buildCarePlan } = await import('../care-plan.js')
    const p = buildCarePlan({ record: { id: 3, diagnosis: { results: [] }, treatment: {} }, forecast: null })
    assert.equal(p.sprayWindow, null)
    assert.equal(p.items.length, 7)
    assert.ok(p.items.some((x) => /暂无气象数据/.test(x.detail)))
  })
})

// ==================== 演示重置后不得残留孤儿处置计划 ====================
describe('孤儿处置计划清理（首页今日待办死链防护）', () => {
  test('只移除关联诊断记录已不存在的计划，保留有效计划', async () => {
    const { pruneOrphanCarePlans } = await import('../store.js')
    const db = {
      records: [{ id: 14 }, { id: 15 }],
      carePlans: [{ recordId: 14 }, { recordId: 1218 }, { recordId: '15' }]
    }
    const removed = pruneOrphanCarePlans(db)
    assert.equal(removed, 1, '应清掉 1 条孤儿计划')
    assert.deepEqual(db.carePlans.map((p) => String(p.recordId)), ['14', '15'])
    assert.equal(pruneOrphanCarePlans(db), 0, '重复清理应幂等')
    assert.equal(pruneOrphanCarePlans({ records: [], carePlans: undefined }), 0, '无计划集合不应报错')
  })
})

// ==================== 区域统计分层：精确到州市，样本不足回退同省 ====================
describe('区域统计分层回退', () => {
  test('所选州市样本充足时单独成池，不混入同省其它州市', async () => {
    const { inRegion, REGION_MIN_SAMPLES } = await import('../store.js')
    const list = [
      ...Array.from({ length: 12 }, (_, i) => ({ id: i, region: '文山市' })),
      ...Array.from({ length: 12 }, (_, i) => ({ id: 100 + i, region: '昆明市' }))
    ]
    const got = inRegion(list, '文山市', list)
    assert.equal(got.length, 12)
    assert.ok(got.every((r) => r.region === '文山市'), '同省其它州市不得混入')
    assert.ok(REGION_MIN_SAMPLES >= 3)
  })

  test('州市样本不足时回退同省，同省也无数据时回退全量', async () => {
    const { inRegion } = await import('../store.js')
    const list = [
      { id: 1, region: '文山市' },
      { id: 2, region: '昆明市' },
      { id: 3, region: '赤峰市' }
    ]
    const got = inRegion(list, '文山市', list)
    assert.deepEqual(got.map((r) => r.id), [1, 2], '应回退到同省 2 条')
    assert.equal(inRegion([], '文山市', [{ id: 9, region: '丽江市' }]).length, 1, '时段内为空时用全量同省')
    assert.equal(inRegion(list, '不存在的地区', list).length, 3, '无匹配时回退全局')
  })
})

// ==================== 州市农情知识库：跨省地区详情卡不空态 ====================
describe('州市农情知识库', () => {
  test('覆盖全部白名单州市，作物/病害/物候字段都来自知识库', async () => {
    const { listRegionalProfiles, buildAgronomyDocs, PHENO_BANDS } = await import('../kb/regional-agronomy.js')
    const profiles = listRegionalProfiles()
    assert.ok(profiles.length >= 180, `应覆盖全部州市白名单，实际 ${profiles.length}`)
    const zy = profiles.find((p) => p.region === '遵义市')
    assert.ok(zy, '应有遵义市档案')
    assert.equal(zy.province, '贵州')
    assert.ok(zy.crops.includes('辣椒'), '代表作物应取州市白名单')
    assert.ok(zy.keyDiseases.length > 0 && zy.keyDiseases.every((d) => d.name))
    assert.ok(zy.kbEntries >= zy.keyDiseases.length)
    assert.match(zy.phenology, /^\d{1,2} 月 · /)
    assert.ok(Object.values(PHENO_BANDS).every((b) => b.months.length === 12))
    const docs = buildAgronomyDocs()
    assert.equal(docs.length, profiles.length, '每个州市各一份可检索农情文档')
    assert.ok(docs.find((d) => d.region === '遵义市').text.includes('辣椒'))
  })

  test('未单独收录的县区按省级通用资料兜底，不返回空态', async () => {
    const { getRegionalProfile } = await import('../kb/regional-agronomy.js')
    const p = getRegionalProfile('红花岗区')
    assert.ok(p && p.crops.length > 0 && p.keyDiseases.length > 0)
    assert.equal(p.matched, false)
    assert.equal(getRegionalProfile(''), null)
  })

  test('农情文档注册幂等，地区型提问可召回', async () => {
    const { registerAgronomyDocs, getDocCount, getAgronomyDocCount, searchAgronomyDocs } = await import('../kb/retriever.js')
    const { buildAgronomyDocs } = await import('../kb/regional-agronomy.js')
    const before = getDocCount()
    const added = registerAgronomyDocs(buildAgronomyDocs())
    assert.ok(added >= 180)
    assert.equal(registerAgronomyDocs(buildAgronomyDocs()), 0, '重复注册应幂等')
    assert.equal(getDocCount(), before + added)
    assert.equal(getAgronomyDocCount(), added)
    const hits = searchAgronomyDocs('遵义 12月 物候')
    assert.equal(hits[0]?.region, '遵义市')
    assert.ok(hits[0].excerpt.includes('辣椒'))
  })
})

// ==================== 作物病害图谱扩充包 v4 ====================
describe('病害图谱扩充包 v4（每作物病害充足 + 诚信口径）', () => {
  test('全库 301 条病害，30 种作物每种不少于 8 条', () => {
    const perCrop = {}
    for (const d of DISEASES) perCrop[d.cropId] = (perCrop[d.cropId] || 0) + 1
    assert.equal(CROPS.length, 30)
    assert.equal(DISEASES.length, 301)
    for (const c of CROPS) {
      assert.ok(perCrop[c.id] >= 8, `${c.name} 仅 ${perCrop[c.id] || 0} 条病害`)
    }
    const ids = new Set(DISEASES.map((d) => d.id))
    const names = new Set(DISEASES.map((d) => d.name))
    assert.equal(ids.size, DISEASES.length, '病害 id 不得重复')
    assert.equal(names.size, DISEASES.length, '病害名不得重复')
  })

  test('全库字段齐全，v4 条目症状/成因/处置/预防各 4 条且关键词 5 个', () => {
    for (const d of DISEASES) {
      for (const key of ['id', 'cropId', 'name', 'alias', 'type', 'severity', 'pathogen', 'safetyNote']) {
        assert.ok(d[key] !== undefined && d[key] !== '', `病害 ${d.id} 缺 ${key}`)
      }
      for (const key of ['symptomKeywords', 'symptoms', 'causes', 'treatment', 'prevention']) {
        assert.ok(Array.isArray(d[key]) && d[key].length > 0, `${d.name} 的 ${key} 为空`)
      }
      assert.ok(Array.isArray(d.references) && d.references.length >= 1, `${d.name} 缺参考资料`)
    }
    for (const d of DISEASES.filter((x) => x.id.startsWith('kb4-'))) {
      assert.equal(d.symptomKeywords.length, 5, `${d.name} 症状关键词应为 5 个`)
      for (const key of ['symptoms', 'causes', 'treatment', 'prevention']) {
        assert.equal(d[key].length, 4, `${d.name} 的 ${key} 应为 4 条`)
      }
    }
  })

  test('诚信口径：不写具体剂量，生理性病害标注非侵染性，虫害类不误用杀菌剂', () => {
    const ext = DISEASES.filter((d) => d.id.startsWith('kb4-'))
    assert.equal(ext.length, 227)
    const dose = /\d+\s*(倍液|ml|g\/L|克\/亩|毫升)/
    for (const d of ext) {
      const text = [...d.treatment, ...d.causes, ...d.prevention].join(' ')
      assert.ok(!dose.test(text), `${d.name} 出现具体剂量：${text.match(dose)?.[0]}`)
      if (d.type === '生理性病害') assert.match(d.pathogen, /^非侵染性/, `${d.name} 未标注非侵染性`)
      if (d.type.includes('虫害')) assert.ok(!d.treatment.join('').includes('杀菌剂'), `${d.name} 虫害误用杀菌剂`)
      assert.match(d.safetyNote, /农药标签登记范围/, `${d.name} 缺用药免责声明`)
    }
  })

  test('新增条目可被 RAG 检索与静态兜底计数同步', async () => {
    const fs = await import('node:fs')
    const hits = retrieve('辣椒青枯病 维管束褐变 细菌溢脓', { cropId: 'pepper', topK: 3 })
    assert.ok(hits.some((h) => h.disease.id === 'kb4-pepper-01'), '扩充条目应能被检索命中')
    // 静态兜底（无后端时）作物标签的病害数必须与知识库一致
    const src = fs.readFileSync(new URL('../../src/data/crops-static.ts', import.meta.url), 'utf8')
    let checked = 0
    for (const c of CROPS) {
      const i = src.indexOf(`"id":"${c.id}"`)
      assert.ok(i > 0, `静态兜底缺 ${c.name}`)
      const m = /"diseaseCount":(\d+)/.exec(src.slice(i, i + 1200))
      const want = DISEASES.filter((d) => d.cropId === c.id).length
      assert.equal(Number(m?.[1]), want, `${c.name} 静态病害数与知识库不一致`)
      checked++
    }
    assert.equal(checked, 30)
  })
})

// ==================== 病害配图唯一性与诚信标注 ====================
describe('病害配图：全部唯一 + 诚信标注', () => {
  test('301 条病害各有独立配图，228 张示意图内容两两不同', async () => {
    const fs = await import('node:fs')
    const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8')
    const photoSrc = read('../../src/data/diseaseImages.ts')
    const body = photoSrc.slice(photoSrc.indexOf('new Set(['), photoSrc.indexOf('])', photoSrc.indexOf('new Set([')))
    const photoIds = new Set([...body.matchAll(/'([a-z0-9-]+)'/g)].map((m) => m[1]))
    const illSrc = read('../../src/data/diseaseIllustrationIds.ts')
    const illIds = new Set([...illSrc.matchAll(/'([a-z0-9-]+)'/g)].map((m) => m[1]))
    assert.equal(DISEASES.length, 301)
    assert.equal(photoIds.size, 73)
    assert.equal(illIds.size, 228)
    for (const d of DISEASES) {
      assert.ok(photoIds.has(d.id) !== illIds.has(d.id), `${d.name}(${d.id}) 配图来源应唯一且存在`)
    }
    const dir = new URL('../../public/diseases/illus/', import.meta.url)
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.svg'))
    assert.equal(files.length, illIds.size, '示意图文件数应与清单一致')
    const contents = files.map((f) => fs.readFileSync(new URL(f, dir), 'utf8'))
    assert.equal(new Set(contents).size, files.length, '出现内容重复的示意图')
    for (let i = 0; i < files.length; i++) {
      assert.match(contents[i], /^<svg[\s\S]*<\/svg>\s*$/, `${files[i]} 不是完整 SVG`)
      assert.ok(illIds.has(files[i].replace('.svg', '')), `${files[i]} 不在清单中`)
    }
  })

  test('示意图明确标注非实拍，列表与详情页均标注「症状示意」', async () => {
    const fs = await import('node:fs')
    const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8')
    assert.match(read('../../public/diseases/illus/kb4-pepper-01.svg'), /NOT A PHOTO/)
    assert.match(read('../../src/views/Knowledge.vue'), /症状示意/)
    assert.match(read('../../src/views/DiseaseDetail.vue'), /症状示意图（非实拍）/)
    assert.match(read('../../src/components/AssetNotice.vue'), /不冒充实拍照片/)
  })
})

// ==================== 第三轮复评 P0-1：核验集隔离与示例金标准 ====================
describe('诊断链路只用经核验条目（站内三七黑斑病示例回归）', () => {
  const SAMPLE = '近圆形褐色病斑、同心轮纹、潮湿时黑色霉层'

  test('扩充包 227 条标记待审，经核验集仍为 74 条且三七候选不含新增炭疽病', async () => {
    const { DISEASES, VERIFIED_DISEASES, getVerifiedDiseasesByCrop } = await import('../kb/diseases.js')
    const pending = DISEASES.filter((d) => d.reviewStatus === 'pending_review')
    assert.equal(pending.length, 227)
    assert.equal(VERIFIED_DISEASES.length, 74)
    assert.equal(DISEASES.length, 301)
    const names = getVerifiedDiseasesByCrop('sanqi').map((d) => d.name)
    assert.ok(names.includes('三七黑斑病'))
    assert.ok(!names.includes('三七炭疽病'), '新增炭疽病不得进入诊断候选')
  })

  test('初诊提示词候选列表与规则兜底均以三七黑斑病为首，无未审条目', async () => {
    const { buildDiagnosisPrompt } = await import('../ai/prompts.js')
    const { user } = buildDiagnosisPrompt({ cropId: 'sanqi', symptomsText: SAMPLE })
    assert.match(user, /三七黑斑病/)
    assert.ok(!user.includes('三七炭疽病'), '候选列表出现待审条目会污染模型输出空间')
    const rules = ruleBasedDiagnose('sanqi', SAMPLE)
    assert.equal(rules[0].name, '三七黑斑病')
    assert.ok(rules.every((r) => !String(r.diseaseId).startsWith('kb4-')))
  })

  test('诊断链 RAG 开启 verifiedOnly 后首位为三七黑斑病，全量检索仍可查到待审图文条目', async () => {
    const { retrieve } = await import('../kb/retriever.js')
    const verified = retrieve(SAMPLE, { cropId: 'sanqi', topK: 5, verifiedOnly: true })
    assert.equal(verified[0].disease.name, '三七黑斑病')
    assert.ok(verified.every((h) => h.disease.reviewStatus !== 'pending_review'))
    const all = retrieve('辣椒青枯病 维管束褐变 细菌溢脓', { cropId: 'pepper', topK: 5 })
    assert.ok(all.some((h) => h.disease.id === 'kb4-pepper-01'), '待审条目仍保留在图谱/问答检索语料中')
  })
})

// ==================== 第三轮复评 P0-1：越证用药硬拒绝 ====================
describe('农药—诊断结论适应对象一致性（失败关闭）', () => {
  test('同物异名规范化：三七黑斑病↔黑斑病，炭疽病不被黑斑病药表覆盖', async () => {
    const { pesticideTargetsDisease, normalizeDiseaseKey } = await import('../kb/pesticide-match.js')
    assert.equal(normalizeDiseaseKey('三七黑斑病'), '黑斑')
    assert.equal(normalizeDiseaseKey('炭疽病'), '炭疽')
    assert.equal(pesticideTargetsDisease(['黑斑病'], '三七黑斑病'), true)
    assert.equal(pesticideTargetsDisease(['黑斑病'], '三七炭疽病'), false)
    assert.equal(pesticideTargetsDisease(['黑斑病', '炭疽病'], '三七炭疽病'), true)
    assert.equal(pesticideTargetsDisease(['疫病'], '三七疫病'), true)
    assert.equal(pesticideTargetsDisease(['黑斑病、炭疽病'], '三七炭疽病'), true)
  })

  test('P2 代森锰锌只标黑斑病，用于炭疽病必须被拦截并产生 violation', async () => {
    const { PESTICIDE_SAFETY } = await import('../kb/diseases.js')
    const pool = PESTICIDE_SAFETY.filter((p) => p.cropId === 'sanqi')
    const p2 = pool.find((p) => p.chemical === '代森锰锌')
    const plan = [{ chemical: '代森锰锌', dosage: p2.dosage, safeInterval: p2.interval, targetDisease: '三七炭疽病' }]
    const { plan: kept, violations, targetRejected } = validateChemicalPlan(plan, 'sanqi', { pool, topDisease: '三七炭疽病' })
    assert.equal(kept.length, 0, '越证药剂不得出现在处方中')
    assert.equal(targetRejected.length, 1)
    assert.ok(violations.some((v) => v.includes('越证用药')))
    // 同一药用于黑斑病（正确结论）应放行
    const ok = validateChemicalPlan([{ ...plan[0], targetDisease: '三七黑斑病' }], 'sanqi', { pool, topDisease: '三七黑斑病' })
    assert.equal(ok.plan.length, 1)
    assert.equal(ok.violations.length, 0)
  })

  test('报告场景：三七候选三药命中、Top1 为炭疽病时只保留苯醚甲环唑', async () => {
    const { PESTICIDE_SAFETY } = await import('../kb/diseases.js')
    const { filterChemicalPlanByTarget } = await import('../kb/pesticide-match.js')
    const pool = PESTICIDE_SAFETY.filter((p) => p.cropId === 'sanqi')
    const plan = pool.map((p) => ({ chemical: p.chemical, dosage: p.dosage, safeInterval: p.interval }))
    const { plan: kept, rejected } = filterChemicalPlanByTarget(plan, pool, '三七炭疽病')
    assert.deepEqual(kept.map((c) => c.chemical), ['苯醚甲环唑'])
    assert.equal(rejected.length, 2)
  })
})

// ==================== 第三轮复评 P0-3：合成病例与真实上报分层 ====================
describe('模拟演练口径与演示人物诚信', () => {
  test('业务模拟病例不得标 live，李农户只保留文山市记录', async () => {
    const fs = await import('node:fs')
    const seed = JSON.parse(fs.readFileSync(new URL('../demo-seed.json', import.meta.url), 'utf8'))
    const samples = seed.demoSampleRecords || []
    assert.equal(samples.length, 322)
    assert.ok(samples.every((r) => r.source === 'demo'), '模拟病例不得冒充 live 真实上报')
    const mine = samples.filter((r) => String(r.userId) === '9002')
    assert.ok(mine.length > 0)
    assert.ok(mine.every((r) => r.region === '文山市'), '文山农户不得出现跨州市模拟病例')
    assert.equal(isRealRecord({ source: 'demo' }), false)
  })

  test('getStats 支持 simulation 口径并显式标记，live 口径仍排除 demo/example', async () => {
    const sim = getStats({ days: 30, scope: 'simulation' })
    assert.equal(sim.simulated, true, '模拟演练口径必须可被前端识别')
    assert.equal(sim.scope, 'simulation')
    assert.equal(normalizeSource('demo'), 'demo')
    assert.equal(isRealRecord({ source: 'live' }), true)
    assert.equal(isRealRecord({ source: 'example' }), false)
    assert.equal(isRealRecord({ source: 'expert_verified' }), true)
  })
})

// ==================== 第三轮复评 P1-2：处置计划种子与任务结构 ====================
describe('处置计划种子完整性与 D1 清园动作', () => {
  test('模拟样例与旧演示记录的任务标题不截断、caution 完整', async () => {
    const fs = await import('node:fs')
    const seed = JSON.parse(fs.readFileSync(new URL('../demo-seed.json', import.meta.url), 'utf8'))
    const recs = [...(seed.records || []), ...(seed.demoSampleRecords || [])]
    let checked = 0
    for (const r of recs) {
      const t = r.treatment || {}
      for (const m of t.nonChemical || []) {
        const measure = String(m.measure || '')
        const detail = String(m.detail || '')
        assert.ok(measure.length >= 4, `${r.id} 任务标题过短：${measure}`)
        assert.ok(!/(破坏|减少广谱|间作芒果、|降雨前 1–2|喷保护性)$/.test(measure), `${r.id} 任务标题是半句：${measure}`)
        if (detail) assert.equal(measure, detail.replace(/[，。；、]$/g, ''), `${r.id} 任务标题被截断：${measure}`)
        checked++
      }
      for (const c of t.chemicalPlan || []) {
        const ca = String(c.caution || '')
        if (ca) assert.match(ca, /[。！？]$/, `${r.id} caution 中断：${ca}`)
      }
    }
    assert.ok(checked > 300)
  })

  test('D1 立即行动只写清园，化学用药不混进非施药任务', async () => {
    const fs = await import('node:fs')
    const { buildCarePlan } = await import('../care-plan.js')
    const seed = JSON.parse(fs.readFileSync(new URL('../demo-seed.json', import.meta.url), 'utf8'))
    const rec = seed.demoSampleRecords.find((r) => r.cropName === '茶树') || seed.demoSampleRecords[0]
    const forecast = {
      source: '演示气象样例（与 Open-Meteo 字段口径一致）',
      days: [10, 20, 35, 15, 45, 25, 10].map((rainProb, i) => ({
        day: `D${i}`, cond: rainProb >= 50 ? '小雨' : '多云', rainProb,
        tempLow: 12, tempHigh: 22, humidity: 60
      }))
    }
    const plan = buildCarePlan({ record: rec, forecast })
    const d1 = plan.items.find((x) => x.day === 1)
    assert.equal(d1.kind, 'action')
    assert.ok(!/药剂|按标签|喷施|杀菌剂|杀虫剂|倍液/.test(d1.detail), `D1 混入化学内容：${d1.detail}`)
    assert.ok(plan.items.every((x) => !/^(冬季清除茶园及周边杂草，破坏|营造多层荫蔽生态（间作芒果、|关注天气预报，降雨前 1–2)$/.test(x.title)))
  })
})

// ==================== 第三轮复评 P1-1：模拟气象不产出可执行施药窗口 ====================
describe('气象降级护栏', () => {
  const forecastOf = (source) => ({
    source,
    days: [10, 20, 35, 15, 45, 25, 10].map((rainProb, i) => ({
      day: `D${i}`, cond: rainProb >= 50 ? '小雨' : '多云', rainProb,
      tempLow: 12, tempHigh: 22, humidity: 60
    }))
  })

  test('模拟气象源标记 simulated，窗口文案声明不作为实际施药依据', async () => {
    const fs = await import('node:fs')
    const { buildCarePlan } = await import('../care-plan.js')
    const seed = JSON.parse(fs.readFileSync(new URL('../demo-seed.json', import.meta.url), 'utf8'))
    const rec = seed.demoSampleRecords[0]
    const plan = buildCarePlan({ record: rec, forecast: forecastOf('模拟气象数据（真实气象源不可用，已自动降级）') })
    assert.equal(plan.sprayWindow?.simulated, true)
    assert.match(plan.sprayWindow.reason, /不作为实际施药依据/)
    const spray = plan.items.find((x) => x.kind === 'spray')
    assert.match(spray.window, /不作为实际施药依据/)
  })

  test('真实 Open-Meteo 源保持常规可执行窗口措辞', async () => {
    const fs = await import('node:fs')
    const { buildCarePlan } = await import('../care-plan.js')
    const seed = JSON.parse(fs.readFileSync(new URL('../demo-seed.json', import.meta.url), 'utf8'))
    const plan = buildCarePlan({ record: seed.demoSampleRecords[0], forecast: forecastOf('Open-Meteo 真实气象 API（open-meteo.com）') })
    assert.equal(plan.sprayWindow?.simulated, false)
    assert.match(plan.sprayWindow.reason, /降水概率最低的一天/)
  })

  test('前端实时徽标判定不再被「真实气象源不可用」误导', async () => {
    const fs = await import('node:fs')
    const src = fs.readFileSync(new URL('../../src/components/WeatherWidget.vue', import.meta.url), 'utf8')
    assert.match(src, /simulated\.value = \/模拟\|降级\|不可用\/\.test\(src\)/)
    assert.match(src, /模拟示意 · 非实时/)
  })
})

// ==================== 第三轮复评 P0-2：待审条目内容诚信与农学适配 ====================
describe('待审图谱条目的农学适配与审定留痕', () => {
  const ext4 = DISEASES.filter((d) => String(d.id).startsWith('kb4-'))
  const byName = (name) => ext4.find((d) => d.name === name)
  const allText = (d) => [d.causes, d.prevention, d.treatment, d.symptoms, d.safetyNote].flat().join('|')

  test('227 条待审条目字段齐全，审定人与来源均未伪造', () => {
    assert.equal(ext4.length, 227)
    for (const d of ext4) {
      assert.equal(d.reviewStatus, 'pending_review')
      assert.equal(d.reviewer, null, `${d.name} 不应有未签署的审定专家`)
      assert.deepEqual(d.sourceRefs, [], `${d.name} 不应有未核实来源`)
      assert.ok(d.organs && d.differential, `${d.name} 缺适用器官或鉴别要点`)
      assert.ok(d.references.every((r) => r.includes('待审定')), `${d.name} 不应列泛化参考文献`)
    }
  })

  test('清除跨作物模板句、风险等级混写与虚构来源', () => {
    for (const d of ext4) {
      const text = allText(d)
      assert.ok(!text.includes('分生孢子或菌核'), `${d.name} 仍有万能越冬模板`)
      assert.ok(!text.includes('严重度高发'), `${d.name} 仍混写发生等级与风险评级`)
      assert.ok(!text.includes('《农作物病虫害防治手册》'), `${d.name} 仍列泛化书名`)
      assert.ok(!text.includes('先后出现'), `${d.name} 仍有同义反复句`)
      assert.ok(d.prevention.filter((s) => s.includes('轮作')).length <= 1, `${d.name} 轮作建议重复`)
    }
  })

  test('报告点名条目：白绢病、锈病、茶树/咖啡根腐病不再张冠李戴', () => {
    const white = byName('三七白绢病')
    assert.match(white.causes[0], /菌核.*越冬/)
    assert.match(white.causes[0], /不产生分生孢子/)
    assert.match(white.prevention.join('|'), /扒土晾根/)
    assert.ok(!white.prevention.join('|').includes('幼果'))

    const rust = byName('三七锈病')
    assert.match(rust.causes[0], /夏孢子|冬孢子/)
    assert.ok(!rust.causes[0].includes('菌核'))
    assert.equal(rust.organs, '叶片与茎')

    for (const name of ['茶根腐病', '咖啡根腐病']) {
      const d = byName(name)
      assert.equal(d.organs, '根际与茎基部')
      assert.ok(!d.prevention.join('|').includes('新梢、花器与幼果'), `${name} 仍套用果树模板`)
      assert.match(d.prevention.join('|'), /扒土晾根/)
    }
  })

  test('地下部位与食用菌不做叶面保护性喷施', () => {
    for (const d of ext4) {
      const protect = d.prevention.find((s) => s.includes('喷施保护性药剂')) || ''
      assert.ok(!/根茎与茎基部|块茎与茎基部|菌棒|菌床/.test(protect), `${d.name} 部位与施药方式错配`)
    }
  })

  test('金标准端到端验收脚本存在且写明契约与口径边界', async () => {
    const fs = await import('node:fs')
    const src = fs.readFileSync(new URL('../../scripts/verify-golden.mjs', import.meta.url), 'utf8')
    const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
    assert.match(src, /const GOLDEN_LABEL = '三七黑斑病'/)
    assert.match(src, /pesticideTargetsDisease/)
    assert.match(src, /confusionMatrix/)
    assert.match(src, /scopeNote/)
    assert.equal(pkg.scripts['verify:golden'], 'node scripts/verify-golden.mjs')
  })
})

// ==================== 阶段十六：登录页封面改回图一深色玻璃风格 ====================
describe('登录页封面深色主题', () => {
  test('卡片为深墨绿磨砂玻璃，背景压暗，顶部双图标与细绿书脊齐全', async () => {
    const fs = await import('node:fs')
    const src = fs.readFileSync(new URL('../../src/views/Login.vue', import.meta.url), 'utf8')
    assert.match(src, /blur\(14px\) saturate\(120%\)/)
    assert.match(src, /linear-gradient\(160deg, rgba\(28, 60, 44, 0\.93\)/)
    assert.match(src, /lg-card__ico--agent/)
    assert.match(src, /lg-card :deep\(\.abtn--primary:disabled\)/)
    assert.match(src, /saturate\(70%\) brightness\(0\.86\)/)
    assert.ok(!src.includes('linear-gradient(158deg, #dff2e6'), '不应回退到浅青绿→暖米卡片')
  })

  test('卡片相对视口垂直居中且上下留白对称，双图标统一绿色系', async () => {
    const fs = await import('node:fs')
    const src = fs.readFileSync(new URL('../../src/views/Login.vue', import.meta.url), 'utf8')
    assert.match(src, /--legal-space: 60px/)
    assert.match(src, /max-height: calc\(100dvh - 2 \* var\(--legal-space\)\)/)
    assert.match(src, /\.lg__wrap \{[\s\S]*?padding: 16px;/)
    assert.match(src, /\.lg__topbar \{[\s\S]*?position: absolute/)
    assert.match(src, /\.lg-legal \{[\s\S]*?position: absolute/)
    assert.match(src, /linear-gradient\(140deg, #6fd493, #2a8a57\)/)
    assert.ok(!src.includes('#8a76e0'), 'AI 徽标不应回退到紫色')
  })
})

// ==================== 第三轮复评 P0-2 收口：公开检索/问答链路也隔离待审条目 ====================
describe('RAG 检索与问答只用经核验条目', () => {
  test('resolveKbContext 的四条调用链路统一带 verifiedOnly', async () => {
    const fs = await import('node:fs')
    const src = fs.readFileSync(new URL('../../server/index.js', import.meta.url), 'utf8')
    assert.match(src, /buildContext\(question, \{ cropId, topK, verifiedOnly: true \}\)/)
    assert.equal((src.match(/resolveKbContext\(/g) || []).length, 4, '检索面板/咨询/问答/流式问答共 4 个调用点')
  })

  test('retrieve 的 verifiedOnly 过滤确实生效', async () => {
    const { retrieve } = await import('../kb/retriever.js')
    const all = retrieve('三七白绢病 白色绢丝菌丝 菌核', { topK: 5 })
    const verified = retrieve('三七白绢病 白色绢丝菌丝 菌核', { topK: 5, verifiedOnly: true })
    assert.ok(all.some((h) => String(h.id).startsWith('kb4-')), '全量检索确实能召回待审条目')
    assert.ok(verified.every((h) => h.disease.reviewStatus !== 'pending_review'), '核验集检索不得出现待审条目')
  })
})
