/**
 * 专家推荐排序工具（纯函数）
 *
 * 说明：专家列表、详情、咨询提交与回复一律由服务端 /api/experts 与 /api/consult 提供。
 * 历史上这里曾内置一组"演示专家"并在接口失败时把咨询单写入 localStorage 假装成功，
 * 会造成专家身份冒充、ID 串号与"失败也显示成功"的可信度问题，现已全部移除。
 * 前端只做展示与排序，不再持有任何专家数据源。
 */
import type { Expert } from '@/types'

/** 匹配度：与后端 /api/experts 同构（作物命中 +2，地区命中 +1） */
export const scoreExpert = (e: Expert, cropName: string, region: string): Expert => {
  let match = 0
  const hitCrop = !!cropName && (e.specialty || []).some((s) => cropName.includes(s) || s.includes(cropName))
  const hitRegion = !!region && !!e.region && (e.region.includes(region) || region.includes(e.region))
  if (hitCrop) match += 2
  if (hitRegion) match += 1
  return { ...e, match, hitCrop, hitRegion }
}
