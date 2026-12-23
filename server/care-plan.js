/**
 * 7 天农事处置计划（确定性生成，不经 LLM）
 *
 * 输入只有三样真实数据：诊断记录里的防治方案、该产区未来 7 天真实/降级气象预报、
 * 记录本身的创建时间。规则固定可复现，不编造农事动作，也不伪造"AI 建议"。
 *
 * 一致性契约（第二轮复评 P0-1）：
 *  1. 施药任务必定排在推荐窗口当天；窗口从 D2 起算，保证 D1 先完成清园/摘叶。
 *  2. windowTag 只挂在 kind: spray 的任务上，非施药任务永不显示施药窗口标签。
 *  3. 每条任务文案只引用当天真实气象；无雨日不写"雨后 48 小时"，雨天不写"晴天中午"。
 */
const DAY_MS = 86400000
export const CARE_RULE_VERSION = '2026.12-care-r2'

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
  // D1 必须先清园/摘叶，窗口只在 D2 及以后挑选，避免"今天喷还是后天喷"的矛盾
  const rawWindow = pickSprayWindow(days.slice(1))
  const window = rawWindow ? { ...rawWindow, index: rawWindow.index + 1 } : null
  const windowIdx = window ? window.index : 2
  const intervalDays = parseIntervalDays(chemical?.safeInterval)

  const weatherOf = (i) => days[i] || null
  /** 当天是否算雨日：只用预报里的降水概率与天气现象，不臆测 */
  const isRainy = (i) => {
    const w = weatherOf(i)
    if (!w) return null
    return Number(w.rainProb) >= 50 || /雨|雷|阵水/.test(String(w.cond || ''))
  }
  // 模拟气象不得产出「可执行」施药窗口：只保留规则演示语义
  const simulatedForecast = /模拟|降级|演示气象样例|不可用/.test(String(forecast?.source || ''))
  const hasRainInForecast = days.some((_, i) => isRainy(i))
  const rainBefore = (i) => days.slice(0, i).some((_, k) => isRainy(k))
  /** 只引用当天真实气象的一句话，避免模板句与天气打架 */
  const weatherHint = (i) => {
    const w = weatherOf(i)
    if (!w) return '暂无气象数据，请以当地实际天气为准。'
    return `当天预报：${w.cond}，降水 ${w.rainProb}%，${w.tempLow}~${w.tempHigh}℃。`
  }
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

  // 六个非施药任务：detail 在分配到具体日期后再按当天天气定稿
  const otherTasks = [
    {
      kind: 'action',
      title: immediate[0]?.action || '隔离病株并拍照留档',
      detail: (i) => `${immediate[0]?.detail || '及时摘除或拔除病株，带出田外销毁，减少传染源；拍一张清晰病叶照片留作复诊对比'} ${weatherHint(i)}${isRainy(i) ? '当天有雨，择雨隙完成清园，避免带露水搬运病叶。' : ''}`,
      reason: '来自本次诊断报告的「立即要做的事」；D1 先清园，之后才安排施药'
    },
    {
      kind: 'action',
      title: immediate[1]?.action || (nonChemical[0]?.measure || '改善田间环境'),
      detail: (i) => {
        const core = immediate[1]?.detail || nonChemical[0]?.detail || '疏通排水沟、降低田间湿度'
        const vent = isRainy(i)
          ? '当天有雨，只在雨隙短时通风降湿，勿在雨天大开棚膜。'
          : '天气适宜时于中午短时通风降湿。'
        return `${core} ${weatherHint(i)}${vent}`
      },
      reason: '来自本次诊断报告的农业与物理防治措施'
    },
    {
      kind: 'inspect',
      title: '田间巡查与通风降湿',
      detail: (i) => {
        let focus
        if (isRainy(i)) focus = '当天有雨，利用雨隙巡查低洼地块与荫棚积水，避免雨中进地。'
        else if (!hasRainInForecast) focus = '未来 7 天预报无明显降雨，按常规雨前巡查，重点看排水沟与病斑是否停止扩展。'
        else if (rainBefore(i)) focus = '前期有降雨，重点巡查雨后低洼地块与荫棚。'
        else focus = '重点巡查低洼地块与荫棚，留意后续降雨前的排水准备。'
        return `查看病斑是否停止扩展、有无新发病株。${focus} ${weatherHint(i)}`
      },
      reason: '按预报中的实际雨日安排巡查措辞，不使用与天气冲突的固定模板句'
    },
    {
      kind: 'action',
      title: nonChemical[1]?.measure || '清除病残体并控湿',
      detail: (i) => `${nonChemical[1]?.detail || '带出田外处理病叶病株，避免堆放在田边；控制田间湿度'} ${weatherHint(i)}${isRainy(i) ? '当天有雨，病残体及时装袋带出，勿堆在田间。' : ''}`,
      reason: '来自本次诊断报告的农业与物理防治措施'
    },
    {
      kind: 'safety',
      title: intervalDays ? `核对安全间隔（采收前 ${intervalDays} 天停用）` : '核对农药标签与安全间隔',
      detail: () => `${chemical?.safeInterval || '实际停药天数以农药标签登记为准，采收前务必按时停药'} 本条只做标签核对提醒，不新增用药动作。`,
      reason: '来自本地农药安全数据表的标签安全间隔字段；具体以现行农药标签为准'
    },
    {
      kind: 'followup',
      title: '复诊拍照 · 对比病斑变化',
      detail: (i) => `${treatment.followUp || '施药后 7 天观察新叶是否停止扩展病斑，若继续蔓延需复诊或联系农技员'} ${weatherHint(i)}可用同一田块新照片与原图对比，加重则一键申请人工复核。`,
      reason: '来自本次诊断报告的复诊建议；可用同一田块新照片与原图对比，加重则一键申请人工复核'
    }
  ]

  const sprayTask = {
    kind: 'spray',
    title: chemical ? `${chemical.chemical} · 保护性施药` : '观察病斑变化，暂不施药',
    detail: (i) => chemical
      ? `${chemical.dosage || '按标签剂量'}；${chemical.method || '按标签标明的施用部位与方法'}。${chemical.safeInterval || ''}${chemical.avoidMix ? ' 注意：' + chemical.avoidMix : ''} ${weatherHint(i)}本日已排在 D1 清园之后。`
      : `本次方案未推荐化学药剂，按营养调控与非化学措施处理，避免无效用药。${weatherHint(i)}`,
    window: simulatedForecast
      ? '气象源为模拟数据，本窗口仅用于演示规则排布，不作为实际施药依据；请以实时天气、作物生育期与农药标签重新确认时机。'
      : window
        ? `本日即推荐施药窗口（降水 ${window.rainProb}%）${window.tight ? '，属雨歇抢晴窗口，请避开降雨时段' : '，为清园后 4 天内降水概率最低的一天'}；施药任务已排在这一天。`
        : '暂无气象窗口判断，请以当地实际天气为准；施药任务按 D3 兜底排布。',
    windowTag: '适宜施药窗口',
    reason: '窗口由未来 7 天降水概率确定性选出、从 D2 起算以避开 D1 清园；登记作物与剂量以现行农药标签为准'
  }

  // 施药任务占据窗口当天，其余任务按固定顺序填入剩余槽位
  const slots = Array(7).fill(null)
  slots[windowIdx] = sprayTask
  let j = 0
  for (let i = 0; i < 7; i++) if (!slots[i]) slots[i] = otherTasks[j++]
  const items = slots.map((t, i) => {
    const { detail, ...rest } = t
    return base(i, { ...rest, detail: typeof detail === 'function' ? detail(i) : detail })
  })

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
      ? {
          day: window.index + 1,
          date: bjDate(started + window.index * DAY_MS),
          rainProb: window.rainProb,
          tight: window.tight,
          afterDay: 1,
          simulated: simulatedForecast,
          reason: simulatedForecast
            ? '气象源为模拟数据；窗口按演示气象推演，仅用于演示规则，不作为实际施药依据'
            : 'D1 先清园/摘叶，从次日开始的 4 天内选降水概率最低的一天；施药任务已排在该日'
        }
      : null,
    ruleVersion: CARE_RULE_VERSION,
    items
  }
}

/** 单条状态更新：只允许三种枚举值，避免前端随意写入 */
export const VALID_CARE_STATUS = ['pending', 'done', 'delayed', 'question']
