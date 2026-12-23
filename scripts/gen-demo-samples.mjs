/**
 * 生成演示环境的「真实链路样例」与闭环演示样本，写入 server/demo-seed.json 的独立键。
 *
 * 设计要点：
 *  - 样例不写进 seed.records，避免被 getDemoLayerRecords() 当成演示层再次叠加（口径重复计数）；
 *  - 由 store.ensureDemoSamples() 注入业务库，source=demo（业务模拟层，非真实上报），带 seedBatch 便于识别/对齐/清理；
 *  - 时间用相对当前时间的偏移生成，服务端启动时会再次平移对齐，保证赛事期间始终落在近 14 天窗口；
 *  - 所有字段来自 seed 模板（真实图片、症状、防治方案、trace），不编造药剂与剂量。
 *
 * 运行：node scripts/gen-demo-samples.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildOutcomeEntry } from '../server/outcome-feedback.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SEED = path.join(__dirname, '../server/demo-seed.json')
export const SAMPLE_BATCH = '2026.12-realcase-r1'

const seed = JSON.parse(fs.readFileSync(SEED, 'utf-8'))
const templates = seed.records.filter((r) => r.diagnosis?.results?.[0]?.name)
const byDisease = new Map()
for (const t of templates) {
  const name = t.diagnosis.results[0].name
  if (!byDisease.has(name)) byDisease.set(name, [])
  byDisease.get(name).push(t)
}

// 伪随机（固定种子，保证可复现）
let s = 20261223
const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
const pick = (arr) => arr[Math.floor(rnd() * arr.length)]
const bjDate = (ts) => new Date(ts + 8 * 3600 * 1000).toISOString().slice(0, 10)

/** 需要覆盖的州市与主导病害：保证每个区域池都越过预警阈值（≥20 次、单一病害 ≥5 例） */
const GROUPS = [
  // 贵州：遵义设为红色（高占比 + 高转人工率），用于展示分级规则上限
  { region: '遵义市', total: 26, lead: '马铃薯晚疫病', leadCount: 14, reviewRate: 0.55 },
  { region: '毕节市', total: 22, lead: '烟草黑胫病', leadCount: 9 },
  // 云南（各州市独立成池，切换地区能看出差异）
  { region: '文山市', total: 24, lead: '三七疫病', leadCount: 10 },
  { region: '昆明市', total: 22, lead: '草莓灰霉病', leadCount: 6 },
  { region: '曲靖市', total: 22, lead: '马铃薯早疫病', leadCount: 9 },
  { region: '普洱市', total: 22, lead: '茶毛虫', leadCount: 5 },
  { region: '大理市', total: 22, lead: '蓝莓灰霉病', leadCount: 9 },
  { region: '丽江市', total: 22, lead: '核桃黑斑病', leadCount: 9 },
  // 各省独立池
  { region: '赤峰市', total: 22, lead: '玉米大斑病', leadCount: 9 },
  { region: '延边州', total: 22, lead: '稻瘟病', leadCount: 5 },
  { region: '万州区', total: 22, lead: '柑橘炭疽病', leadCount: 9 },
  { region: '百色市', total: 22, lead: '芒果炭疽病', leadCount: 9 },
  { region: '雅安市', total: 30, lead: '黄瓜霜霉病', leadCount: 5, reviewRate: 0.2 },
  { region: '汉中市', total: 22, lead: '葡萄霜霉病', leadCount: 9 }
]
const TOTAL_COUNT = GROUPS.reduce((s, g) => s + g.total, 0)

// 演示人物一人一产区：李农户（9002，文山市）只保留文山当地记录；
// 其它州市的模拟病例分给虚构角色，不冒充同一农户的跨省档案
const REMOTE_USER_POOL = ['u_2003', 'u_3001', 'u_3003', 'u_1013', 'u_1007', 'u_3002']
const now = Date.now()
const SPAN_DAYS = 13.5
let idx = 0
let idSeq = 20000
const samples = []

/** 把旧模板里的 Agent 名称同步为第二轮复评后的口径 */
const normalizeTrace = (trace = []) =>
  trace.map((t) => ({
    ...t,
    agent: String(t.agent || '')
      .replace('初诊 Agent', '视觉识别 Agent')
      .replace(/用药(指导|生成) Agent/, '个体化处置解释与复诊 Agent')
  }))

/**
 * 第三轮复评 P1-2：演示种子处置字段完整性护栏
 *  - 任务标题不按字符数截半句：measure 用完整 detail（前端换行即可）
 *  - D1「清除发病中心」只保留清园动作，化学用药内容不混装进非施药任务
 *  - caution 补句号，避免字段在词中间中断
 */
const CHEM_RE = /按标签|药剂|喷|施药|杀菌剂|杀虫剂|戊唑醇|茚虫威|联苯菊酯|白僵菌|连防|倍液/
const sanitizeTreatment = (rec) => {
  const t = rec.treatment || {}
  for (const m of t.nonChemical || []) {
    if (m.detail) m.measure = String(m.detail).replace(/[，。；、]$/g, '')
  }
  for (const a of t.immediateActions || []) {
    if (CHEM_RE.test(String(a.detail || ''))) {
      a.action = '清园并摘除病残体'
      a.detail = '及时摘除病叶、病株并带出田外集中处理，压低发病中心；具体用药只在后续施药窗口按农药标签执行。'
    }
  }
  for (const c of t.chemicalPlan || []) {
    const ca = String(c.caution || '')
    if (ca && !/[。！？]$/.test(ca)) c.caution = ca + '。'
  }
}

const makeOne = (tpl, region, at, i, reviewRate = 0.36) => {
  const conf = Number((0.55 + rnd() * 0.38).toFixed(2))
  const needReview = rnd() < reviewRate
  const totalMs = 8500 + Math.floor(rnd() * 9000)
  const r = JSON.parse(JSON.stringify(tpl))
  sanitizeTreatment(r)
  r.id = idSeq++
  r.createdAt = new Date(at).toISOString()
  r.userId = region === '文山市' ? '9002' : pick(REMOTE_USER_POOL)
  r.region = region
  // 业务模拟病例不是真实上报，标注 demo 并由「模拟演练模式」单独统计
  r.source = 'demo'
  r.seedBatch = SAMPLE_BATCH
  delete r.isDemo
  delete r.__demoLayer
  r.diagnosis.results[0].confidence = conf
  r.diagnosis.results[0].confidenceLevel = conf >= 0.8 ? 'high' : conf >= 0.65 ? 'medium' : 'low'
  r.gate = {
    flags: needReview ? ['low_confidence'] : [],
    needHumanReview: needReview,
    decision: needReview ? 'review' : 'proceed'
  }
  r.meta = { totalMs, usedFallback: rnd() < 0.08, aiConfigured: true }
  r.trace = normalizeTrace(r.trace)
  if (Array.isArray(r.trace) && r.trace.length) {
    const share = Math.round(totalMs / r.trace.length)
    r.trace = r.trace.map((t) => ({ ...t, durationMs: share }))
  }
  return r
}

// 先收集任务再洗牌：同一州市/病害必须分散到整个时间窗，
// 否则连续生成会让 22 条样例挤在一两天里，看板「每日诊断趋势」仍是空态。
const tasks = []
for (const g of GROUPS) {
  const leadTpls = byDisease.get(g.lead) || []
  const pool = templates.filter((t) => t.diagnosis.results[0].name !== g.lead)
  for (let k = 0; k < g.total; k++) {
    const tpl = k < g.leadCount ? pick(leadTpls.length ? leadTpls : pool) : pick(pool)
    tasks.push({ tpl, region: g.region, reviewRate: g.reviewRate ?? 0.36 })
  }
}
for (let i = tasks.length - 1; i > 0; i--) {
  const j = Math.floor(rnd() * (i + 1))
  ;[tasks[i], tasks[j]] = [tasks[j], tasks[i]]
}
tasks.forEach((task, i) => {
  const at = now - (i / tasks.length) * SPAN_DAYS * 86400000 - rnd() * 3600000
  samples.push(makeOne(task.tpl, task.region, at, i, task.reviewRate))
  idx++
})
samples.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
console.log(`生成真实链路样例 ${samples.length} 条，覆盖 ${GROUPS.length} 个州市`)

// ==================== 闭环演示样本 ====================
// 只提供「素材」，实际注入与时间对齐由 store.ensureDemoSamples() 完成。
const anchor = (n) => samples[Math.floor(samples.length * (n / 100))]
const caseRec = (r, patch) => ({
  seedBatch: SAMPLE_BATCH,
  recordId: r.id,
  userId: r.userId,
  cropName: r.cropName,
  region: r.region,
  image: r.image || r.imageUrl || '',
  diseaseName: r.diagnosis.results[0].name,
  ...patch
})

const verifiedCases = [
  caseRec(anchor(12), {
    id: 91001, reviewRequestId: 382, aiDisease: '三七黑斑病', finalDisease: '三七黑斑病',
    labelCorrected: false, expertName: '张启铭', reviewStatus: 'expert_verified', source: 'expert_verified',
    opinion: '病斑呈同心轮纹、中央凹陷，与黑斑病特征吻合；已圈选病斑并留存原图，用药以登记标签为准。',
    annotations: [{ x: 0.42, y: 0.36, w: 0.18, h: 0.16, label: '同心轮纹病斑' }]
  }),
  caseRec(anchor(34), {
    id: 91002, reviewRequestId: 983, aiDisease: '三七疫病', finalDisease: '三七黑斑病',
    labelCorrected: true, expertName: '张启铭', reviewStatus: 'expert_verified', source: 'expert_verified',
    opinion: 'AI 初诊疫病，但病斑轮纹与黑霉层更符合黑斑病，已纠正标签并保留原诊断快照供回溯。',
    annotations: [{ x: 0.3, y: 0.48, w: 0.2, h: 0.18, label: '轮纹与黑色霉层' }]
  }),
  caseRec(anchor(58), {
    id: 91003, reviewRequestId: 366, aiDisease: '柑橘溃疡病', finalDisease: '柑橘溃疡病',
    labelCorrected: false, expertName: '李慧敏', reviewStatus: 'expert_verified', source: 'expert_verified',
    opinion: '叶背病斑隆起呈火山口状、带黄晕，符合溃疡病典型症状，注意与疮痂病区分。',
    annotations: [{ x: 0.55, y: 0.3, w: 0.16, h: 0.15, label: '火山口状病斑' }]
  }),
  caseRec(anchor(76), {
    id: 91004, reviewRequestId: 374, aiDisease: '马铃薯早疫病', finalDisease: '马铃薯晚疫病',
    labelCorrected: true, expertName: '王建国', reviewStatus: 'expert_verified', source: 'expert_verified',
    opinion: '连续降雨后叶缘出现水渍状斑与白色霉圈，判定为晚疫病，建议加强排水与病残体清理。',
    annotations: [{ x: 0.24, y: 0.55, w: 0.22, h: 0.14, label: '水渍状病斑' }]
  })
]

const followUps = [
  { seedBatch: SAMPLE_BATCH, id: 92001, ...caseRec(anchor(20), {}), change: 'improved', note: '按 7 天计划清园并改善通风，病斑未继续扩展。' },
  { seedBatch: SAMPLE_BATCH, id: 92002, ...caseRec(anchor(45), {}), change: 'stable', note: '阴雨持续，病斑变化不明显，继续观察。' },
  { seedBatch: SAMPLE_BATCH, id: 92003, ...caseRec(anchor(68), {}), change: 'worse', note: '低洼地块病斑增多，已申请专家人工复核。' },
  { seedBatch: SAMPLE_BATCH, id: 92004, ...caseRec(anchor(88), {}), change: 'improved', note: '完成窗口期施药与排水沟疏通，新叶未见病斑。' }
]

const outcomeFeedback = [
  { seedBatch: SAMPLE_BATCH, id: 93001, followUpId: 92001, recordId: anchor(20).id, userId: anchor(20).userId,
    cropName: anchor(20).cropName, diseaseName: anchor(20).diagnosis.results[0].name, region: anchor(20).region,
    changeText: '已好转', careStatus: '7 天任务完成 6 项', note: '清园后通风明显改善', status: 'approved',
    reviewer: '张启铭', reviewNote: '处置记录完整，可作为同类田块参考', source: 'expert_verified' },
  { seedBatch: SAMPLE_BATCH, id: 93002, followUpId: 92002, recordId: anchor(45).id, userId: anchor(45).userId,
    cropName: anchor(45).cropName, diseaseName: anchor(45).diagnosis.results[0].name, region: anchor(45).region,
    changeText: '未见变化', careStatus: '7 天任务完成 4 项', note: '', status: 'pending', reviewer: '', reviewNote: '' },
  { seedBatch: SAMPLE_BATCH, id: 93003, followUpId: 92003, recordId: anchor(68).id, userId: anchor(68).userId,
    cropName: anchor(68).cropName, diseaseName: anchor(68).diagnosis.results[0].name, region: anchor(68).region,
    changeText: '加重了', careStatus: '7 天任务完成 3 项', note: '低洼积水未及时排出', status: 'pending', reviewer: '', reviewNote: '' },
  { seedBatch: SAMPLE_BATCH, id: 93004, followUpId: 92004, recordId: anchor(88).id, userId: anchor(88).userId,
    cropName: anchor(88).cropName, diseaseName: anchor(88).diagnosis.results[0].name, region: anchor(88).region,
    changeText: '已好转', careStatus: '7 天任务完成 7 项', note: '窗口期避开降雨施药', status: 'approved',
    reviewer: '王建国', reviewNote: '气象窗口选择与执行记录一致', source: 'expert_verified' }
]

const reviewReports = [
  { seedBatch: SAMPLE_BATCH, id: 94001, userId: 9001, cropId: 'potato',
    report: { evidence: { sampleCount: 26, region: '遵义市', source: '真实诊断记录（已排除示例/演示数据）' },
      pattern: '连续降雨后马铃薯晚疫病样本占比上升', riskLevel: 'medium',
      suggestions: [{ title: '疏通排水沟', detail: '雨后及时排除低洼积水，降低田间湿度' }],
      nextSeasonFocus: '下一季重点做好排水与病残体清理' } },
  { seedBatch: SAMPLE_BATCH, id: 94002, userId: 9001, cropId: 'sanqi',
    report: { evidence: { sampleCount: 24, region: '文山市', source: '真实诊断记录（已排除示例/演示数据）' },
      pattern: '荫棚湿度偏高时三七疫病与黑斑病易混淆，低把握度病例转人工较多', riskLevel: 'low',
      suggestions: [{ title: '控制荫棚透光率', detail: '保持 8%-12% 透光率并加强通风降湿' }],
      nextSeasonFocus: '持续记录低把握度病例并申请专家复核' } }
]

// 已审核通过的候选必须带上真实的知识条目（启动时由 index.js 注册进检索语料），
// 避免「已并入知识库」却是空 entry 的自相矛盾状态。
for (const it of outcomeFeedback) {
  if (it.status !== 'approved') continue
  const entry = buildOutcomeEntry({ ...it, reviewedAt: it.reviewedAt || new Date().toISOString() })
  it.entry = entry
  it.entryId = entry.id
  it.reviewedAt = it.reviewedAt || new Date().toISOString()
}

seed.demoSampleRecords = samples
seed.demoVerifiedCases = verifiedCases
seed.demoFollowUps = followUps
seed.demoOutcomeFeedback = outcomeFeedback
seed.demoReviewReports = reviewReports
// 处置计划由服务端按当天日期与当前规则版本生成，避免日期过期
seed.demoCarePlanAnchors = [8, 30, 55, 80]

fs.writeFileSync(SEED, JSON.stringify(seed, null, 0))
console.log('已写入', SEED, {
  demoSampleRecords: samples.length,
  demoVerifiedCases: verifiedCases.length,
  demoFollowUps: followUps.length,
  demoOutcomeFeedback: outcomeFeedback.length,
  demoReviewReports: reviewReports.length,
  demoCarePlanAnchors: seed.demoCarePlanAnchors.length
})
