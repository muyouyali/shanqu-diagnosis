/** 云南州市级主导作物映射：所选州市的主导作物在列表中置顶（主攻云南，其他省保留省级粒度） */
export const CITY_SPECIALTY: Record<string, string[]> = {
  文山市: ['sanqi'],
  昭通市: ['tianma', 'walnut'],
  普洱市: ['tea', 'coffee'],
  红河州: ['shiliu'],
  曲靖市: ['moyu'],
  昆明市: ['blueberry', 'citrus'],
  丽江市: ['walnut', 'blueberry'],
  大理白族自治州: ['walnut'],
  保山市: ['coffee', 'tea'],
  临沧市: ['tea'],
  西双版纳州: ['tea', 'coffee'],
  德宏州: ['coffee', 'tea'],
  怒江州: ['walnut'],
  迪庆州: ['walnut'],
  楚雄州: ['walnut', 'moyu'],
  玉溪市: ['citrus', 'blueberry']
}

/**
 * 首屏产区标签的显式文案：地区短名 → 代表作物。
 * 覆盖云南各州市 + 常见跨省地区，避免标签写死或依赖 atlas 异步加载。
 * 未收录地区回退为「XX · 山地作物」。
 */
export const CITY_TAG_NAME: Record<string, string> = {
  文山市: '三七', 昭通市: '天麻', 普洱市: '茶叶', 红河州: '石榴',
  曲靖市: '魔芋', 昆明市: '蓝莓', 丽江市: '核桃', 大理白族自治州: '核桃',
  保山市: '咖啡', 临沧市: '茶叶', 西双版纳州: '茶叶', 德宏州: '咖啡',
  怒江州: '核桃', 迪庆州: '核桃', 楚雄州: '魔芋', 玉溪市: '柑橘',
  百色市: '芒果', 河池市: '桑蚕', 桂林市: '砂糖橘', 崇左市: '甘蔗',
  南宁市: '香蕉', 柳州市: '螺蛳粉稻', 贺州市: '马蹄', 梧州市: '六堡茶',
  赣州市: '脐橙', 西安市: '猕猴桃', 烟台市: '苹果', 五常市: '大米'
}

/** 按州市特色把主导作物排到最前 */
export const sortByCity = <T extends { id: string }>(items: T[], region: string): T[] => {
  const specialty = CITY_SPECIALTY[region] || []
  if (!specialty.length) return items
  return [
    ...items.filter((c) => specialty.includes(c.id)),
    ...items.filter((c) => !specialty.includes(c.id))
  ]
}
