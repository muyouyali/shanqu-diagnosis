<script setup lang="ts">
/**
 * 复诊拍照对比（7 天处置闭环的最后一环）
 * 农户对同一田块/植株拍新照片，与本次诊断原图并排比较，自评病斑变化；
 * 判断为「加重」时可一键携带两张照片申请专家人工复核。
 * 变化由农户自评，不冒充模型识别结论，也不写入诊统计。
 */
import { ref, computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AppIcon from '@/components/AppIcon.vue'
import api from '@/api'
import { useAppStore } from '@/stores/app'
import type { RecordItem, FollowUpItem, OutcomeFeedbackItem } from '@/types'
import { fmtDateTime } from '@/data/time'

const route = useRoute()
const router = useRouter()
const store = useAppStore()
const recordId = computed(() => String(route.params.id || ''))
const record = ref<RecordItem | null>(null)
const history = ref<FollowUpItem[]>([])
/** 转归回流：我授权过的知识库候选（未审核前不入库） */
const feedbacks = ref<OutcomeFeedbackItem[]>([])
const consentBusy = ref<number | null>(null)
const feedbackOf = (followUpId: number | string) =>
  feedbacks.value.find((x) => String(x.followUpId) === String(followUpId))
const loading = ref(true)
const error = ref('')

const newImage = ref('')
const fileName = ref('')
const change = ref<'improved' | 'stable' | 'worse' | ''>('')
const note = ref('')
const saving = ref(false)
const saved = ref<FollowUpItem | null>(null)
const reviewSending = ref(false)
const reviewDone = ref(false)
const fileRef = ref<HTMLInputElement | null>(null)

const diseaseName = computed(() => (record.value as any)?.diagnosis?.results?.[0]?.name || '本次诊断')
const confidence = computed(() => {
  const c = (record.value as any)?.diagnosis?.results?.[0]?.confidence
  return typeof c === 'number' ? c : null
})
const originalImage = computed(() => record.value?.imageThumb || '')

const CHANGES = [
  { key: 'improved', label: '已好转', desc: '病斑不再扩展、新叶正常' },
  { key: 'stable', label: '未见变化', desc: '和原图差不多，继续观察' },
  { key: 'worse', label: '加重了', desc: '病斑扩大或新叶也出现症状' }
] as const

/** 压缩复诊照片：控制持久化体积，不做画质增强或伪造内容 */
const compress = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = (e) => {
      const img = new Image()
      img.onload = () => {
        const MAX = 960
        let { width, height } = img
        if (width > MAX || height > MAX) {
          const ratio = Math.min(MAX / width, MAX / height)
          width = Math.round(width * ratio)
          height = Math.round(height * ratio)
        }
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const ctx = canvas.getContext('2d')
        if (!ctx) return reject(new Error('canvas 不可用'))
        ctx.drawImage(img, 0, 0, width, height)
        resolve(canvas.toDataURL('image/jpeg', 0.82))
      }
      img.onerror = () => reject(new Error('图片解析失败'))
      img.src = e.target?.result as string
    }
    reader.onerror = () => reject(new Error('文件读取失败'))
    reader.readAsDataURL(file)
  })

const onFile = async (e: Event) => {
  const file = (e.target as HTMLInputElement).files?.[0]
  if (!file) return
  if (!['image/jpeg', 'image/png'].includes(file.type) || file.size > 10 * 1024 * 1024) {
    store.showToast('仅支持 10MB 以内的 jpg/png 照片', 'error')
    return
  }
  try {
    newImage.value = await compress(file)
    fileName.value = file.name
    saved.value = null
    reviewDone.value = false
  } catch (err) {
    store.showToast((err as Error).message || '照片读取失败', 'error')
  }
}

const load = async () => {
  loading.value = true
  error.value = ''
  try {
    const [r, h] = await Promise.all([
      api.record(recordId.value),
      api.followUps(recordId.value)
    ])
    record.value = r
    history.value = h.items
    api.myOutcomeFeedback().then((f) => { feedbacks.value = f.items }).catch(() => {})
  } catch (e) {
    const err = e as Error & { httpStatus?: number }
    error.value = err.httpStatus === 403
      ? '只能查看自己诊断记录的复诊对比'
      : err.httpStatus === 404
        ? '诊断记录不存在'
        : err.message || '加载失败'
  } finally {
    loading.value = false
  }
}

const save = async () => {
  if (!newImage.value || !change.value || saving.value) return
  saving.value = true
  try {
    const r = await api.saveFollowUp({
      recordId: recordId.value,
      image: newImage.value,
      change: change.value,
      note: note.value.trim()
    })
    saved.value = r.item
    history.value = (await api.followUps(recordId.value)).items
    store.showToast('复诊对比已保存，7 天计划的复诊任务已同步完成', 'success')
  } catch (e) {
    store.showToast((e as Error).message || '保存失败，请重试', 'error')
  } finally {
    saving.value = false
  }
}

/** 农户显式授权：把这条复诊转归提交为知识库候选，专家审核通过后才入库 */
const consent = async (followUpId: number | string) => {
  if (consentBusy.value !== null) return
  consentBusy.value = Number(followUpId)
  try {
    await api.consentOutcome(followUpId)
    feedbacks.value = (await api.myOutcomeFeedback()).items
    store.showToast('已授权，等待专家审核后才会并入知识库', 'success')
  } catch (e) {
    store.showToast((e as Error).message || '授权失败，请重试', 'error')
  } finally {
    consentBusy.value = null
  }
}

/** 加重 → 携原图与复诊新图一键转人工复核，专家端可直接看两图对比 */
const submitReview = async () => {
  if (!record.value || !saved.value || reviewSending.value) return
  reviewSending.value = true
  try {
    await api.createReviewRequest({
      recordId: Number(recordId.value),
      cropId: record.value.cropId,
      region: (record.value as any).region || store.region || '',
      question: `复诊对比：农户自评病斑加重（${fmtDateTime(saved.value.createdAt)}）。${note.value.trim() ? '备注：' + note.value.trim() : '请对比原图与复诊新图后给出处置建议。'}`,
      image: originalImage.value || saved.value.originalImage || '',
      compareImage: saved.value.image,
      aiDisease: diseaseName.value,
      aiConfidence: confidence.value
    })
    reviewDone.value = true
    store.showToast('已提交人工复核，专家会看到原图与复诊新图对比', 'success')
  } catch (e) {
    store.showToast((e as Error).message || '提交复核失败，请重试', 'error')
  } finally {
    reviewSending.value = false
  }
}

onMounted(load)
</script>

<template>
  <div class="fu">
    <header class="fu__head">
      <button class="fu__back" aria-label="返回" @click="router.back()"><AppIcon name="arrow-left" :size="17" /></button>
      <div>
        <h1>复诊拍照对比</h1>
        <p>拍同一田块 / 同一植株，和本次诊断原图并排看变化</p>
      </div>
    </header>

    <div v-if="loading" class="fu__state">正在读取诊断原图与历史复诊…</div>
    <div v-else-if="error" class="fu__state fu__state--error">
      <AppIcon name="alert" :size="18" />
      <p>{{ error }}</p>
      <button class="fu__retry" @click="load">重试</button>
    </div>

    <template v-else-if="record">
      <section class="fu__card fu__meta">
        <div class="fu__meta-row">
          <strong>{{ (record as any).cropName || record.cropId || '作物' }} · {{ diseaseName }}</strong>
          <span>诊断 #{{ record.id }}</span>
        </div>
        <p>诊断时间 {{ fmtDateTime(record.createdAt) }} · 建议施药后按标签安全间隔复诊</p>
      </section>

      <!-- 双图对比 -->
      <section class="fu__card">
        <h2><AppIcon name="camera" :size="15" /> 原图与复诊新图</h2>
        <div class="fu__compare">
          <figure>
            <img v-if="originalImage" :src="originalImage" alt="本次诊断原图" />
            <div v-else class="fu__ph">本次诊断未存档缩略图<br /><small>可对照原报告文字描述</small></div>
            <figcaption>诊断原图</figcaption>
          </figure>
          <figure>
            <img v-if="newImage" :src="newImage" alt="复诊新照片" />
            <div v-else class="fu__ph">尚未拍摄<br /><small>同一角度、同一距离更可比</small></div>
            <figcaption>复诊新图</figcaption>
          </figure>
        </div>
        <button class="fu__upload" @click="fileRef?.click()">
          <AppIcon name="camera" :size="16" /> {{ newImage ? '重新拍摄 / 换一张' : '拍摄或选择复诊照片' }}
        </button>
        <input ref="fileRef" class="fu__file" type="file" accept="image/jpeg,image/png" capture="environment" @change="onFile" />
        <p v-if="fileName" class="fu__file-name">已选择：{{ fileName }}</p>
        <p class="fu__hint">病斑变化由您自己判断；系统不做图像比对结论，也不会把对比照片计入诊断统计。</p>
      </section>

      <!-- 自评 -->
      <section class="fu__card">
        <h2><AppIcon name="check-circle" :size="15" /> 对比后，病斑有什么变化？</h2>
        <div class="fu__changes">
          <button
            v-for="c in CHANGES"
            :key="c.key"
            class="fu__change"
            :class="{ 'is-on': change === c.key, 'is-worse': c.key === 'worse' }"
            @click="change = c.key"
          >
            <strong>{{ c.label }}</strong>
            <small>{{ c.desc }}</small>
          </button>
        </div>
        <textarea
          v-model="note"
          class="fu__note"
          rows="2"
          maxlength="200"
          placeholder="选填：记录用药、天气或新出现的情况，便于专家复核时参考"
        ></textarea>
        <button class="fu__save" :disabled="!newImage || !change || saving" @click="save">
          {{ saving ? '保存中…' : '保存复诊对比' }}
        </button>
      </section>

      <!-- 保存结果 + 一键复核 -->
      <section v-if="saved" class="fu__card fu__result">
        <span class="fu__result-tag"><AppIcon name="check-circle" :size="13" /> 已归档：{{ saved.changeText }}</span>
        <p>复诊记录已保存，7 天处置计划的「复诊拍照」任务同步标记为已完成。</p>
        <template v-if="saved.change === 'worse'">
          <p class="fu__worse">病斑加重时，建议让农技专家看一眼两张照片，不要自行加药加量。</p>
          <button v-if="!reviewDone" class="fu__review" :disabled="reviewSending" @click="submitReview">
            {{ reviewSending ? '提交中…' : '一键申请专家人工复核（附两图对比）' }}
          </button>
          <p v-else class="fu__review-done">复核工单已提交，可在「我的档案 - 复核记录」查看进度。</p>
        </template>
        <button v-else class="fu__link" @click="router.push(`/care/${recordId}`)">返回 7 天处置计划 →</button>
      </section>

      <!-- 历史复诊 + 转归回流授权 -->
      <section v-if="history.length" class="fu__card">
        <h2><AppIcon name="clock" :size="15" /> 这条诊断的复诊记录</h2>
        <p class="fu__hint">授权后可把真实处置转归提交给专家审核，通过才并入知识库；未审核不改变诊断统计。</p>
        <div v-for="h in history" :key="h.id" class="fu__hist">
          <img :src="h.image" alt="历史复诊照片" />
          <div class="fu__hist-body">
            <strong>{{ h.changeText }}</strong>
            <p>{{ fmtDateTime(h.createdAt) }}<template v-if="h.note"> · {{ h.note }}</template></p>
            <template v-if="feedbackOf(h.id)">
              <span class="fu__consent-state" :class="`is-${feedbackOf(h.id)?.status}`">
                {{ feedbackOf(h.id)?.statusText }}
              </span>
              <small v-if="feedbackOf(h.id)?.reviewNote" class="fu__consent-note">
                审核意见：{{ feedbackOf(h.id)?.reviewNote }}
              </small>
            </template>
            <button
              v-else
              class="fu__consent"
              :disabled="consentBusy === h.id"
              @click="consent(h.id)"
            >
              {{ consentBusy === h.id ? '提交中…' : '授权回流知识库' }}
            </button>
          </div>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.fu {
  min-height: 100dvh;
  padding: 20px 16px calc(120px + env(safe-area-inset-bottom, 0px));
  background: var(--c-bg-page);
  max-width: 1280px;
  margin: 0 auto;
}
.fu__head { display: flex; align-items: center; gap: 12px; margin-bottom: 18px; }
.fu__back { flex: none; width: 40px; height: 40px; border-radius: 12px; border: 1px solid var(--c-line); background: var(--c-bg-card); color: var(--c-text-1); display: grid; place-items: center; cursor: pointer; }
.fu__head h1 { margin: 0; font-size: 20px; color: var(--c-text-1); }
.fu__head p { margin: 3px 0 0; font-size: 12.5px; color: var(--c-text-3); }
.fu__state { padding: 40px 20px; text-align: center; color: var(--c-text-3); font-size: 14px; }
.fu__state--error { color: var(--c-danger); }
.fu__retry { margin-top: 12px; min-height: 40px; padding: 0 18px; border: 1px solid var(--c-line); border-radius: 10px; background: var(--c-bg-card); color: var(--c-text-1); cursor: pointer; }
.fu__card { background: var(--c-bg-card); border: 1px solid var(--c-line); border-radius: 14px; box-shadow: var(--sh-xs); padding: 16px; margin-bottom: 12px; }
.fu__card h2 { display: flex; align-items: center; gap: 6px; margin: 0 0 12px; font-size: 14.5px; color: var(--c-text-1); }
.fu__meta-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.fu__meta-row strong { font-size: 15px; color: var(--c-text-1); }
.fu__meta-row span { font-size: 12px; color: var(--c-text-3); }
.fu__meta p, .fu__hint { margin: 8px 0 0; font-size: 12px; line-height: 1.7; color: var(--c-text-3); }
.fu__compare { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.fu__compare figure { margin: 0; min-width: 0; }
.fu__compare img, .fu__ph { width: 100%; aspect-ratio: 4 / 3; object-fit: cover; border-radius: 10px; border: 1px solid var(--c-line-soft); background: var(--c-bg-muted); }
.fu__ph { display: grid; place-items: center; text-align: center; font-size: 12.5px; line-height: 1.7; color: var(--c-text-3); }
.fu__ph small { font-size: 11.5px; }
.fu__compare figcaption { margin-top: 6px; text-align: center; font-size: 12px; color: var(--c-text-3); }
.fu__upload { display: flex; align-items: center; justify-content: center; gap: 7px; width: 100%; min-height: 44px; margin-top: 12px; border-radius: 12px; border: 1px dashed var(--c-primary-400); background: var(--c-primary-50); color: var(--c-primary-700); font-size: 13px; font-weight: 700; cursor: pointer; }
.fu__file { display: none; }
.fu__file-name { margin: 8px 0 0; font-size: 12px; color: var(--c-text-3); text-align: center; }
.fu__changes { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.fu__change { display: flex; flex-direction: column; gap: 4px; min-height: 62px; padding: 9px 8px; border-radius: 11px; border: 1px solid var(--c-line); background: var(--c-bg-muted); color: var(--c-text-2); cursor: pointer; text-align: left; }
.fu__change strong { font-size: 13px; }
.fu__change small { font-size: 11px; line-height: 1.5; color: var(--c-text-3); }
.fu__change.is-on { border-color: var(--c-primary-500); background: var(--c-primary-50); color: var(--c-primary-700); }
.fu__change.is-worse.is-on { border-color: #d97706; background: #fffbeb; color: #92400e; }
.fu__note { width: 100%; margin-top: 12px; padding: 11px 13px; border-radius: 11px; border: 1px solid var(--c-line); background: var(--c-bg-card); font-size: 13px; line-height: 1.6; color: var(--c-text-1); resize: vertical; font-family: inherit; }
.fu__save, .fu__review { width: 100%; min-height: 44px; margin-top: 12px; border-radius: 12px; border: none; background: var(--c-primary-600); color: #fff; font-size: 13.5px; font-weight: 700; cursor: pointer; }
.fu__save:disabled, .fu__review:disabled { opacity: 0.5; }
.fu__review { background: #b45309; }
.fu__result-tag { display: inline-flex; align-items: center; gap: 5px; padding: 4px 10px; border-radius: 999px; background: var(--c-primary-100); color: var(--c-primary-700); font-size: 12.5px; font-weight: 700; }
.fu__result p { margin: 10px 0 0; font-size: 12.5px; line-height: 1.7; color: var(--c-text-2); }
.fu__result .fu__worse { color: #92400e; }
.fu__review-done { color: var(--c-primary-700) !important; font-weight: 700; }
.fu__link { margin-top: 12px; min-height: 40px; padding: 0 14px; border-radius: 10px; border: 1px solid var(--c-line); background: var(--c-bg-muted); color: var(--c-primary-700); font-size: 13px; cursor: pointer; }
.fu__hist { display: flex; gap: 11px; align-items: center; padding: 9px 0; border-top: 1px solid var(--c-line-soft); }
.fu__hist img { width: 64px; height: 64px; object-fit: cover; border-radius: 9px; border: 1px solid var(--c-line-soft); }
.fu__hist strong { font-size: 13px; color: var(--c-text-1); }
.fu__hist p { margin: 4px 0 0; font-size: 12px; line-height: 1.6; color: var(--c-text-3); }
.fu__hist-body { min-width: 0; flex: 1; }
.fu__consent { min-height: 36px; margin-top: 7px; padding: 0 12px; border: 1px solid var(--c-primary-300); border-radius: 9px; background: var(--c-primary-50); color: var(--c-primary-700); font-size: 12px; font-weight: 700; cursor: pointer; }
.fu__consent:disabled { opacity: 0.55; }
.fu__consent-state { display: inline-block; margin-top: 7px; padding: 3px 9px; border-radius: 7px; font-size: 11.5px; font-weight: 700; background: var(--c-bg-muted); color: var(--c-text-3); }
.fu__consent-state.is-pending { background: #fdf6e3; color: #8a6420; }
.fu__consent-state.is-approved { background: var(--c-primary-100); color: var(--c-primary-700); }
.fu__consent-state.is-rejected { background: #f6eeec; color: #8d4a3f; }
.fu__consent-note { display: block; margin-top: 5px; font-size: 11.5px; line-height: 1.6; color: var(--c-text-3); }
@media (max-width: 480px) {
  .fu__changes { grid-template-columns: 1fr; }
  .fu__change { min-height: 54px; }
}
</style>
