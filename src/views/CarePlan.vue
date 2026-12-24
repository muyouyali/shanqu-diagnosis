<script setup lang="ts">
/**
 * 7 天农事处置闭环
 * 计划由服务端确定性规则 + 真实天气 + 本次诊断方案生成，状态写回服务端；
 * 页面不编造农事动作，也不把「演示计划」说成 AI 预测。
 */
import { ref, computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AppIcon from '@/components/AppIcon.vue'
import api from '@/api'
import { useAppStore } from '@/stores/app'
import type { CarePlan, CareDay } from '@/types'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const plan = ref<CarePlan | null>(null)
const loading = ref(true)
const error = ref('')
const errorStatus = ref(0)
const busyDay = ref(0)

const recordId = computed(() => String(route.params.id || ''))
const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)

const STATUS_TEXT: Record<CareDay['status'], string> = {
  pending: '待执行', done: '已完成', delayed: '已推迟', question: '有疑问'
}

const load = async () => {
  loading.value = true
  error.value = ''
  errorStatus.value = 0
  try {
    plan.value = await api.carePlan(recordId.value)
  } catch (e) {
    const err = e as Error & { httpStatus?: number }
    errorStatus.value = err.httpStatus || 0
    error.value = err.httpStatus === 401
      ? '请先登录后查看属于自己的处置计划'
      : err.httpStatus === 403
        ? '只能查看自己诊断记录的处置计划'
        : err.message || '处置计划加载失败'
  } finally {
    loading.value = false
  }
}

const setStatus = async (item: CareDay, status: CareDay['status']) => {
  if (busyDay.value) return
  busyDay.value = item.day
  try {
    const updated = await api.careDay(recordId.value, item.day, { status })
    plan.value = updated
    store.showToast(`第 ${item.day} 天已标记为「${STATUS_TEXT[status]}」`, 'success')
  } catch (e) {
    store.showToast((e as Error).message || '状态保存失败，请重试', 'error')
  } finally {
    busyDay.value = 0
  }
}

const progress = computed(() => {
  const items = plan.value?.items || []
  return items.length ? Math.round(items.filter((x) => x.status === 'done').length / items.length * 100) : 0
})

onMounted(load)
</script>

<template>
  <div class="care">
    <header class="care__head">
      <button class="care__back" aria-label="返回" @click="router.back()"><AppIcon name="arrow-left" :size="17" /></button>
      <div>
        <h1>7 天处置计划</h1>
        <p>不是一次性报告：每天做什么、何时复诊都在这一条线上</p>
      </div>
    </header>

    <div v-if="loading" class="care__state">正在结合天气与诊断方案生成计划…</div>
    <div v-else-if="error" class="care__state care__state--error">
      <AppIcon name="alert" :size="18" />
      <p>{{ error }}</p>
      <p v-if="errorStatus === 404" class="care__state-hint">
        这条诊断记录已被清理，或来自旧的演示链接。请回到首页，从「今日农事待办」重新进入处置计划。
      </p>
      <button v-if="errorStatus === 404" class="care__retry" @click="router.push('/')">返回首页</button>
      <button v-else class="care__retry" @click="load">重试</button>
    </div>

    <template v-else-if="plan">
      <!-- 概览 -->
      <section class="care__overview">
        <div class="care__ov-row">
          <span class="care__ov-label">{{ plan.cropName || '作物' }} · {{ plan.diseaseName || '诊断结论' }}</span>
          <span class="care__ov-region">{{ plan.region }}</span>
        </div>
        <p class="care__ov-sub">起始 {{ plan.startDate }} · 规则 {{ plan.ruleVersion }}</p>
        <div class="care__progress"><i :style="{ width: progress + '%' }"></i></div>
        <p class="care__ov-sub">已完成 {{ progress }}% · 状态保存在服务端，换设备也能继续</p>
      </section>

      <!-- 施药窗口 -->
      <section v-if="plan.sprayWindow" class="care__window">
        <AppIcon name="cloud" :size="17" />
        <div>
          <strong>{{ plan.sprayWindow.expired ? '施药窗口已过 · 需重新评估' : '可操作施药窗口' }}：第 {{ plan.sprayWindow.day }} 天（{{ plan.sprayWindow.date }}）</strong>
          <p v-if="plan.sprayWindow.simulated" class="care__window-expired">当前气象源为模拟数据，该窗口仅用于演示规则排布，不作为实际施药依据；请以实时天气与农药标签为准。</p>
          <p v-if="plan.sprayWindow.expired" class="care__window-expired">该窗口日期已过，请勿按过期窗口执行；请结合当前天气、作物生育期与农药标签重新评估施药时机，必要时把任务顺延或申请专家复核。</p>
          <p>降水概率 {{ plan.sprayWindow.rainProb }}%{{ plan.sprayWindow.tight ? '，属雨歇抢晴窗口，请避开降雨时段' : '，为清园后 4 天内最低' }}；施药任务已排在第 {{ plan.sprayWindow.day }} 天。气象来源：{{ plan.weatherSource }}</p>
          <p class="care__window-reason">{{ plan.sprayWindow.reason }}</p>
        </div>
      </section>

      <!-- 7 天任务 -->
      <div class="care__days">
        <article
          v-for="d in plan.items"
          :key="d.day"
          class="care-day"
          :class="{ 'is-today': d.date === today, 'is-overdue': d.overdue, [`is-${d.status}`]: true }"
        >
          <div class="care-day__top">
            <span class="care-day__no">D{{ d.day }}</span>
            <div class="care-day__date">
              <strong>{{ d.date }}</strong>
              <span>{{ d.weather }}</span>
            </div>
            <span v-if="d.windowTag" class="care-day__tag">{{ d.windowTag }}</span>
            <span v-if="d.date === today" class="care-day__today">今天</span>
            <span v-if="d.overdue" class="care-day__overdue">已逾期</span>
            <span class="care-day__status" :class="`care-day__status--${d.status}`">{{ STATUS_TEXT[d.status] }}</span>
          </div>

          <h3 class="care-day__title">{{ d.title }}</h3>
          <p class="care-day__detail">{{ d.detail }}</p>
          <p v-if="d.window" class="care-day__window">{{ d.window }}</p>
          <p class="care-day__reason">依据：{{ d.reason }}</p>
          <p v-if="d.note" class="care-day__note">备注：{{ d.note }}</p>

          <div class="care-day__actions">
            <button :disabled="busyDay === d.day || d.status === 'done'" @click="setStatus(d, 'done')">已完成</button>
            <button :disabled="busyDay === d.day || d.status === 'delayed'" @click="setStatus(d, 'delayed')">推迟</button>
            <button :disabled="busyDay === d.day || d.status === 'question'" @click="setStatus(d, 'question')">有疑问</button>
            <button v-if="d.overdue && d.status === 'pending'" class="care-day__delay" @click="setStatus(d, 'delayed')">顺延/重新评估</button>
            <button v-if="d.status !== 'pending'" @click="setStatus(d, 'pending')">重置</button>
          </div>
          <button v-if="d.status === 'question'" class="care-day__ask" @click="router.push('/ask-expert')">
            去问专家 <AppIcon name="arrow-right" :size="13" />
          </button>
          <button v-if="d.day === 7" class="care-day__ask care-day__ask--compare" @click="router.push(`/followup/${plan.recordId}`)">
            上传复诊照片对比 · 加重可一键复核 <AppIcon name="arrow-right" :size="13" />
          </button>
        </article>
      </div>

      <!-- 底部闭环 -->
      <section class="care__footer">
        <p><AppIcon name="info" :size="14" /> 计划由确定性规则结合真实天气与本次诊断方案生成，不是 AI 预测的产量或病情结论；具体用药以农药标签和当地植保站指导为准。</p>
        <div class="care__footer-btns">
          <button @click="router.push(`/result/${plan.recordId}`)">查看原诊断报告</button>
          <button class="is-primary" @click="router.push(`/followup/${plan.recordId}`)">复诊拍照对比</button>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.care {
  min-height: 100dvh;
  padding: 20px 16px calc(120px + env(safe-area-inset-bottom, 0px));
  background: var(--c-bg-page);
  max-width: 1280px;
  margin: 0 auto;
}
.care__head {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 18px;
}
.care__back {
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: 12px;
  border: 1px solid var(--c-line);
  background: var(--c-bg-card);
  color: var(--c-text-1);
  display: grid;
  place-items: center;
  cursor: pointer;
}
.care__head h1 { margin: 0; font-size: 20px; color: var(--c-text-1); }
.care__head p { margin: 3px 0 0; font-size: 12.5px; color: var(--c-text-3); }
.care__state {
  padding: 40px 20px;
  text-align: center;
  color: var(--c-text-3);
  font-size: 14px;
}
.care__state--error { color: var(--c-danger); }
.care__state-hint { margin: 8px auto 0; max-width: 420px; line-height: 1.6; font-size: 12.5px; color: var(--c-text-3); }
.care__retry {
  margin-top: 12px;
  min-height: 40px;
  padding: 0 18px;
  border: 1px solid var(--c-line);
  border-radius: 10px;
  background: var(--c-bg-card);
  color: var(--c-text-1);
  cursor: pointer;
}
.care__overview, .care__window, .care-day, .care__footer {
  background: var(--c-bg-card);
  border: 1px solid var(--c-line);
  border-radius: 14px;
  box-shadow: var(--sh-xs);
}
.care__overview { padding: 16px; margin-bottom: 12px; }
.care__ov-row { display: flex; justify-content: space-between; gap: 10px; align-items: center; }
.care__ov-label { font-size: 15px; font-weight: 700; color: var(--c-text-1); }
.care__ov-region { font-size: 12.5px; color: var(--c-primary-600); background: var(--c-primary-50); padding: 4px 10px; border-radius: 999px; }
.care__ov-sub { margin: 8px 0 0; font-size: 12px; color: var(--c-text-3); }
.care__progress { height: 7px; border-radius: 999px; background: var(--c-line-soft); margin-top: 12px; overflow: hidden; }
.care__progress i { display: block; height: 100%; background: var(--c-primary-500); transition: width 400ms; }
.care__window {
  display: flex; gap: 10px; padding: 14px 16px; margin-bottom: 14px;
  background: var(--c-primary-50); border-color: var(--c-primary-200);
  color: var(--c-primary-800);
}
.care__window strong { font-size: 13.5px; }
.care__window p { margin: 5px 0 0; font-size: 12px; line-height: 1.6; color: var(--c-text-2); }
.care__window .care__window-reason { font-size: 11.5px; color: var(--c-text-3); }
.care__days { display: flex; flex-direction: column; gap: 12px; }
.care-day { padding: 15px; }
.care-day.is-today { border-color: var(--c-primary-400); box-shadow: var(--sh-sm); }
.care-day.is-done { background: var(--c-bg-muted); }
.care-day__top { display: flex; align-items: center; gap: 9px; flex-wrap: wrap; }
.care-day__no {
  flex: none; min-width: 34px; padding: 5px 6px; border-radius: 8px;
  background: var(--c-primary-600); color: #fff; font-size: 12px; font-weight: 700; text-align: center;
}
.care-day__date { display: flex; flex-direction: column; min-width: 0; }
.care-day__date strong { font-size: 13px; color: var(--c-text-1); }
.care-day__date span { font-size: 11.5px; color: var(--c-text-3); }
.care-day__tag, .care-day__today {
  font-size: 11px; padding: 3px 8px; border-radius: 999px;
  background: var(--c-accent-100); color: var(--c-accent-600); font-weight: 600;
}
.care-day__today { background: var(--c-primary-100); color: var(--c-primary-700); }
.care__window-expired {
  margin: 6px 0 0;
  padding: 7px 9px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.6;
  color: #a3411c;
  background: #fdeee6;
  border: 1px solid #f2cfbb;
}

.care-day.is-overdue { border-color: #eebfa6; }
.care-day__overdue {
  padding: 3px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  color: #a3411c;
  background: #fdeee6;
}
.care-day__delay { color: #a3411c; border-color: #eebfa6; }

.care-day__status { margin-left: auto; font-size: 11.5px; padding: 3px 9px; border-radius: 999px; background: var(--c-line-soft); color: var(--c-text-3); }
.care-day__status--done { background: var(--c-primary-100); color: var(--c-primary-700); }
.care-day__status--delayed { background: var(--c-warning-bg); color: var(--c-accent-600); }
.care-day__status--question { background: var(--c-danger-bg); color: var(--c-danger); }
.care-day__title { margin: 12px 0 5px; font-size: 15px; color: var(--c-text-1); }
.care-day__detail { margin: 0; font-size: 13px; line-height: 1.65; color: var(--c-text-2); }
.care-day__window { margin: 8px 0 0; font-size: 12.5px; color: var(--c-primary-700); }
.care-day__reason, .care-day__note { margin: 8px 0 0; font-size: 11.5px; line-height: 1.6; color: var(--c-text-3); }
.care-day__actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 12px; }
.care-day__actions button {
  min-height: 40px; padding: 0 14px; border-radius: 10px;
  border: 1px solid var(--c-line); background: var(--c-bg-muted);
  color: var(--c-text-2); font-size: 12.5px; cursor: pointer;
}
.care-day__actions button:disabled { opacity: 0.45; cursor: not-allowed; }
.care-day__actions button:first-child { border-color: var(--c-primary-300); color: var(--c-primary-700); background: var(--c-primary-50); }
.care-day__ask {
  display: inline-flex; align-items: center; gap: 5px; margin-top: 10px;
  min-height: 40px; padding: 0 14px; border: none; border-radius: 10px;
  background: var(--c-primary-600); color: #fff; font-size: 12.5px; cursor: pointer;
}
.care-day__ask--compare { background: var(--c-primary-50); color: var(--c-primary-700); border: 1px solid var(--c-primary-300); }
.care__footer { margin-top: 16px; padding: 16px; }
.care__footer p { display: flex; gap: 7px; align-items: flex-start; margin: 0; font-size: 12px; line-height: 1.7; color: var(--c-text-3); }
.care__footer-btns { display: flex; gap: 10px; margin-top: 14px; }
.care__footer-btns button {
  flex: 1; min-height: 44px; border-radius: 12px; border: 1px solid var(--c-line);
  background: var(--c-bg-muted); color: var(--c-text-2); font-size: 13px; cursor: pointer;
}
.care__footer-btns button.is-primary { background: var(--c-primary-600); border-color: var(--c-primary-600); color: #fff; }
</style>
