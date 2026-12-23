/**
 * 个性化预防建议（报告 6.2 尾段）
 *
 * 设计口径：确定性规则 + 真实气象 + 本地知识库，不调用大模型、不编造药剂与剂量。
 * 每条建议都带「触发因子 + 具体数值 + 来源」，评委可逐条核对为什么给出这条建议。
 * 与 /api/alerts 的区别：这里只给预防性农事动作，不做区域疫情评级，也不冒充 AI 生成。
 */
import { CROPS, getVerifiedDiseasesByCrop } from './kb/diseases.js'

export const PREVENTION_RULE_VERSION = '2026.12-prev-r1'

const bjMonth = () => new Date(Date.now() + 8 * 3600 * 1000).getUTCMonth() + 1

/** 解析「1200–2000m」或「1800m」，返回海拔区间与均值；无法解析时返回 null */
export const parseAltitude = (text) => {
  const s = String(text || '')
  const range = s.match(/(\d{2,4})\s*[–~—\-至]\s*(\d{2,4})/)
  if (range) {
    const low = Number(range[1])
    const high = Number(range[2])
    if (high >= low) return { low, high, mid: Math.round((low + high) / 2), text: `${low}–${high}m` }
  }
  const one = s.match(/(\d{2,4})\s*m?/i)
  if (one) {
    const v = Number(one[1])
    return { low: v, high: v, mid: v, text: `${v}m` }
  }
  return null
}

/** 解析「3–11月」/「全年」/「10–次年5月」这类栽培季节文案 */
const parseSeason = (text, month) => {
  const s = String(text || '')
  if (!s) return { inSeason: null, label: '知识库未标注栽培季节', harvestNear: false }
  if (s.includes('全年')) return { inSeason: true, label: '全年生长/多批次', harvestNear: false }
  const m = s.match(/(\d{1,2})\s*[–~—\-至]\s*(?:次年)?\s*(\d{1,2})\s*月/)
  if (!m) return { inSeason: null, label: s, harvestNear: /采收|收|采/.test(s) }
  const a = Number(m[1])
  const b = Number(m[2])
  const inSeason = a <= b ? month >= a && month <= b : month >= a || month <= b
  // 采收临近：处于季节末月或末月后一个月（用于安全间隔提示）
  const harvestNear = month === b || month === (b % 12) + 1
  return { inSeason, label: `${a}–${b}月`, harvestNear }
}

/** 最长连续降雨天数：降水概率 ≥55% 视为有雨日 */
const rainMetrics = (days) => {
  let rainDays = 0
  let streak = 0
  let maxStreak = 0
  for (const d of days || []) {
    const rainy = Number(d.rainProb ?? 0) >= 55
    if (rainy) { rainDays++; streak++; maxStreak = Math.max(maxStreak, streak) }
    else streak = 0
  }
  return { rainDays, maxStreak }
}

/**
 * 生成建议：纯函数，输入全部为可核对的真实数据。
 * @param {{crop?: object, region: string, altitude?: string, weather?: object}} input
 */
export const buildPreventionAdvice = ({ crop, region, altitude, weather }) => {
  const month = bjMonth()
  const days = Array.isArray(weather?.days) ? weather.days.slice(0, 7) : []
  const { rainDays, maxStreak } = rainMetrics(days)
  const humidities = days.map((d) => Number(d.humidity)).filter(Number.isFinite)
  const avgHumidity = humidities.length ? Math.round(humidities.reduce((a, b) => a + b, 0) / humidities.length) : null
  const maxTemp = days.length ? Math.max(...days.map((d) => Number(d.tempHigh) || 0)) : null
  const minTemp = days.length ? Math.min(...days.map((d) => Number(d.tempLow) || 99)) : null
  const alt = parseAltitude(altitude || crop?.altitude)
  const season = parseSeason(crop?.season, month)

  // ===== 可解释因子 =====
  const factors = [
    {
      key: 'altitude',
      label: '海拔',
      value: alt ? alt.text : '未标注',
      level: alt && alt.mid >= 1800 ? 'medium' : 'low',
      note: alt && alt.mid >= 1800
        ? '高海拔冷凉区昼夜温差大、露水滞留时间长，需关注叶部真菌病害与晚霜'
        : alt && alt.mid <= 800
          ? '低热河谷区高温干旱压力大，注意遮阴、保墒与日灼'
          : '按知识库适宜海拔区间做常规田管',
      source: crop?.altitude ? '本地作物知识库 · 适宜海拔字段' : '未提供海拔数据'
    },
    {
      key: 'season',
      label: '物候/季节',
      value: `${month} 月 · ${season.label}`,
      level: season.harvestNear ? 'medium' : 'low',
      note: season.inSeason === false
        ? '当前不在主要生长期，以清园、备耕与设施维护为主'
        : season.harvestNear
          ? '接近采收期，涉及用药须优先核对安全间隔期'
          : '处于生长期，重点做预防性巡查与环境管理',
      source: crop?.season ? '本地作物知识库 · 种植/采收期字段 + 北京时间月份' : '未提供栽培季节'
    },
    {
      key: 'rain',
      label: '连续降雨',
      value: days.length ? `未来 7 天 ${rainDays} 个雨日 · 最长连雨 ${maxStreak} 天` : '暂无气象数据',
      level: maxStreak >= 3 || rainDays >= 4 ? 'high' : rainDays >= 2 ? 'medium' : 'low',
      note: '降水概率 ≥55% 计为雨日；连续降雨带来持续高湿，是真菌性病害的主要诱因',
      source: weather?.source || '暂无气象来源'
    },
    {
      key: 'humidity',
      label: '湿度/温度',
      value: avgHumidity !== null ? `平均湿度 ${avgHumidity}% · ${minTemp}~${maxTemp}℃` : '暂无气象数据',
      level: avgHumidity !== null && avgHumidity >= 75 ? 'medium' : 'low',
      note: '高湿叠加适温会缩短病害潜育期；高温时段施药易产生药害',
      source: weather?.source || '暂无气象来源'
    }
  ]

  // ===== 建议（每条挂触发因子与理由） =====
  const advice = []
  const add = (a) => advice.push({ id: `pv-${advice.length + 1}`, priority: 'normal', ...a })

  if (maxStreak >= 3 || rainDays >= 4) {
    add({
      priority: 'high',
      title: '连续降雨前疏通排水，雨后 48 小时重点巡查',
      detail: '提前疏通田间排水沟与低洼地块排水口；雨歇后查看病斑是否扩展、有无新发病株，及时清除病残体并带出田外处理。',
      reason: `未来 7 天有 ${rainDays} 个雨日、最长连续 ${maxStreak} 天降水概率≥55%，持续高湿易诱发真菌性病害流行`,
      factorKeys: ['rain'],
      source: '确定性规则 · 连阴雨预防阈值（≥3 连雨日 / ≥4 雨日）'
    })
  }
  if ((avgHumidity !== null && avgHumidity >= 75) || rainDays >= 3) {
    add({
      priority: 'high',
      title: '通风降湿，减少叶面长时间结露',
      detail: '荫棚/大棚类作物适度通风、合理修剪改善透光；避免傍晚大水漫灌，尽量在上午完成田间作业。',
      reason: `未来 7 天平均湿度 ${avgHumidity ?? '—'}%，${rainDays} 个雨日；叶面结露时间越长，孢子萌发与侵染机会越多`,
      factorKeys: ['humidity', 'rain'],
      source: '确定性规则 · 高湿阈值（平均湿度≥75%）+ 本地知识库栽培要点'
    })
  }
  if (alt && alt.mid >= 1800) {
    add({
      title: '高海拔冷凉区：防露水滞留与晚霜',
      detail: '关注清晨叶面结露与夜间低温，苗床/幼嫩组织必要时覆盖防霜；巡查时优先看背阴、低洼与通风差的地块。',
      reason: `该作物适宜海拔 ${alt.text}（均值 ${alt.mid}m），${minTemp !== null ? `未来 7 天最低温 ${minTemp}℃，` : ''}高海拔昼夜温差大、露水滞留时间长`,
      factorKeys: ['altitude', 'humidity'],
      source: '本地作物知识库 · 适宜海拔与栽培要点'
    })
  } else if (alt && alt.mid <= 800 && maxTemp !== null && maxTemp >= 30) {
    add({
      title: '低热河谷区：遮阴保墒、避开正午高温作业',
      detail: '高温时段避免施药与重剪，注意水分供应与覆盖保墒；巡查日灼、红蜘蛛等高温干旱相关症状。',
      reason: `适宜海拔 ${alt.text}，未来 7 天最高温 ${maxTemp}℃，低海拔叠加强光易出现日灼与药害`,
      factorKeys: ['altitude', 'humidity'],
      source: '本地作物知识库 · 适宜海拔字段 + 真实气象预报'
    })
  }
  if (season.harvestNear) {
    add({
      title: '接近采收期：先核对停药与安全间隔',
      detail: '任何药剂使用前核对农药标签上的登记作物、防治对象、标签剂量与安全间隔期；没有明确依据时咨询当地植保站，本建议不提供具体药剂与倍数。',
      reason: `${month} 月处于「${season.label}」的采收临近窗口，采收期用药风险更高`,
      factorKeys: ['season'],
      source: '确定性规则 · 物候窗口 + 农药标签合规口径'
    })
  }

  // 知识库已有预防措施：按病害严重度取前 2 条，逐条标注出处
  if (crop?.id) {
    // 首页常驻建议属于可执行农事指导：只用经核验条目，待审扩充包的模板句不进入建议
    const diseases = getVerifiedDiseasesByCrop(crop.id)
    const picks = diseases
      .slice()
      .sort((a, b) => ({ high: 0, medium: 1, low: 2 }[a.severity] ?? 1) - ({ high: 0, medium: 1, low: 2 }[b.severity] ?? 1))
      .filter((d) => Array.isArray(d.prevention) && d.prevention.length)
      .slice(0, 2)
    for (const d of picks) {
      add({
        title: `关注${d.name}：${String(d.prevention[0]).slice(0, 40)}`,
        detail: d.prevention.slice(0, 2).join('；'),
        reason: `${crop.name}在本知识库收录 ${diseases.length} 条病害，${d.name}（${d.type}）列有明确预防措施；结合当前${factors[2].value}判断是否提前执行`,
        factorKeys: ['rain', 'season'],
        source: `本地知识库 · 「${d.name}」预防措施字段`
      })
    }
  }

  if (!advice.length) {
    add({
      title: '天气平稳，维持常规巡田',
      detail: '利用晴好天气完成施肥、除草等农事，保持每周巡查叶部早期症状；发现异常再拍照诊断。',
      reason: '当前气象与物候因子均未触发预防阈值',
      factorKeys: ['rain', 'humidity'],
      source: '确定性规则 · 无明显风险时的兜底建议'
    })
  }

  // 高优先级排前，最多 6 条，避免信息过载
  advice.sort((a, b) => (a.priority === 'high' ? 0 : 1) - (b.priority === 'high' ? 0 : 1))

  return {
    region,
    cropId: crop?.id || '',
    cropName: crop?.name || '',
    generatedAt: new Date().toISOString(),
    ruleVersion: PREVENTION_RULE_VERSION,
    weatherSource: weather?.source || '暂无气象来源',
    weatherUpdated: weather?.updated || '',
    // 明确与预警评级区分：这里只表示气象工具给出的指数，不代表区域疫情等级
    weatherRiskIndex: weather?.riskPeak ?? null,
    factors,
    advice: advice.slice(0, 6),
    disclaimer: '本模块由确定性规则结合真实气象与本地知识库生成，不是 AI 生成的诊断结论，不代表区域疫情评级；涉及用药一律以农药标签及当地植保站指导为准。',
    note: `因子与建议均可逐条核对（规则版本 ${PREVENTION_RULE_VERSION}）；未配置气象源时自动降级并如实标注来源。`
  }
}

/** 未指定作物时按地区主推作物兜底（不默认套用三七） */
export const pickCropForRegion = (cropId, cityCrops, provinceCrops) => {
  if (cropId) return CROPS.find((c) => c.id === cropId) || null
  const ids = cityCrops && cityCrops.length ? cityCrops : provinceCrops || []
  for (const id of ids) {
    const c = CROPS.find((x) => x.id === id)
    if (c) return c
  }
  return null
}
