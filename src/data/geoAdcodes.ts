/** 省级行政区 DataV adcode 映射：与 regions.ts 省名对应，用于动态加载该省 GeoJSON */
export const PROVINCE_ADCODE: Record<string, number> = {
  '北京': 110000,
  '天津': 120000,
  '河北': 130000,
  '山西': 140000,
  '内蒙古': 150000,
  '辽宁': 210000,
  '吉林': 220000,
  '黑龙江': 230000,
  '上海': 310000,
  '江苏': 320000,
  '浙江': 330000,
  '安徽': 340000,
  '福建': 350000,
  '江西': 360000,
  '山东': 370000,
  '河南': 410000,
  '湖北': 420000,
  '湖南': 430000,
  '广东': 440000,
  '广西': 450000,
  '海南': 460000,
  '重庆': 500000,
  '四川': 510000,
  '贵州': 520000,
  '云南': 530000,
  '西藏': 540000,
  '陕西': 610000,
  '甘肃': 620000,
  '青海': 630000,
  '宁夏': 640000,
  '新疆': 650000,
  '台湾': 710000,
}

/** 归一化地名后缀，匹配「文山市 ↔ 文山州」「黔东南州 ↔ 黔东南苗族侗族自治州」等写法 */
export const normRegion = (s: string) => s
  .replace(/(壮族苗族|哈尼族彝族|傣族景颇族|苗族侗族|壮族|苗族|侗族|彝族|傣族|白族|藏族|傈僳族|回族|维吾尔|蒙古族|各族)/g, '')
  .replace(/(特别行政区|自治区|自治州|自治县|地区|盟|市|省|州|县|区)$/g, '')

/** 从 GeoJSON features 中按名称找 adcode，用于下钻到县区 */
export const findFeatureAdcode = (
  features: { properties: { adcode: number; name: string } }[], name: string
): number | null => {
  if (!name) return null
  const n = normRegion(name)
  return features.find((f) => f.properties.name === name)?.properties.adcode
    ?? features.find((f) => normRegion(f.properties.name) === n)?.properties.adcode
    ?? features.find((f) => f.properties.name.includes(n))?.properties.adcode
    ?? null
}
