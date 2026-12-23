/**
 * 农药—诊断结论适应对象匹配（第三轮复评 P0-1 第 2 项）
 *
 * 硬规则：药表的 target（登记/数据表适应对象）必须包含最终 Top1 病名，
 * 否则该药一律不进入 chemicalPlan，并产生 validationViolations 触发失败关闭。
 * 支持同物异名规范化：作物名前缀（三七黑斑病→黑斑）、别名拆分（黑斑病、炭疽病）、
 * 括号补充说明、以及"疫病/晚疫病"这类核心词包含关系。
 *
 * 诚信边界：本项目的农药安全数据表是公开植保资料整理表，不是官方实时登记库，
 * 因此这里只做「表内适应对象与结论一致」的一致性校验，不宣称农药登记合法性。
 */

import { CROPS } from './diseases.js'

/** 作物名/别名前缀，长词优先，用于把「三七黑斑病」规范化为「黑斑」 */
const CROP_PREFIXES = (() => {
  const set = new Set()
  for (const c of CROPS) {
    for (const raw of [c.name, c.alias || '']) {
      for (const part of String(raw).split(/[、,，/]/)) {
        const s = part.trim()
        if (s.length >= 2) set.add(s)
      }
    }
  }
  // 常见简称（作物条目名较长时，药表/病名常使用简称）
  for (const s of ['三七', '茶树', '咖啡', '柑橘', '魔芋', '重楼', '黄精', '花椒', '辣椒', '番茄', '水稻', '玉米', '马铃薯', '烟草', '甘蔗', '香蕉', '芒果', '草莓', '葡萄', '花生']) {
    set.add(s)
  }
  return [...set].sort((a, b) => b.length - a.length)
})()

/** 病名 → 核心词：去空白/括号/作物前缀/「病」后缀 */
export const normalizeDiseaseKey = (name) => {
  let s = String(name || '')
    .replace(/\s+/g, '')
    .replace(/（[^）]*）|\([^)]*\)/g, '')
    .replace(/[、,，/]/g, '')
  for (const p of CROP_PREFIXES) {
    if (s.length > p.length && s.startsWith(p)) {
      s = s.slice(p.length)
      break
    }
  }
  return s.replace(/病$/g, '').trim()
}

/** 药表 target 是否覆盖本次诊断病名 */
export const pesticideTargetsDisease = (target, diseaseName) => {
  const key = normalizeDiseaseKey(diseaseName)
  if (!key) return false
  const items = Array.isArray(target)
    ? target.flatMap((t) => String(t).split(/[、,，/]/))
    : String(target || '').split(/[、,，/]/)
  return items.some((t) => {
    const k = normalizeDiseaseKey(t)
    if (!k) return false
    if (k === key) return true
    // 「疫病」↔「晚疫病」这类同病类核心词包含；要求 ≥2 字避免单字误匹配
    return k.length >= 2 && key.length >= 2 && (key.includes(k) || k.includes(key))
  })
}

/**
 * 处方级硬校验：越证药剂移除并返回拦截明细。
 * @param {Array} plan chemicalPlan 条目
 * @param {Array} pool 本次药表命中项（含 target 字段）
 * @param {string} diseaseName 最终 Top1 病名
 */
export const filterChemicalPlanByTarget = (plan, pool = [], diseaseName = '') => {
  const kept = []
  const rejected = []
  for (const c of Array.isArray(plan) ? plan : []) {
    const p = (pool || []).find((x) => x && x.chemical === c.chemical)
    if (p && pesticideTargetsDisease(p.target, diseaseName)) {
      kept.push(c)
    } else {
      rejected.push({
        chemical: c.chemical || '',
        reason: `适应对象 ${p ? (p.target || []).join('、') || '未标注' : '无数据表记录'}，不含本次诊断「${diseaseName}」`
      })
    }
  }
  return { plan: kept, rejected }
}
