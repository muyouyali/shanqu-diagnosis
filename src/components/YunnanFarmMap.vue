<script setup lang="ts">
/**
 * 云南农情地图
 * 以云南 16 州市真实行政区边界（阿里云 DataV 公开 GeoJSON）为载体，
 * 叠加近 30 天「真实诊断量」与主栽作物。颜色只表示诊断量，不表示风险等级；
 * 样本不足的产区统一显示「监测中」，不为了好看伪造红色高风险。
 */
import { ref, onMounted, onBeforeUnmount, computed, nextTick, watch } from 'vue'
import echarts from '@/data/echarts'
import AppIcon from '@/components/AppIcon.vue'
import api from '@/api'
import { useAppStore } from '@/stores/app'
import { CITY_TAG_NAME } from '@/data/cityCrops'
import type { FarmMapCity, WeatherData } from '@/types'

const props = defineProps<{ compact?: boolean }>()
const store = useAppStore()
const chartEl = ref<HTMLElement | null>(null)
const cities = ref<FarmMapCity[]>([])
const meta = ref({ total: 0, days: 30, updatedAt: '', source: '', note: '' })
const loading = ref(true)
const loadError = ref('')
const selected = ref<FarmMapCity | null>(null)
/** city = 查看云南某州市；region = 查看当前切换的跨省地区（云南地图不覆盖） */
const viewMode = ref<'city' | 'region'>('city')
const weather = ref<WeatherData | null>(null)
const weatherLoading = ref(false)
let chart: ReturnType<typeof echarts.init> | null = null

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

/** 地图标签用州市短名，避免「大理白族」这类截断残留 */
const labelOf = (geoName: string) =>
  shortOf(geoName)
    .replace(/(壮族苗族|哈尼族彝族|傣族景颇族|傈僳族|藏族|彝族|傣族|白族)自治州$/, '')
    .replace(/自治州$/, '')
    .replace(/(壮族苗族|哈尼族彝族|傣族景颇族|傈僳族|藏族|彝族|傣族|白族)$/, '')
    .replace(/(州|市)$/, '')

const fmtTime = (iso?: string) => {
  if (!iso) return '刚刚更新'
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false
  }).format(new Date(iso)) + ' 更新'
}

const regionName = computed(() => store.region || '')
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
const outsideYunnan = computed(() => viewMode.value === 'region')

const detailTitle = computed(() =>
  outsideYunnan.value ? regionName.value : (selected.value?.short || regionName.value)
)
const headSub = computed(() => outsideYunnan.value
  ? `当前地区 ${regionName.value} 不在云南产区范围 · 地图展示云南 16 州市，下方可看当前地区农情`
  : `16 州市产区 · 当前地区 ${regionName.value} · 点击州市查看天气、主栽作物与监测状态`)

/** 详情字段统一产出：跨省地区不伪造诊断量、物候与农时 */
const detailRows = computed(() => {
  const src = weather.value?.source || (weatherLoading.value ? '读取中…' : '暂不可用')
  const updated = fmtTime(meta.value.updatedAt)
  if (outsideYunnan.value) {
    return [
      { label: '真实诊断', value: '不计入云南 16 州市统计' },
      { label: '代表作物', value: CITY_TAG_NAME[regionName.value] || '知识库未收录' },
      { label: '当前物候参考', value: '未收录该产区物候' },
      { label: '栽培农时', value: '未收录该产区农时' },
      { label: '气象来源', value: src },
      { label: '数据更新时刻', value: updated }
    ]
  }
  return [
    { label: '真实诊断', value: `${selected.value?.diagnosisCount ?? 0} 次 / 近 ${meta.value.days} 天` },
    { label: '主栽作物', value: selected.value?.crops.join('、') || '暂无白名单数据' },
    { label: '当前物候参考', value: selected.value?.phenology || '知识库未收录' },
    { label: '栽培农时', value: selected.value?.season || '知识库未收录' },
    { label: '气象来源', value: src },
    { label: '数据更新时刻', value: updated }
  ]
})

const detailHint = computed(() => {
  if (outsideYunnan.value) {
    return `当前地区 ${regionName.value} 不在云南 16 州市范围，地图颜色与诊断量只代表云南产区，不代表该地区。下方已切换为该地区真实气象与代表作物；未收录的物候、农时如实留空，不做推测。`
  }
  const base = monitoring.value
    ? '该产区样本量不足，暂不发布分级预警，颜色保持中性。'
    : '该产区已有一定样本，预警评级仍由确定性规则引擎按最小样本阈值统一计算。'
  return `${base} 物候按当前月份与知识库栽培季节给出参考，不是实时田间观测；农时为知识库收录的栽培季节。`
})

const monitoring = computed(() => (selected.value?.diagnosisCount || 0) < 5)
const riskText = computed(() => {
  if (weatherLoading.value) return '正在读取该产区未来 7 天气象，请稍候…'
  if (!weather.value) return '该产区气象暂时不可用，风险说明仅依据知识库与真实诊断量，不作分级预警。'
  const w = weather.value
  const first = (w.warnings || [])[0]
  const map: Record<string, string> = { low: '较低', medium: '中等', high: '偏高' }
  const base = `${w.region}未来 7 天峰值病害风险指数 ${w.riskPeak}（${map[w.riskLevel] || w.riskLevel}）`
  return first ? `${base}；${first.desc || first.content || ''}` : `${base}；${w.cropNote || '暂无额外提示'}`
})

const isSelected = (geoName: string) => selected.value?.geoName === geoName

const renderChart = () => {
  if (!chartEl.value || !cities.value.length) return
  const data = cities.value.map((c) => ({
    name: c.geoName,
    value: c.diagnosisCount,
    itemStyle: {
      areaColor: colorOf(c.diagnosisCount),
      // 当前查看的州市用深描边标出，让「点哪看哪」有明确视觉反馈
      ...(isSelected(c.geoName)
        ? { borderColor: '#0d3a25', borderWidth: 2.4, shadowColor: 'rgba(13,58,37,.22)', shadowBlur: 9 }
        : {})
    }
  }))
  const option: any = {
    tooltip: {
      trigger: 'item',
      formatter: (p: any) => {
        const c = cities.value.find((x) => x.geoName === p.name)
        if (!c) return p.name
        return `<strong>${c.short}</strong><br/>近 ${meta.value.days} 天真实诊断 ${c.diagnosisCount} 次<br/>主栽：${c.crops.join('、') || '暂无白名单数据'}<br/><span style="color:#6b7873">点击查看天气与农情</span>`
      }
    },
    series: [{
      type: 'map',
      map: 'yunnan',
      roam: false,
      zoom: 1.3,
      selectedMode: false,
      // 分层注记：主推产区加「主推产区」小徽标，其余州市保持普通注记
      label: {
        show: true,
        fontSize: props.compact ? 9 : 11,
        color: '#254a38',
        formatter: (p: any) => {
          const c = cities.value.find((x) => x.geoName === p.name)
          return c?.keyRegion ? `{key|${labelOf(p.name)}}\n{sub|主推产区}` : labelOf(p.name)
        },
        rich: {
          key: { fontSize: props.compact ? 10 : 12, fontWeight: 700, color: '#0d3a25', lineHeight: 15 },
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
  // setOption 不清除事件，先 off 再 on 保证重试/重绘时只有一份监听
  chart.off('click')
  chart.on('click', (p: any) => {
    const c = cities.value.find((x) => x.geoName === p.name)
    if (c) pickCity(c)
  })
  chart.setOption(option, true)
}

const onResize = () => chart?.resize()

const pickCity = async (c: FarmMapCity) => {
  viewMode.value = 'city'
  selected.value = c
  weather.value = null
  weatherLoading.value = true
  // 立即刷新选中描边，不等天气返回
  renderChart()
  try {
    weather.value = await api.weather(c.short, c.cropIds[0])
  } catch {
    weather.value = null
  } finally {
    weatherLoading.value = false
  }
}

/** 地区切换后同步视图：云南州市定位到地图；跨省地区切到「当前地区」农情卡 */
const syncRegion = async () => {
  if (!cities.value.length) return
  const c = cityForRegion(regionName.value)
  if (c) return pickCity(c)
  viewMode.value = 'region'
  selected.value = null
  weather.value = null
  weatherLoading.value = true
  renderChart()
  try {
    weather.value = await api.weather(regionName.value)
  } catch {
    weather.value = null
  } finally {
    weatherLoading.value = false
  }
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
    meta.value = {
      total: mapRes.total, days: mapRes.days, updatedAt: mapRes.updatedAt,
      source: mapRes.source, note: mapRes.note
    }
    echarts.registerMap('yunnan', geo)
    // 默认跟随当前地区；跨省地区由 syncRegion 切到「当前地区」视图
    const initial = cityForRegion(regionName.value)
    selected.value = initial || mapRes.cities.find((c) => c.short === '文山州') || mapRes.cities[0] || null
    viewMode.value = initial ? 'city' : 'region'
  } catch (e) {
    loadError.value = (e as Error).message || '农情地图加载失败'
  } finally {
    loading.value = false
  }
  // 图表容器在 v-else 分支，必须等 loading 落地、DOM 更新后再 init
  await nextTick()
  await new Promise((r) => requestAnimationFrame(() => r(null)))
  renderChart()
  await syncRegion()
}

// 顶部「切换地区」后必须跟着变，不能停留在文山州
watch(regionName, () => { if (!loading.value) syncRegion() })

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
        <h2><AppIcon name="map-pin" :size="16" /> 云南农情地图</h2>
        <p>{{ headSub }}</p>
      </div>
      <span class="farm-map__time">{{ fmtTime(meta.updatedAt) }}</span>
    </header>

    <div v-if="loading" class="farm-map__state">正在加载产区数据与地图…</div>
    <div v-else-if="loadError" class="farm-map__state farm-map__state--err">
      {{ loadError }} <button @click="load">重试</button>
    </div>
    <template v-else>
      <!-- 当前地区不属于云南 16 州市时给明确解释，避免「切了地区地图没反应」 -->
      <div v-if="outsideYunnan" class="farm-map__region-note">
        <AppIcon name="info" :size="13" />
        当前地区 <strong>{{ regionName }}</strong> 不在云南 16 州市范围，地图展示的是云南产区农情；下方详情已切换为该地区农情，点击州市仍可查看云南产区。
      </div>
      <div class="farm-map__body">
        <div ref="chartEl" class="farm-map__chart"></div>
        <!-- 与地图点击等价的州市切换入口：移动端/触屏点小区域不准时也能用 -->
        <div class="farm-map__cities" role="group" aria-label="选择州市查看农情">
          <button
            v-for="c in cities"
            :key="c.geoName"
            type="button"
            :class="{ 'is-active': isSelected(c.geoName), 'is-key': c.keyRegion }"
            :aria-pressed="isSelected(c.geoName)"
            @click="pickCity(c)"
          >{{ c.short }}</button>
        </div>
        <div class="farm-map__legend">
          <span>诊断量</span>
          <i v-for="(c, i) in ['#e9f1ec','#cfe5d8','#a7d2ba','#74b795','#3f8d66']" :key="i" :style="{ background: c }"></i>
          <span>少 → 多</span>
        </div>
        <p class="farm-map__note">颜色仅表示近 {{ meta.days }} 天真实诊断量，不代表风险等级；示例与演示数据不计入。</p>
      </div>

      <!-- 州市 / 当前地区详情：字段统一由 detailRows 产出，杜绝切地区后仍显示文山州 -->
      <div v-if="selected || outsideYunnan" class="farm-detail">
        <div class="farm-detail__head">
          <strong>{{ detailTitle }}</strong>
          <template v-if="!outsideYunnan">
            <span v-if="selected?.keyRegion" class="is-key">主推产区</span>
            <span :class="{ 'is-monitor': monitoring }">{{ monitoring ? '监测中' : '已有样本' }}</span>
          </template>
          <span v-else class="is-outside">云南产区外</span>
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
.farm-map__time { flex: none; font-size: 11.5px; color: var(--c-text-3); }
.farm-map__state { padding: 48px 10px; text-align: center; font-size: 13px; color: var(--c-text-3); }
.farm-map__state--err { color: var(--c-danger); }
.farm-map__state button { margin-left: 8px; padding: 6px 12px; border: 1px solid var(--c-line); border-radius: 8px; background: #fff; cursor: pointer; }
.farm-map__region-note {
  display: flex; align-items: flex-start; gap: 6px; margin-top: 10px; padding: 9px 12px;
  border: 1px solid var(--c-line-soft); border-radius: 10px;
  background: var(--c-bg-muted); color: var(--c-text-2); font-size: 12px; line-height: 1.6;
}
.farm-map__region-note svg { flex: none; margin-top: 2px; color: var(--c-primary-600); }
.farm-map__region-note strong { color: var(--c-primary-700); }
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
  .farm-map__chart { height: 280px; }
  .farm-detail__grid { gap: 8px; }
}
</style>
