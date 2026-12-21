/**
 * 证据门槛常量：问答 RAG、诊断用药 RAG 与诊断候选共用同一套可解释阈值。
 *
 * 目的（对应评审报告第七部分第 2 条）：低分噪声不进引用区、不进模型上下文、不进候选列表。
 * 阈值来自本项目本地知识库的实测分布：真实植保问题顶部命中 BM25 ≥14，无关问题 ≤8.4；
 * 归一化相关度低于 0.45 的片段多为跨作物弱相关（如问三七却召回柑橘黄龙病）。
 */
/** BM25 绝对分下限 */
export const MIN_VALID_SCORE = 10
/** 归一化相关度下限（0~1） */
export const MIN_RELEVANCE = 0.45
/** 诊断候选置信度绝对下限：低于此值的候选属于噪声，不展示 */
export const MIN_CANDIDATE_CONFIDENCE = 0.15
/** 次候选置信度相对 Top1 的下限：避免 Top1 100% 却列出 4% 的候选稀释可信感 */
export const MIN_RELATIVE_CONFIDENCE = 0.25
