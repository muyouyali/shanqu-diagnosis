/**
 * 转归回流知识库（报告 6.2 尾段）
 *
 * 农户显式授权后，把「复诊结果 + 7 天处置执行情况 + 专家审核意见」
 * 整理成可检索的知识条目；只有专家审核通过后才并入 BM25 检索语料。
 * 条目明确标注为「处置转归反馈」，不是病害诊断知识，也不是模型评测金标准。
 */
export const OUTCOME_NOTE =
  '授权只生成待审核候选，不会立即进入知识库、不改变诊断来源口径、不计入真实样本统计；专家审核通过后才会并入检索语料，并标注为经审核的处置转归反馈。'

export const OUTCOME_STATUS_TEXT = {
  pending: '待专家审核',
  approved: '已并入知识库',
  rejected: '未通过审核'
}

/**
 * 由候选记录生成知识条目（纯函数，字段全部来自真实数据，不编造药剂/剂量/疗效结论）
 */
export const buildOutcomeEntry = (item) => {
  const cropName = String(item.cropName || '未标注作物')
  const diseaseName = String(item.diseaseName || '未标注病害')
  const changeText = String(item.changeText || '未记录变化')
  const reviewNote = String(item.reviewNote || '').trim()
  const careStatus = String(item.careStatus || '').trim()
  const note = String(item.note || '').trim()
  return {
    id: `fb-${item.id}`,
    cropId: 'community',
    cropNameAI: cropName,
    name: `${cropName}·${diseaseName} 处置转归反馈`,
    alias: '',
    type: '农户转归反馈（经专家审核）',
    severity: 'low',
    pathogen: '不适用（记录处置结果，非病原鉴定）',
    symptomKeywords: [cropName, diseaseName, changeText].filter(Boolean),
    symptoms: [`复诊自评病斑变化：${changeText}`],
    causes: [],
    treatment: [
      careStatus ? `7 天处置执行情况：${careStatus}` : '7 天处置执行情况未记录',
      note ? `农户备注：${note.slice(0, 160)}` : '农户未填写备注',
      reviewNote ? `专家审核意见：${reviewNote.slice(0, 200)}` : '专家审核意见：未填写'
    ],
    prevention: ['本条目为一次真实处置的转归记录，仅供农技员参考，不替代病害诊断与农药标签'],
    safetyNote: '处置转归反馈不是病害诊断知识，也不是模型评测金标准；具体用药请以农药标签与当地植保站指导为准。',
    references: [
      `农户授权转归反馈 #${item.id}（${item.region || '地区未标注'} · ${item.reviewer || '专家'} 审核于 ${item.reviewedAt || ''}）`
    ],
    community: true,
    outcomeFeedback: true,
    feedbackId: item.id
  }
}
