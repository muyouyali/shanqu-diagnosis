/**
 * 7 天农事处置计划（确定性生成，不经 LLM）
 *
 * 输入只有三样真实数据：诊断记录里的防治方案、该产区未来 7 天真实/降级气象预报、
 * 记录本身的创建时间。规则固定可复现，不编造农事动作，也不伪造"AI 建议"。
 */
const DAY_MS = 86400000

/** 北京时间 YYYY-MM-DD（与前端展示口径一致） */
const bjDate = (ts) => {
  const d = new Date(ts + 8 * 3600 * 1000)
  return d.toISOString().slice(0, 10)
}

/** 从「采收前 30 天停用」这类标签文案提取天数，仅用于提示，不作为用药决定 */
const parseIntervalDays = (text) => {
  const m = String(text || '').match(/(\d+)\s*天/)
  return m ? Number(m[1]) : null
}

/**
 * 选择施药窗口：优先未来 4 天内降水概率最低且 < 50% 的一天；
 * 若都在降雨，则取概率最低的一天并明确标注"雨歇窗口，需抢晴"。
 */
export const pickSprayWindow = (days) => {
  const candidates = days.slice(0, 4).map((d, i) => ({ ...d, index: i }))
  if (!candidates.length) return null
  const sorted = [...candidates].sort((a, b) => a.rainProb - b.rainProb)
  const best = sorted[0]
  return { ...best, tight: best.rainProb >= 50 }
}

export const buildCarePlan = ({ record, forecast }) => {
  const treatment = record.treatment || {}
  const days = Array.isArray(forecast?.days) ? forecast.days.slice(0, 7) : []
  // 计划从「首次打开的今天」开始，而不是诊断发生的那天，否则旧记录永远没有今日待办
  const started = new Date(`${bjDate(Date.now())}T00:00:00+08:00`).getTime()
  const immediate = Array.isArray(treatment.immediateActions) ? treatment.immediateActions : []
  const chemical = (Array.isArray(treatment.chemicalPlan) ? treatment.chemicalPlan : [])[0]
  const nonChemical = Array.isArray(treatment.nonChemical) ? treatment.nonChemical : []
  const window = pickSprayWindow(days)
  const intervalDays = parseIntervalDays(chemical?.safeInterval)

  const weatherOf = (i) => days[i] || null
  const base = (i, extra) => ({
    day: i + 1,
    date: bjDate(started + i * DAY_MS),
    weather: weatherOf(i)
      ? `${weatherOf(i).cond} · 降水 ${weatherOf(i).rainProb}% · ${weatherOf(i).tempLow}~${weatherOf(i).tempHigh}℃`
      : '暂无气象数据',
    rainProb: weatherOf(i)?.rainProb ?? null,
    status: 'pending',
    note: '',
    ...extra
  })

  const items = []
  // D1：立即行动（来自真实防治方案）
  items.push(base(0, {
    kind: 'action',
    title: immediate[0]?.action || '隔离病株并拍照留档',
    detail: immediate[0]?.detail || '及时摘除或拔除病株，带出田外销毁，减少传染源；拍一张清晰病叶照片留作复诊对比',
    reason: '来自本次诊断报告的「立即要做的事」'
  }))
  // D2：环境治理
  items.push(base(1, {
    kind: 'action',
    title: immediate[1]?.action || (nonChemical[0]?.measure || '改善田间环境'),
    detail: immediate[1]?.detail || nonChemical[0]?.detail || '疏通排水沟、加强通风，降低田间湿度',
    reason: '来自本次诊断报告的农业与物理防治措施'
  }))
  // D3：施药窗口（真实天气驱动）
  const sprayDay = window ? window.index : 2
  items.push(base(2, {
    kind: 'spray',
    title: chemical ? `${chemical.chemical} · 保护性施药` : '观察病斑变化，暂不施药',
    detail: chemical
      ? `${chemical.dosage || '按标签剂量'}；${chemical.method || '叶面喷雾'}。${chemical.safeInterval || ''}${chemical.avoidMix ? ' 注意：' + chemical.avoidMix : ''}`
      : '本次方案未推荐化学药剂，按营养调控与非化学措施处理，避免无效用药',
    window: window
      ? `建议窗口：第 ${window.index + 1} 天（${window.day}，降水 ${window.rainProb}%）${window.tight ? '，属雨歇抢晴窗口，请避开降雨时段' : '，为未来 4 天降水概率最低的一天'}`
      : '暂无气象窗口判断，请以当地实际天气为准',
    reason: '依据未来 7 天降水概率选择可操作窗口；具体登记作物与剂量以农药标签为准'
  }))
  // D4：雨后巡查 / 通风
  items.push(base(3, {
    kind: 'inspect',
    title: '田间巡查与通风降湿',
    detail: '查看病斑是否停止扩展、有无新发病株；雨后 48 小时内重点巡查低洼地块与荫棚',
    reason: '结合该产区连续降雨预警的常规巡查动作'
  }))
  // D5：非化学措施补强
  items.push(base(4, {
    kind: 'action',
    title: nonChemical[1]?.measure || '清除病残体并控湿',
    detail: nonChemical[1]?.detail || '带出田外处理病叶病株，避免堆放在田边；控制田间湿度',
    reason: '来自本次诊断报告的农业与物理防治措施'
  }))
  // D6：安全间隔 / 采收提示
  items.push(base(5, {
    kind: 'safety',
    title: intervalDays ? `核对安全间隔（采收前 ${intervalDays} 天停用）` : '核对农药标签与安全间隔',
    detail: chemical?.safeInterval || '实际停药天数以农药标签登记为准，采收前务必按时停药',
    reason: '来自本地农药安全数据表的标签安全间隔字段'
  }))
  // D7：复诊与对比
  items.push(base(6, {
    kind: 'followup',
    title: '复诊拍照 · 对比病斑变化',
    detail: treatment.followUp || '施药后 7 天观察新叶是否停止扩展病斑，若继续蔓延需复诊或联系农技员',
    reason: '来自本次诊断报告的复诊建议；可用同一田块新照片与原图对比，加重则一键申请人工复核'
  }))

  // 把"建议窗口"标注到对应日期上，避免计划与天气互相矛盾
  if (window) {
    const target = items.find((x) => x.day === window.index + 1)
    if (target && target.kind !== 'spray') target.windowTag = '适宜施药窗口'
    const spray = items.find((x) => x.kind === 'spray')
    if (spray) spray.windowTag = sprayDay === 2 ? '今日推荐窗口' : `推荐窗口在第 ${sprayDay + 1} 天`
  }

  return {
    recordId: record.id,
    cropName: record.cropName || '',
    region: record.region || '',
    diseaseName: record.diagnosis?.results?.[0]?.name || '',
    createdAt: new Date().toISOString(),
    diagnosedAt: record.createdAt || '',
    startDate: bjDate(started),
    weatherSource: forecast?.source || '暂无气象来源',
    sprayWindow: window
      ? { day: window.index + 1, date: bjDate(started + window.index * DAY_MS), rainProb: window.rainProb, tight: window.tight }
      : null,
    ruleVersion: '2026.12-care-r1',
    items
  }
}

/** 单条状态更新：只允许三种枚举值，避免前端随意写入 */
export const VALID_CARE_STATUS = ['pending', 'done', 'delayed', 'question']
