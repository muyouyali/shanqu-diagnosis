/**
 * 区域农情知识库（州市级物候 / 农时 / 代表作物 / 代表病害）
 *
 * 设计原则（与第二轮复评后的诚信口径一致）：
 * 1. 不编造数据：作物只取 CITY_CROPS 州市白名单（对应知识库 CROPS 的真实 id），
 *    病害只取 DISEASES，农药安全提示只取 PESTICIDE_SAFETY，栽培要点只取 CROPS.keyPoints。
 * 2. 物候/农时为按「气候带 × 北京时间月份」的通用栽培参考，明确标注不是实时田间观测，
 *    不参与确定性预警评级，也不冒充当地疫情数据。
 * 3. 每条档案同时生成一份可检索的农情文档并入 RAG 检索语料（独立池，见 retriever.js），
 *    让「知识库有多少条、覆盖多少产区」可被 /api/kb/stats 与 /api/kb/search 直接验证。
 * 4. 诊断量不写死在知识库里，由 /api/regional-profile 实时从 live 口径统计读取。
 */
import { CITY_CROPS, CITY_CROPS_PROVINCE } from './city-crops.js'
import { CROPS, DISEASES, PESTICIDE_SAFETY } from './diseases.js'
import { provinceOf } from './regions.js'

export const AGRONOMY_VERSION = '2026.12-agro-r1'

/** 气候带 × 12 个月通用栽培物候（北京时间月份） */
export const PHENO_BANDS = {
  plateau: {
    label: '高原冷凉带',
    months: [
      '越冬清园与防霜冻', '早春备耕与育苗', '春播与荫棚检修', '春管与苗期病害预防',
      '雨季前排水沟清理', '雨季高湿病害防控', '雨季中后期田管', '采收前田管与晾晒准备',
      '秋收与分级晾晒', '秋冬整地与基肥', '越冬覆盖与棚膜检修', '冬藏与来年备耕'
    ]
  },
  subtropical: {
    label: '亚热带湿润带',
    months: [
      '冬季清园与修剪', '早春萌芽与育苗', '春播春管', '新梢管理与雨前预防',
      '梅雨前排水与病害预防', '高温高湿病害高发期防控', '夏管与采收', '秋前田管与防旱',
      '秋收与采后处理', '秋冬施肥与整枝', '越冬防护', '冬闲备耕与农具检修'
    ]
  },
  temperate: {
    label: '北方温带',
    months: [
      '设施育苗与农机检修', '备耕与种子处理', '春播准备', '播种与出苗管理',
      '苗期田管', '夏季田管与病虫监测', '雨季防控与追肥', '灌浆膨大期田管',
      '秋收与晾晒入仓', '秋整地与秸秆处理', '越冬防护与设施保温', '冬闲培训与来年计划'
    ]
  },
  warm: {
    label: '南亚热带湿热区',
    months: [
      '冬春果蔬采收与清园', '早春定植与育苗', '春管与促花保果', '雨季前病害预防',
      '高温高湿病害防控', '台风季排水与加固', '夏管与果实套袋', '秋植备耕',
      '秋管与追肥', '采收与采后处理', '冬季田管', '冬春茬口安排'
    ]
  }
}

/** 省份默认气候带；个别低热河谷 / 高海拔州市再覆盖 */
const PROVINCE_BAND = {
  云南: 'plateau', 贵州: 'subtropical', 四川: 'subtropical', 重庆: 'subtropical',
  广西: 'warm', 西藏: 'plateau', 湖南: 'subtropical', 湖北: 'subtropical',
  江西: 'subtropical', 浙江: 'subtropical', 福建: 'subtropical', 广东: 'warm',
  海南: 'warm', 安徽: 'subtropical', 河南: 'temperate', 山西: 'temperate',
  山东: 'temperate', 河北: 'temperate', 辽宁: 'temperate', 吉林: 'temperate',
  黑龙江: 'temperate', 江苏: 'subtropical', 内蒙古: 'temperate', 宁夏: 'temperate',
  青海: 'plateau', 新疆: 'temperate', 北京: 'temperate', 天津: 'temperate',
  上海: 'subtropical', 台湾: 'subtropical', 陕西: 'temperate', 甘肃: 'temperate',
  香港: 'warm', 澳门: 'warm'
}
const REGION_BAND = {
  // 低热河谷 / 南亚热带
  景洪市: 'warm', 西双版纳州: 'warm', 红河州: 'warm', 蒙自市: 'warm',
  德宏州: 'warm', 临沧市: 'warm', 百色市: 'warm', 崇左市: 'warm',
  海口市: 'warm', 三亚市: 'warm', 儋州市: 'warm', 湛江市: 'warm', 茂名市: 'warm',
  // 高海拔冷凉区
  迪庆州: 'temperate', 怒江州: 'plateau', 昌都市: 'plateau',
  拉萨市: 'plateau', 日喀则市: 'plateau', 山南市: 'plateau', 林芝市: 'plateau',
  西宁市: 'plateau', 海东市: 'plateau', 甘孜州: 'plateau', 阿坝州: 'plateau'
}

/** 归一化地名后缀，匹配「文山市 ↔ 文山州」「黔东南州 ↔ 黔东南苗族侗族自治州」 */
export const normAgronomyRegion = (s) =>
  String(s || '')
    .replace(/(壮族苗族|哈尼族彝族|傣族景颇族|苗族侗族|壮族|苗族|侗族|彝族|傣族|白族|藏族|傈僳族|回族|维吾尔|蒙古族|各族)/g, '')
    .replace(/(特别行政区|自治区|自治州|自治县|地区|盟|市|省|州|县|区)$/g, '')

const bandOf = (region, province) => REGION_BAND[region] || PROVINCE_BAND[province] || 'subtropical'
const bjMonth = () => new Date(Date.now() + 8 * 3600 * 1000).getUTCMonth() + 1
const cropById = (id) => CROPS.find((c) => c.id === id) || null

/**
 * 取某地区的作物白名单：州市精确 → 归一后的同名词 → 省级白名单 → 知识库全量兜底。
 * 与 /api/crops 的地区过滤使用同一份数据，避免两处口径不一致。
 */
const cropIdsOf = (region, province) => {
  if (CITY_CROPS[region]) return CITY_CROPS[region]
  const n = normAgronomyRegion(region)
  const hit = Object.keys(CITY_CROPS).find((k) => normAgronomyRegion(k) === n)
  if (hit) return CITY_CROPS[hit]
  if (CITY_CROPS_PROVINCE[province]) return CITY_CROPS_PROVINCE[province]
  return CROPS.map((c) => c.id)
}

/** 该产区相关知识条目：病害条目 + 农情文档 + 农药安全条目 */
const kbCountsOf = (cropIds) => {
  const set = new Set(cropIds)
  return {
    kbDiseases: DISEASES.filter((d) => set.has(d.cropId)).length,
    kbPesticides: PESTICIDE_SAFETY.filter((p) => set.has(p.cropId)).length,
    kbDocs: 1
  }
}

/**
 * 生成地区农情档案；未收录地区给出省级兜底而非空态，并标记 matched 便于前端如实说明。
 * @returns {object|null}
 */
export const getRegionalProfile = (rawRegion) => {
  const region = String(rawRegion || '').trim()
  if (!region) return null
  const province = provinceOf(region) || ''
  const ids = cropIdsOf(region, province)
  const crops = ids.map(cropById).filter(Boolean)
  if (!crops.length) return null
  const band = bandOf(region, province)
  const bandInfo = PHENO_BANDS[band] || PHENO_BANDS.subtropical
  const month = bjMonth()
  const top = crops[0]
  const set = new Set(ids)
  // 病害按白名单作物顺序取，保证「代表作物」与「常见病害」一一对应
  const diseases = []
  for (const id of ids) {
    const first = DISEASES.find((d) => d.cropId === id)
    if (first) diseases.push(first)
    if (diseases.length >= 5) break
  }
  for (const d of DISEASES) {
    if (diseases.length >= 5) break
    if (set.has(d.cropId) && !diseases.includes(d)) diseases.push(d)
  }
  const counts = kbCountsOf(ids)
  const matched = Boolean(CITY_CROPS[region] || Object.keys(CITY_CROPS).some((k) => normAgronomyRegion(k) === normAgronomyRegion(region)))

  return {
    version: AGRONOMY_VERSION,
    region,
    province,
    matched,
    band,
    bandLabel: bandInfo.label,
    month,
    cropIds: ids.slice(0, 6),
    crops: crops.slice(0, 4).map((c) => c.name),
    cropNames: crops.slice(0, 4).map((c) => c.name),
    /** 代表作物（首个白名单作物，用于气象/预防建议联动） */
    leadCropId: top.id,
    leadCrop: top.name,
    season: `${top.name}：${top.season || '全年'}`,
    altitude: top.altitude || '',
    phenology: `${month} 月 · ${bandInfo.months[month - 1]}`,
    phenologyNote: '按气候带与知识库栽培季节给出的通用农事参考，不是实时田间观测',
    keyPoints: (top.keyPoints || []).slice(0, 3),
    keyDiseases: diseases.slice(0, 5).map((d) => ({
      id: d.id, name: d.name, cropId: d.cropId,
      cropName: cropById(d.cropId)?.name || '',
      type: d.type
    })),
    ...counts,
    kbEntries: counts.kbDiseases + counts.kbPesticides + counts.kbDocs,
    note: `${province || '该地区'}${bandInfo.label}产区，代表作物 ${crops.slice(0, 3).map((c) => c.name).join('、')}；农情要点来自知识库栽培资料`,
    source: '作物白名单 / 病害条目 / 农药安全条目来自本地知识库，物候与农时为分气候带的通用栽培参考'
  }
}

/** 全部州市档案（用于统计与生成可检索语料） */
export const listRegionalProfiles = () =>
  Object.keys(CITY_CROPS).map((region) => getRegionalProfile(region)).filter(Boolean)

/**
 * 生成可检索的农情文档：每个州市一条，字段全部来自知识库，便于 BM25 命中
 * 「遵义 12月 物候」「文山 三七 栽培农时」这类地区型提问。
 */
export const buildAgronomyDocs = () =>
  listRegionalProfiles().map((p) => {
    const bandInfo = PHENO_BANDS[p.band] || PHENO_BANDS.subtropical
    const diseaseText = p.keyDiseases.map((d) => `${d.name} ${d.cropName} ${d.type}`).join('；')
    const phenologyText = bandInfo.months.map((t, i) => `${i + 1}月${t}`).join('；')
    const text = [
      `${p.region} 农情栽培参考`,
      `所属省份 ${p.province}`,
      `气候带 ${p.bandLabel}`,
      `代表作物 ${p.crops.join('、')}`,
      `栽培农时 ${p.season}`,
      `适宜海拔 ${p.altitude}`,
      `全年物候 ${phenologyText}`,
      `本月物候 ${p.phenology}`,
      `栽培要点 ${p.keyPoints.join('；')}`,
      `常见病害 ${diseaseText}`,
      `知识库条目 ${p.kbEntries} 条（病害 ${p.kbDiseases}、农药安全 ${p.kbPesticides}、农情文档 ${p.kbDocs}）`,
      p.source
    ].join('\n')
    return {
      id: `agro-${p.region}`,
      region: p.region,
      province: p.province,
      title: `${p.region} · ${p.bandLabel}农情与栽培参考`,
      band: p.band,
      cropIds: p.cropIds,
      cropNames: p.cropNames,
      text
    }
  })
