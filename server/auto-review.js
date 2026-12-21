/**
 * 安全闸门自动升级：复杂低置信度病例自动生成复核任务（评审报告七-1）。
 *
 * 拆成「纯判定 + 落库」两层：判定可单测覆盖，落库只在真实诊断完成后调用，
 * 避免"只打标不建单"的装饰状态，也不给示例/演示口径制造假工单。
 */
import { CROP_NAME } from './ai/prompts.js'
import * as store from './store.js'

/**
 * 是否应自动建单（纯函数，existing 为已有工单列表）
 * 条件：安全闸门 escalate + 登录用户 + 非示例/演示口径 + 该记录尚无自动工单。
 */
export const shouldAutoReview = (record, result, existing = []) => {
  if (!record || result?.gate?.decision !== 'escalate') return false
  if (record.isDemo || record.source === 'example' || record.source === 'demo') return false
  const uid = Number(record.userId)
  if (!Number.isFinite(uid) || uid <= 0) return false
  if (existing.some((r) => r.recordId === record.id && r.origin === 'auto_gate')) return false
  return true
}

/** 落地复核工单 + 双向消息 + 决策链路回填；返回工单号，未建单返回 null */
export const maybeAutoReview = (record, result) => {
  if (!shouldAutoReview(record, result, store.listReviewRequests())) return null
  const uid = Number(record.userId)
  const top = result.diagnosis?.results?.[0] || {}
  const flagText = (result.gate.flags || []).map((f) => f.message).filter(Boolean).join('；')
  const question = `安全闸门自动升级：${flagText || '结论可靠性有限，需专家确认'}。AI 初诊「${top.name || ''}」置信度 ${Math.round((top.confidence || 0) * 100)}%。`

  const item = store.saveReviewRequest({
    userId: uid,
    userName: `用户 ${uid}`,
    recordId: record.id,
    cropId: record.cropId || null,
    region: record.region || '',
    question: question.slice(0, 300),
    image: record.imageThumb || '',
    aiDisease: String(top.name || '').slice(0, 60),
    aiConfidence: Number.isFinite(Number(top.confidence)) ? Number(top.confidence) : null,
    origin: 'auto_gate',
    gateFlags: (result.gate.flags || []).map((f) => f.type)
  })

  const cropName = record.cropId ? CROP_NAME[record.cropId] || '作物' : '作物'
  store.listExpertIds().forEach((id) => {
    store.createMessage({
      userId: id,
      from: 'user',
      fromId: uid,
      fromName: '系统自动升级',
      title: `自动复核任务：${cropName}低置信病例`,
      content: `诊断记录 #${record.id} 命中安全闸门升级规则，已自动生成复核工单 #${item.id}。${question}`
    })
  })
  store.createMessage({
    userId: uid,
    from: 'system',
    fromName: '系统',
    title: '已自动提交专家人工复核',
    content: `诊断记录 #${record.id} 的结论可靠性有限（${flagText || '置信度较低'}），系统已自动创建复核工单 #${item.id}，无需您再次申请；专家回复后会在消息中心通知您。`,
    recordId: record.id,
    reviewRequestId: item.id
  })
  // 决策链路回填真实工单号，避免只写「已生成」却没有落点；同步回记录，刷新后仍可核对
  const step2 = (result.decisions || []).find((d) => d.kind === 'rule')
  if (step2) step2.feedback = `已自动创建人工复核任务 #${item.id}，并推送专家队列与农户消息中心`
  store.updateRecord(record.id, { decisions: result.decisions || [], autoReviewRequestId: item.id })
  return item.id
}
