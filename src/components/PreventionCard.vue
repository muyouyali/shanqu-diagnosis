<script setup lang="ts">
/**
 * 个性化预防建议（报告 6.2 尾段）
 * 因子（海拔 / 物候 / 连续降雨 / 湿度温度）与逐条建议均由服务端确定性规则生成，
 * 每条建议可展开「为什么给这条建议」，显示触发因子数值与来源，不做风险评级、不给药剂剂量。
 */
import { ref, watch, onMounted, computed } from 'vue'
import { useAppStore } from '@/stores/app'
import AppIcon from '@/components/AppIcon.vue'
import api from '@/api'
import type { PreventionResponse } from '@/types'

/** region/cropId 由首页按地图选择传入；不传时退回「我的常驻产区」 */
const props = defineProps<{ region?: string; cropId?: string; focusLabel?: string }>()
const emit = defineEmits<{ (e: 'reset'): void }>()
const store = useAppStore()
const useRegion = computed(() => props.region || store.region)
const useCropId = computed(() => props.cropId || store.selectedCropId)
const normCity = (s?: string) => String(s || '').replace(/(白族自治州|壮族苗族|哈尼族彝族|傣族景颇族|彝族|傣族|白族|藏族|傈僳族)?(自治州|州|市)$/, '')
const isFocused = computed(() => !!props.region && normCity(props.region) !== normCity(store.region))
const data = ref<PreventionResponse | null>(null)
const loading = ref(true)
const failed = ref(false)
const openReasons = ref<Set<string>>(new Set())
/** 移动端默认收起建议明细，缩短首页长度；因子卡仍常驻 */
const expanded = ref(typeof window === 'undefined' || window.innerWidth > 720)
let seq = 0

const load = async () => {
  const my = ++seq
  loading.value = true
  failed.value = false
  try {
    const r = await api.prevention({
      region: useRegion.value,
      cropId: useCropId.value || ''
    })
    if (my !== seq) return // 快速切换地区时丢弃旧响应
    data.value = r
  } catch {
    if (my === seq) failed.value = true
  } finally {
    if (my === seq) loading.value = false
  }
}

onMounted(load)
watch(() => [useRegion.value, useCropId.value], load)

const toggleReason = (id: string) => {
  const next = new Set(openReasons.value)
  next.has(id) ? next.delete(id) : next.add(id)
  openReasons.value = next
}

const fmtTime = (iso?: string) => {
  if (!iso) return '刚刚'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '刚刚'
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false
  }).format(d)
}

const factorLabel = (key: string) =>
  data.value?.factors.find((f) => f.key === key)?.label || key
</script>

<template>
  <div class="pv">
    <div class="pv__head">
      <div class="pv__title-wrap">
        <span class="pv__icon"><AppIcon name="leaf" :size="17" :stroke="1.9" /></span>
        <div>
          <h2 class="pv__title">个性化预防建议</h2>
          <p class="pv__sub">
            {{ data?.cropName || '当前地区主栽作物' }} · {{ data?.region || useRegion }}
            <span v-if="data">· 规则版 {{ data.ruleVersion }} · {{ fmtTime(data.generatedAt) }} 生成</span>
          </p>
          <p v-if="focusLabel" class="pv__scope" :class="{ 'pv__scope--focus': isFocused }">
            <AppIcon name="map-pin" :size="12" />
            {{ isFocused ? `当前查看：${focusLabel}（地图所选，非常驻产区）` : `我的常驻产区：${focusLabel}` }}
            <button v-if="isFocused" type="button" class="pv__scope-btn" @click="emit('reset')">回到我的常驻产区</button>
          </p>
        </div>
      </div>
      <span class="pv__tag">确定性规则 · 非 AI 生成</span>
    </div>

    <div v-if="loading" class="pv__state">正在结合当地气象与知识库生成预防建议…</div>
    <div v-else-if="failed" class="pv__state pv__state--err">
      预防建议暂时不可用，天气与知识库功能不受影响。
      <button type="button" class="pv__retry" @click="load">重新加载</button>
    </div>
    <template v-else-if="data">
      <!-- 可解释因子：同色系明度梯度，只表示因子强度，不借用风险等级色 -->
      <div class="pv__factors">
        <div
          v-for="f in data.factors"
          :key="f.key"
          class="pv__factor"
          :class="`pv__factor--${f.level}`"
          :title="f.source"
        >
          <span class="pv__factor-label">{{ f.label }}</span>
          <strong class="pv__factor-value">{{ f.value }}</strong>
          <span class="pv__factor-note">{{ f.note }}</span>
        </div>
      </div>

      <button v-if="data?.advice?.length" type="button" class="pv__fold" :aria-expanded="expanded" @click="expanded = !expanded">
        {{ expanded ? '收起建议明细' : `展开 ${data.advice.length} 条预防建议` }}
      </button>
      <ul v-if="expanded" class="pv__list">
        <li v-for="(a, i) in data.advice" :key="a.id" class="pv__item">
          <div class="pv__item-main">
            <span class="pv__num">{{ String(i + 1).padStart(2, '0') }}</span>
            <div class="pv__item-body">
              <div class="pv__item-title">
                {{ a.title }}
                <span v-if="a.priority === 'high'" class="pv__priority">优先</span>
              </div>
              <p class="pv__detail">{{ a.detail }}</p>
              <button
                type="button"
                class="pv__why"
                :aria-expanded="openReasons.has(a.id)"
                @click="toggleReason(a.id)"
              >
                <AppIcon name="info" :size="13" />
                {{ openReasons.has(a.id) ? '收起依据' : '为什么给这条建议' }}
              </button>
              <div v-if="openReasons.has(a.id)" class="pv__reason">
                <p><b>触发依据</b>{{ a.reason }}</p>
                <p><b>关联因子</b>{{ a.factorKeys.map(factorLabel).join('、') || '—' }}</p>
                <p><b>来源</b>{{ a.source }}</p>
              </div>
            </div>
          </div>
        </li>
      </ul>

      <div class="pv__foot">
        <p class="pv__disclaimer">{{ data.disclaimer }}</p>
        <p class="pv__source">
          气象来源：{{ data.weatherSource }}
          <template v-if="data.weatherUpdated"> · {{ fmtTime(data.weatherUpdated) }} 更新</template>
        </p>
      </div>
    </template>
  </div>
</template>

<style scoped>
.pv {
  background: var(--c-bg-card, #fff);
  border: 1px solid #e3ece6;
  border-radius: 18px;
  padding: 18px 20px 16px;
  box-shadow: 0 8px 28px -20px rgba(20, 60, 40, 0.35);
}

.pv__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.pv__title-wrap {
  display: flex;
  align-items: center;
  gap: 11px;
  min-width: 0;
}

.pv__icon {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  flex: 0 0 auto;
  border-radius: 11px;
  color: #1f6b4a;
  background: #eef6f0;
}

.pv__title {
  margin: 0;
  font-size: 16px;
  font-weight: 800;
  color: #16261e;
  letter-spacing: 0.2px;
}

.pv__sub {
  margin: 3px 0 0;
  font-size: 11.5px;
  line-height: 1.6;
  color: #6b7873;
}

.pv__fold {
  display: block; width: 100%; margin: 12px 0 0; padding: 9px;
  border: 1px dashed rgba(31, 107, 74, 0.28); border-radius: 10px;
  background: rgba(255, 255, 255, 0.55); color: var(--c-primary-700);
  font-size: 12.5px; font-weight: 700; cursor: pointer;
}

.pv__scope {
  display: flex; align-items: center; flex-wrap: wrap; gap: 5px;
  margin: 6px 0 0; font-size: 11.5px; line-height: 1.5; color: var(--c-text-3);
}
.pv__scope--focus { color: var(--c-primary-700); font-weight: 600; }
.pv__scope-btn {
  border: none; background: none; padding: 0 2px; font-size: 11.5px;
  color: var(--c-primary-action); font-weight: 700; text-decoration: underline;
  text-underline-offset: 2px; cursor: pointer;
}

.pv__tag {
  padding: 5px 10px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  color: #3b6a54;
  background: #f0f7f2;
  border: 1px solid #d8e9de;
  white-space: nowrap;
}

.pv__state {
  padding: 26px 10px;
  text-align: center;
  font-size: 13px;
  color: #6b7873;
}

.pv__state--err { color: #8a6420; }

.pv__retry {
  margin-left: 8px;
  padding: 6px 12px;
  border: 1px solid #b9cfc1;
  border-radius: 8px;
  background: #f7faf8;
  color: #1f6b4a;
  font-size: 12px;
  font-weight: 600;
}

.pv__factors {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 9px;
  margin: 14px 0 16px;
}

.pv__factor {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 11px 12px;
  border-radius: 12px;
  border: 1px solid #e5eee8;
  background: #f8fbf9;
}

/* 同色系明度梯度：只表达因子强度，不表示疫情风险等级 */
.pv__factor--high { background: #e3f2e9; border-color: #bfe0cd; }
.pv__factor--medium { background: #eef6f0; border-color: #d5e8dc; }
.pv__factor--low { background: #f8fbf9; border-color: #e5eee8; }

.pv__factor-label {
  font-size: 11px;
  font-weight: 700;
  color: #3b6a54;
  letter-spacing: 0.4px;
}

.pv__factor-value {
  font-size: 12.5px;
  font-weight: 800;
  color: #17392a;
  line-height: 1.4;
}

.pv__factor-note {
  font-size: 11px;
  line-height: 1.55;
  color: #62726a;
}

.pv__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.pv__item {
  border: 1px solid #e9f0eb;
  border-radius: 13px;
  padding: 12px 13px;
  background: #fff;
}

.pv__item-main {
  display: flex;
  gap: 11px;
}

.pv__num {
  flex: 0 0 auto;
  font-size: 12px;
  font-weight: 800;
  color: #7fae94;
  padding-top: 2px;
}

.pv__item-body { min-width: 0; flex: 1; }

.pv__item-title {
  font-size: 13.5px;
  font-weight: 700;
  color: #1b2c23;
  line-height: 1.55;
}

.pv__priority {
  display: inline-block;
  margin-left: 6px;
  padding: 1px 7px;
  border-radius: 6px;
  font-size: 10.5px;
  font-weight: 700;
  color: #1f6b4a;
  background: #e6f3eb;
  vertical-align: 1px;
}

.pv__detail {
  margin: 5px 0 0;
  font-size: 12.5px;
  line-height: 1.7;
  color: #4b5b52;
}

.pv__why {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 34px;
  margin-top: 5px;
  padding: 4px 9px;
  border: 1px solid #dce9e0;
  border-radius: 8px;
  background: #f7fbf8;
  color: #317057;
  font-size: 11.5px;
  font-weight: 600;
}

.pv__why:hover { background: #eef6f0; }

.pv__reason {
  margin-top: 7px;
  padding: 10px 11px;
  border-radius: 10px;
  background: #f5f9f6;
  border: 1px dashed #d3e6da;
}

.pv__reason p {
  margin: 0 0 5px;
  font-size: 11.5px;
  line-height: 1.65;
  color: #4a5b51;
}

.pv__reason p:last-child { margin-bottom: 0; }

.pv__reason b {
  display: inline-block;
  min-width: 56px;
  color: #2c6047;
  font-weight: 700;
}

.pv__foot {
  margin-top: 13px;
  padding-top: 11px;
  border-top: 1px solid #eef3ef;
}

.pv__disclaimer {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.65;
  color: #6b7873;
}

.pv__source {
  margin: 5px 0 0;
  font-size: 11px;
  color: #8a9690;
}

@media (max-width: 900px) {
  .pv__factors { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

@media (max-width: 480px) {
  .pv { padding: 15px 13px 13px; border-radius: 15px; }
  .pv__tag { font-size: 10.5px; }
  .pv__factor-note { font-size: 10.5px; }
}
</style>
