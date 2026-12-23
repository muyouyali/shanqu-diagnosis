<script setup lang="ts">
/**
 * 农情地图（按地区自适应）
 * - 云南 16 州市：叠加近 30 天模拟演练样本量，颜色只表示样本量，不表示风险等级。
 * - 其它省份：加载该省真实行政区划 GeoJSON 并高亮当前地区，可下钻到县区；
 *   同名地区叠加同一份 live 口径诊断量，并挂载州市农情知识库档案。
 * - 详情卡由 /api/regional-profile 统一供数：作物、物候、农时、病害、知识库条目来自
 *   本地知识库，诊断量来自演示库内置模拟病例，二者都不伪造当地疫情。
 * 行政区划边界来自阿里云 DataV 公开 GeoJSON，气象来自 Open-Meteo。
 */
import { ref, onMounted, onBeforeUnmount, computed, nextTick, watch } from 'vue'
import echarts from '@/data/echarts'
import AppIcon from '@/components/AppIcon.vue'
import api from '@/api'
import { useAppStore } from '@/stores/app'
import { CITY_TAG_NAME } from '@/data/cityCrops'
import { provinceOfRegion } from '@/data/regions'
import { PROVINCE_ADCODE, normRegion, findFeatureAdcode } from '@/data/geoAdcodes'
import type { FarmMapCity, WeatherData, RegionalProfile } from '@/types'

interface GeoFeature { properties: { adcode: number; name: string } }
type RegionCard = { name: string; count: number; crops: string[]; bandLabel: string; kbEntries: number; phenology: string }

const props = defineProps<{ compact?: boolean; resetSignal?: number }>()
/** 地图选中的地区/作物回传给首页，让预防建议与地图用同一份状态（第二轮复评 P0-2） */
const emit = defineEmits<{ (e: 'pick', v: { region: string; cropId?: string }): void }>()
const store = useAppStore()
const chartEl = ref<HTMLElement | null>(null)
const cities = ref<FarmMapCity[]>([])
/** 全平台地区诊断量与农情摘要：跨省行政区划图共用同一份数据 */
const regionCounts = ref<{ name: string; count: number }[]>([])
const regionCards = ref<RegionCard[]>([])
/** 当前查看地区的农情档案（知识库字段 + 实时诊断量） */
const profile = ref<RegionalProfile | null>(null)
const meta = ref({ total: 0, days: 30, updatedAt: '', source: '', note: '' })
const loading = ref(true)
const loadError = ref('')
const selected = ref<FarmMapCity | null>(null)
/** yunnan = 云南 16 州市业务图；province = 该省地级图；county = 该市县区图 */
const mapMode = ref<'yunnan' | 'province' | 'county'>('yunnan')
const geoName = ref('yunnan')
const geoFeatures = ref<GeoFeature[]>([])
const activeArea = ref('')
const countyParent = ref('')
const geoError = ref('')
const geoCache = new Map<string, any>()
const weather = ref<WeatherData | null>(null)
const weatherLoading = ref(false)
let chart: ReturnType<typeof echarts.init> | null = null
/** 请求序号：快速切换地区时，只接受最新一次天气/地图响应，避免旧数据覆盖新视图 */
let weatherSeq = 0
let regionSeq = 0
let profileSeq = 0

/** 同色系明度梯度：只表达诊断量，不使用红色风险色 */
const colorOf = (n: number) => {
  if (!n) return '#e9f1ec'
  if (n < 5) return '#cfe5d8'
  if (n < 10) return '#a7d2ba'
  if (n < 20) return '#74b795'
  return '#3f8d66'
}

const shortOf = (geoName: string) =>
  cities.value.find((c) => c.geoName === geoName)?.short || geoName

/** 跨省地图按同名州市的 live 口径诊断量着色，与云南图同一套色阶 */
const countOfGeo = (name: string) => {
  const n = normRegion(name)
  if (!n) return 0
  return regionCounts.value
    .filter((r) => {
      const rn = normRegion(r.name)
      return rn === n || rn.includes(n) || n.includes(rn)
    })
    .reduce((sum, r) => sum + Number(r.count || 0), 0)
}
const cardOf = (name: string) => {
  const n = normRegion(name)
  return regionCards.value.find((c) => normRegion(c.name) === n)
    || regionCards.value.find((c) => normRegion(c.name).includes(n) || n.includes(normRegion(c.name)))
}

/** 云南地图标签用州市短名，避免「大理白族」这类截断残留 */
const labelOf = (name: string) =>
  shortOf(name)
    .replace(/(壮族苗族|哈尼族彝族|傣族景颇族|傈僳族|藏族|彝族|傣族|白族)自治州$/, '')
    .replace(/自治州$/, '')
    .replace(/(壮族苗族|哈尼族彝族|傣族景颇族|傈僳族|藏族|彝族|傣族|白族)$/, '')
    .replace(/(州|市)$/, '')

/** 跨省地图标签：去掉民族与行政后缀，过长再截断 */
const shortGeoName = (name: string) => {
  const n = normRegion(name)
  return (n.length > 6 ? n.slice(0, 6) : n) || name
}

const fmtTime = (iso?: string) => {
  if (!iso) return '刚刚更新'
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false
  }).format(new Date(iso)) + ' 更新'
}

const regionName = computed(() => store.region || '')
const provinceName = computed(() => provinceOfRegion(regionName.value) || '')
const provinceAdcode = computed(() => PROVINCE_ADCODE[provinceName.value] || 0)
const isYunnan = computed(() => mapMode.value === 'yunnan')
const hasYunnanData = computed(() => isYunnan.value && !!selected.value)
/** 详情诊断量：云南图沿用州市白名单独口径，跨省图取地区档案的实时统计 */
const regionCount = computed(() => isYunnan.value
  ? (selected.value?.diagnosisCount ?? 0)
  : (profile.value?.diagnosisCount ?? 0))

/** 去掉「州/市/自治州」等后缀，用于「文山市 ↔ 文山州」这类同产区不同写法 */
const normCity = (s: string) =>
  s.replace(/(白族自治州|壮族苗族|哈尼族彝族|傣族景颇族|彝族|傣族|白族|藏族|傈僳族)?(自治州|州|市)$/, '')

/** 当前地区能否对应到云南 16 州市之一 */
const cityForRegion = (region: string): FarmMapCity | null => {
  if (!region || !cities.value.length) return null
  return cities.value.find((c) => c.short === region)
    || cities.value.find((c) => normCity(c.short) === normCity(region))
    || null
}

/** 在该省/该市 GeoJSON 中找当前地区对应的行政单元名 */
const areaForRegion = (region: string): string => {
  if (!region || !geoFeatures.value.length) return region
  const n = normRegion(region)
  return geoFeatures.value.find((f) => f.properties.name === region)?.properties.name
    || geoFeatures.value.find((f) => normRegion(f.properties.name) === n)?.properties.name
    || geoFeatures.value.find((f) => f.properties.name.includes(n) || normRegion(f.properties.name).includes(n))?.properties.name
    || region
}

const headTitle = computed(() => {
  if (mapMode.value === 'province') return `${provinceName.value} · 行政区划图`
  if (mapMode.value === 'county') return `${countyParent.value} · 县区图`
  return '云南农情地图'
})
const headSub = computed(() => {
  if (mapMode.value === 'province') return `当前地区 ${regionName.value} 已高亮 · 点击州市或下方标签查看当地气象`
  if (mapMode.value === 'county') return `${countyParent.value} 下辖县区 · 点击县区查看当地气象`
  return `16 州市产区 · 当前地区 ${regionName.value} · 点击州市查看天气、主栽作物与监测状态`
})
const regionNote = computed(() => {
  if (geoError.value) return geoError.value
  if (isYunnan.value) return ''
  if (mapMode.value === 'county') {
    return `已下钻到 ${countyParent.value} 下辖县区；县区不单独统计诊断量，颜色沿用所属州市的 live 口径诊断量，气象来自真实接口，不代表风险等级。`
  }
  return `当前地区 ${regionName.value} 不在云南 16 州市范围，已切换到「${provinceName.value}」行政区划图并高亮当前地区；同名州市按 live 口径叠加近 30 天诊断量，颜色只表示诊断量，不代表风险或疫情等级。`
})

const detailTitle = computed(() => selected.value?.short || activeArea.value || regionName.value)
const monitoring = computed(() => regionCount.value < 5)

/** 详情字段统一由地区农情档案产出：云南 16 州市与跨省地区同口径，不再留空 */
const detailRows = computed(() => {
  const src = weather.value?.source || (weatherLoading.value ? '读取中…' : '暂不可用')
  const updated = fmtTime(meta.value.updatedAt)
  const p = profile.value
  return [
    { label: '模拟演练样本量', value: p ? `${regionCount.value} 次 / 近 ${p.days || meta.value.days} 天` : '正在读取农情档案…' },
    {
      label: isYunnan.value ? '主栽作物' : '代表作物',
      value: p?.crops.join('、') || selected.value?.crops.join('、') || CITY_TAG_NAME[activeArea.value] || '—'
    },
    { label: '当前物候参考', value: p?.phenology || selected.value?.phenology || '—' },
    { label: '栽培农时', value: p?.season || selected.value?.season || '—' },
    { label: '常见病害', value: p?.keyDiseases.map((d) => d.name).join('、') || '—' },
    {
      label: '知识库条目',
      value: p ? `${p.kbEntries} 条（病害 ${p.kbDiseases} · 农药安全 ${p.kbPesticides} · 农情文档 1）` : '正在读取…'
    },
    { label: '气象来源', value: src },
    { label: '数据更新时刻', value: updated }
  ]
})

const detailHint = computed(() => {
  const parts = [monitoring.value
    ? '该产区样本量不足，暂不发布分级预警，颜色保持中性。'
    : '该产区已有一定样本，预警评级仍由确定性规则引擎按最小样本阈值统一计算。']
  const p = profile.value
  if (p) {
    if (!p.matched) parts.push('该县区未单独收录州市档案，按所属省份通用栽培资料给出参考。')
    parts.push(p.scopeNote + '；' + p.demoNotice)
  } else {
    parts.push('物候按当前月份与知识库栽培季节给出参考，不是实时田间观测；农时为知识库收录的栽培季节。')
  }
  return parts.join(' ')
})

const riskText = computed(() => {
  if (weatherLoading.value) return '正在读取该地区未来 7 天气象，请稍候…'
  if (!weather.value) return '该地区气象暂时不可用，风险说明仅依据知识库与真实诊断量，不作分级预警。'
  const w = weather.value
  const first = (w.warnings || [])[0]
  const map: Record<string, string> = { low: '较低', medium: '中等', high: '偏高' }
  const base = `${w.region}未来 7 天峰值病害风险指数 ${w.riskPeak}（${map[w.riskLevel] || w.riskLevel}）`
  return first ? `${base}；${first.desc || first.content || ''}` : `${base}；${w.cropNote || '暂无额外提示'}`
})

const isSelected = (name: string) => isYunnan.value
  ? selected.value?.geoName === name
  : normRegion(name) === normRegion(activeArea.value)

const chipList = computed(() => isYunnan.value
  ? cities.value.map((c) => ({ key: c.geoName, label: c.short, keyRegion: c.keyRegion }))
  : geoFeatures.value.map((f) => ({ key: f.properties.name, label: shortGeoName(f.properties.name), keyRegion: false })))

const drillAdcode = computed(() => mapMode.value === 'province'
  ? findFeatureAdcode(geoFeatures.value, activeArea.value)
  : null)

const renderChart = () => {
  if (!chartEl.value) return
  const yunnan = isYunnan.value
  const names = yunnan
    ? cities.value.map((c) => c.geoName)
    : geoFeatures.value.map((f) => f.properties.name)
  if (!names.length) return
  const data = names.map((name) => {
    if (yunnan) {
      const c = cities.value.find((x) => x.geoName === name)!
      return {
        name,
        value: c.diagnosisCount,
        itemStyle: {
          areaColor: colorOf(c.diagnosisCount),
          ...(isSelected(name)
            ? { borderColor: '#0d3a25', borderWidth: 2.4, shadowColor: 'rgba(13,58,37,.22)', shadowBlur: 9 }
            : {})
        }
      }
    }
    const active = isSelected(name)
    const count = countOfGeo(name)
    return {
      name,
      value: count,
      itemStyle: {
        areaColor: colorOf(count),
        ...(active
          ? { borderColor: '#0d3a25', borderWidth: 2.2, shadowColor: 'rgba(13,58,37,.2)', shadowBlur: 8 }
          : {})
      }
    }
  })
  const option: any = {
    tooltip: {
      trigger: 'item',
      formatter: (p: any) => {
        if (yunnan) {
          const c = cities.value.find((x) => x.geoName === p.name)
          if (!c) return p.name
          return `<strong>${c.short}</strong><br/>近 ${meta.value.days} 天模拟演练样本 ${c.diagnosisCount} 次<br/>主栽：${c.crops.join('、') || '暂无白名单数据'}<br/><span style="color:#6b7873">点击查看天气与农情</span>`
        }
        const card = cardOf(p.name)
        const crops = card?.crops?.length ? `<br/>代表作物：${card.crops.join('、')}` : ''
        return `<strong>${p.name}</strong><br/>近 ${meta.value.days} 天诊断 ${card?.count ?? 0} 次${crops}<br/><span style="color:#6b7873">点击查看天气与农情</span>`
      }
    },
    series: [{
      type: 'map',
      map: geoName.value,
      roam: false,
      zoom: yunnan ? 1.3 : 1.15,
      selectedMode: false,
      label: {
        show: true,
        fontSize: props.compact ? 9 : 11,
        color: '#254a38',
        formatter: (p: any) => {
          if (yunnan) {
            const c = cities.value.find((x) => x.geoName === p.name)
            return c?.keyRegion ? `{key|${labelOf(p.name)}}\n{sub|主推产区}` : labelOf(p.name)
          }
          return isSelected(p.name) ? `{cur|${shortGeoName(p.name)}}` : shortGeoName(p.name)
        },
        rich: {
          key: { fontSize: props.compact ? 10 : 12, fontWeight: 700, color: '#0d3a25', lineHeight: 15 },
          cur: { fontSize: props.compact ? 10 : 12, fontWeight: 700, color: '#0d3a25' },
          sub: {
            fontSize: props.compact ? 8 : 9, color: '#2f7657', backgroundColor: '#eef6f1',
            padding: [2, 4], borderRadius: 3, lineHeight: 13
          }
        }
      },
      itemStyle: { borderColor: '#ffffff', borderWidth: 1.2, areaColor: '#e9f1ec' },
      emphasis: { label: { color: '#0d3a25', fontWeight: 700 }, itemStyle: { areaColor: '#55b485' } },
      data
    }]
  }
  if (!chart) chart = echarts.init(chartEl.value)
  // setOption 不清除事件，先 off 再 on 保证重绘时只有一份监听
  chart.off('click')
  chart.on('click', (p: any) => {
    if (isYunnan.value) {
      const c = cities.value.find((x) => x.geoName === p.name)
      if (c) pickCity(c)
    } else {
      pickArea(p.name)
    }
  })
  chart.setOption(option, true)
}

const onResize = () => chart?.resize()

const fetchGeo = async (key: string, url: string) => {
  if (geoCache.has(key)) return geoCache.get(key)
  const r = await fetch(url)
  if (!r.ok) throw new Error('行政区划边界数据不可用')
  const geo = await r.json()
  if (!geo?.features?.length) throw new Error('该行政区暂无下辖边界数据')
  geoCache.set(key, geo)
  return geo
}

const loadWeather = async (name: string, cropId?: string) => {
  const seq = ++weatherSeq
  weather.value = null
  weatherLoading.value = true
  try {
    const w = await api.weather(name, cropId)
    if (seq === weatherSeq) weather.value = w
  } catch {
    if (seq === weatherSeq) weather.value = null
  } finally {
    if (seq === weatherSeq) weatherLoading.value = false
  }
}

/** 读取当前查看地区的农情档案；请求序号防快速切换时的旧响应覆盖 */
const loadProfile = async (name: string) => {
  const seq = ++profileSeq
  profile.value = null
  try {
    const p = await api.regionalProfile(name)
    if (seq === profileSeq) profile.value = p
  } catch {
    if (seq === profileSeq) profile.value = null
  }
}

const pickCity = async (c: FarmMapCity) => {
  selected.value = c
  activeArea.value = ''
  renderChart()
  void loadProfile(c.short)
  // 点击的州市与常驻产区同源时（文山州 ↔ 文山市），回传顶部业务地区名，
  // 避免地图/建议/顶部出现两种写法（第二轮复评 P0-2 的一致性验收）
  const sameAsHome = normCity(c.short) === normCity(regionName.value)
  emit('pick', { region: sameAsHome ? regionName.value : c.short, cropId: c.cropIds[0] })
  return loadWeather(c.short, c.cropIds[0])
}

/** 非云南产区：点击行政单元后取真实气象与农情档案，诊断量来自实时统计 */
const pickArea = async (name: string) => {
  activeArea.value = name
  selected.value = null
  renderChart()
  emit('pick', { region: name })
  void loadProfile(name)
  return loadWeather(name)
}

const setYunnan = () => {
  mapMode.value = 'yunnan'
  geoName.value = 'yunnan'
  geoFeatures.value = []
  countyParent.value = ''
  geoError.value = ''
}

/** 切换到当前地区所在省的行政区划图并高亮当前地区 */
const setProvince = async (seq = ++regionSeq) => {
  const code = provinceAdcode.value
  if (!code) {
    geoError.value = `暂无「${provinceName.value}」的行政区划边界数据，已回退到云南农情地图；下方详情仍为当前地区 ${regionName.value} 的真实气象。`
    setYunnan()
    selected.value = null
    activeArea.value = regionName.value
    renderChart()
    return pickArea(regionName.value)
  }
  const key = `prov-${code}`
  try {
    const geo = await fetchGeo(key, `/geo/provinces/${code}_full.json`)
    if (seq !== regionSeq) return
    echarts.registerMap(key, geo)
    mapMode.value = 'province'
    geoName.value = key
    geoFeatures.value = geo.features
    countyParent.value = ''
    geoError.value = ''
    selected.value = null
    activeArea.value = areaForRegion(regionName.value)
    renderChart()
    return pickArea(activeArea.value)
  } catch (e) {
    if (seq !== regionSeq) return
    geoError.value = `${(e as Error).message || '行政区划图加载失败'}，已回退到云南农情地图；下方详情仍为当前地区 ${regionName.value} 的真实气象。`
    setYunnan()
    selected.value = null
    activeArea.value = regionName.value
    renderChart()
    return pickArea(regionName.value)
  }
}

/** 下钻到当前地区下辖县区 */
const drillDown = async () => {
  const code = drillAdcode.value
  if (!code) return
  const seq = ++regionSeq
  countyParent.value = activeArea.value
  const key = `city-${code}`
  try {
    const geo = await api.cityGeo(code)
    if (seq !== regionSeq) return
    echarts.registerMap(key, geo as any)
    mapMode.value = 'county'
    geoName.value = key
    geoFeatures.value = geo.features
    geoError.value = ''
    renderChart()
    await pickArea(geo.features[0]?.properties?.name || countyParent.value)
  } catch (e) {
    geoError.value = `${(e as Error).message || '县区数据加载失败'}，已保留省级行政区划图。`
    countyParent.value = ''
  }
}

const backToProvince = () => setProvince()

/** 地区切换后同步地图：云南州市定位到业务图；跨省地区切到对应省份行政区划图 */
const syncRegion = async () => {
  if (!cities.value.length) return
  const seq = ++regionSeq
  const c = cityForRegion(regionName.value)
  if (c) {
    setYunnan()
    renderChart()
    return pickCity(c)
  }
  return setProvince(seq)
}

const load = async () => {
  loading.value = true
  loadError.value = ''
  try {
    const [mapRes, geo] = await Promise.all([
      api.farmMap(),
      fetch('/geo/yunnan.json').then((r) => r.json())
    ])
    cities.value = mapRes.cities
    regionCounts.value = mapRes.regions || []
    regionCards.value = mapRes.regionCards || []
    meta.value = {
      total: mapRes.total, days: mapRes.days, updatedAt: mapRes.updatedAt,
      source: mapRes.source, note: mapRes.note
    }
    echarts.registerMap('yunnan', geo)
    geoCache.set('yunnan', geo)
  } catch (e) {
    loadError.value = (e as Error).message || '农情地图加载失败'
  } finally {
    loading.value = false
  }
  // 图表容器在 v-else 分支，必须等 loading 落地、DOM 更新后再 init
  await nextTick()
  await new Promise((r) => requestAnimationFrame(() => r(null)))
  await syncRegion()
}

// 顶部「切换地区」后地图与详情必须跟着变；同步回传，预防建议一起刷新
watch(regionName, () => { if (!loading.value) syncRegion() })
// 预防建议点「回到我的常驻产区」时，地图一并回到当前地区
watch(() => props.resetSignal, () => { if (!loading.value) syncRegion() })

onMounted(() => {
  load()
  window.addEventListener('resize', onResize)
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', onResize)
  chart?.dispose()
  chart = null
})
</script>

<template>
  <section class="farm-map" :class="{ 'is-compact': compact }">
    <header class="farm-map__head">
      <div>
        <h2><AppIcon name="map-pin" :size="16" /> {{ headTitle }}</h2>
        <p>{{ headSub }}</p>
      </div>
      <div class="farm-map__head-right">
        <button v-if="mapMode === 'county'" class="farm-map__back" type="button" @click="backToProvince">
          <AppIcon name="arrow-left" :size="12" /> 返回省级
        </button>
        <button v-else-if="drillAdcode" class="farm-map__drill" type="button" @click="drillDown">
          查看 {{ activeArea }} 下辖县区 <AppIcon name="arrow-right" :size="12" />
        </button>
        <span class="farm-map__time">{{ fmtTime(meta.updatedAt) }}</span>
      </div>
    </header>

    <div v-if="loading" class="farm-map__state">正在加载产区数据与地图…</div>
    <div v-else-if="loadError" class="farm-map__state farm-map__state--err">
      {{ loadError }} <button @click="load">重试</button>
    </div>
    <template v-else>
      <div v-if="regionNote" class="farm-map__region-note" :class="{ 'is-warn': !!geoError }">
        <AppIcon name="info" :size="13" />
        <span>{{ regionNote }}</span>
      </div>
      <div class="farm-map__body">
        <div ref="chartEl" class="farm-map__chart"></div>
        <!-- 与地图点击等价的切换入口：移动端/触屏点小区域不准时也能用 -->
        <div class="farm-map__cities" role="group" aria-label="选择行政区查看农情">
          <button
            v-for="c in chipList"
            :key="c.key"
            type="button"
            :class="{ 'is-active': isSelected(c.key), 'is-key': c.keyRegion }"
            :aria-pressed="isSelected(c.key)"
            @click="isYunnan ? pickCity(cities.find((x) => x.geoName === c.key)!) : pickArea(c.key)"
          >{{ c.label }}</button>
        </div>
        <div class="farm-map__legend">
          <span>诊断量</span>
          <i v-for="(c, i) in ['#e9f1ec','#cfe5d8','#a7d2ba','#74b795','#3f8d66']" :key="i" :style="{ background: c }"></i>
          <span>少 → 多</span>
        </div>
        <p class="farm-map__note">
          颜色仅表示近 {{ meta.days }} 天真实口径诊断量，不代表风险等级；示例与演示数据不计入。{{ isYunnan ? '' : '跨省同名州市按同一口径着色，未收录地区保持中性色。' }}气象来自 Open-Meteo 真实接口。
        </p>
      </div>

      <!-- 详情：字段统一由 detailRows 产出，不伪造诊断量/物候/农时 -->
      <div v-if="selected || activeArea" class="farm-detail">
        <div class="farm-detail__head">
          <strong>{{ detailTitle }}</strong>
          <template v-if="hasYunnanData">
            <span v-if="selected?.keyRegion" class="is-key">主推产区</span>
          </template>
          <span :class="{ 'is-monitor': monitoring }">{{ monitoring ? '监测中' : '已有样本' }}</span>
          <span v-if="!isYunnan" class="is-outside">{{ provinceName || '跨省' }}产区 · {{ profile?.bandLabel || '通用栽培参考' }}</span>
        </div>
        <div class="farm-detail__grid">
          <div v-for="row in detailRows" :key="row.label"><dt>{{ row.label }}</dt><dd>{{ row.value }}</dd></div>
        </div>
        <p class="farm-detail__risk"><AppIcon name="info" :size="13" /> {{ riskText }}</p>
        <p class="farm-detail__hint">{{ detailHint }}</p>
      </div>
    </template>
  </section>
</template>

<style scoped>
.farm-map {
  background: var(--c-bg-card);
  border: 1px solid var(--c-line);
  border-radius: 14px;
  box-shadow: var(--sh-xs);
  padding: 16px;
}
.farm-map__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.farm-map__head h2 { display: flex; align-items: center; gap: 6px; margin: 0; font-size: 15px; color: var(--c-text-1); }
.farm-map__head p { margin: 5px 0 0; font-size: 12px; color: var(--c-text-3); }
.farm-map__head-right { display: flex; align-items: center; gap: 10px; flex: none; }
.farm-map__drill, .farm-map__back {
  display: inline-flex; align-items: center; gap: 4px; padding: 5px 10px;
  border: 1px solid var(--c-primary-100); border-radius: 999px;
  background: var(--c-primary-50); color: var(--c-primary-700); font-size: 11.5px; cursor: pointer;
}
.farm-map__drill:hover, .farm-map__back:hover { background: var(--c-primary-100); }
.farm-map__drill:focus-visible, .farm-map__back:focus-visible { outline: 2px solid var(--c-primary-600); outline-offset: 2px; }
.farm-map__time { font-size: 11.5px; color: var(--c-text-3); }
.farm-map__state { padding: 48px 10px; text-align: center; font-size: 13px; color: var(--c-text-3); }
.farm-map__state--err { color: var(--c-danger); }
.farm-map__state button { margin-left: 8px; padding: 6px 12px; border: 1px solid var(--c-line); border-radius: 8px; background: #fff; cursor: pointer; }
.farm-map__region-note {
  display: flex; align-items: flex-start; gap: 6px; margin-top: 10px; padding: 9px 12px;
  border: 1px solid var(--c-line-soft); border-radius: 10px;
  background: var(--c-bg-muted); color: var(--c-text-2); font-size: 12px; line-height: 1.6;
}
.farm-map__region-note.is-warn { background: var(--c-warning-bg); border-color: var(--c-warning-bg); }
.farm-map__region-note svg { flex: none; margin-top: 2px; color: var(--c-primary-600); }
.farm-map__body { margin-top: 10px; }
.farm-map__chart { width: 100%; height: 330px; }
.farm-map__cities { display: flex; gap: 6px; overflow-x: auto; padding: 2px 0 8px; scrollbar-width: thin; }
.farm-map__cities button {
  flex: none; padding: 5px 10px; min-height: 30px; border: 1px solid var(--c-line);
  border-radius: 999px; background: #fff; color: var(--c-text-2); font-size: 11.5px;
  white-space: nowrap; cursor: pointer; transition: background .15s, border-color .15s, color .15s;
}
.farm-map__cities button.is-key { border-color: var(--c-primary-100); color: var(--c-primary-700); }
.farm-map__cities button.is-active { background: var(--c-primary-600); border-color: var(--c-primary-600); color: #fff; font-weight: 600; }
.farm-map__cities button:focus-visible { outline: 2px solid var(--c-primary-600); outline-offset: 2px; }
.farm-map__legend { display: flex; align-items: center; gap: 5px; justify-content: center; font-size: 11.5px; color: var(--c-text-3); }
.farm-map__legend i { width: 20px; height: 9px; border-radius: 2px; display: block; }
.farm-map__note { margin: 8px 0 0; text-align: center; font-size: 11.5px; color: var(--c-text-3); }
.farm-detail { margin-top: 12px; padding: 14px; border-radius: 12px; background: var(--c-bg-muted); border: 1px solid var(--c-line-soft); }
.farm-detail__head { display: flex; align-items: center; gap: 9px; margin-bottom: 10px; }
.farm-detail__head strong { font-size: 14.5px; color: var(--c-text-1); }
.farm-detail__head span { font-size: 11.5px; padding: 3px 9px; border-radius: 999px; background: var(--c-primary-100); color: var(--c-primary-700); }
.farm-detail__head span.is-monitor { background: var(--c-line-soft); color: var(--c-text-3); }
.farm-detail__head span.is-key { background: var(--c-accent-100); color: var(--c-accent-600); }
.farm-detail__head span.is-outside { background: var(--c-line-soft); color: var(--c-text-2); }
.farm-detail__grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px 14px; }
.farm-detail__grid dt { font-size: 11.5px; color: var(--c-text-3); }
.farm-detail__grid dd { margin: 3px 0 0; font-size: 12.5px; color: var(--c-text-1); line-height: 1.5; }
.farm-detail__risk { display: flex; gap: 6px; align-items: flex-start; margin: 12px 0 0; font-size: 12.5px; line-height: 1.6; color: var(--c-primary-700); }
.farm-detail__hint { margin: 8px 0 0; font-size: 11.5px; line-height: 1.65; color: var(--c-text-3); }
.is-compact .farm-map__chart { height: 280px; }
@media (max-width: 480px) {
  .farm-map__head { flex-wrap: wrap; }
  .farm-map__head-right { width: 100%; justify-content: space-between; }
  .farm-map__chart { height: 280px; }
  .farm-detail__grid { gap: 8px; }
}
</style>
