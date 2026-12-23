<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAppStore } from '@/stores/app'
import AppIcon from '@/components/AppIcon.vue'
import CropEmoji from '@/components/CropEmoji.vue'
import ConfidenceRing from '@/components/ConfidenceRing.vue'
import api from '@/api'
import type { RecordItem, DiagnoseResponse } from '@/types'
import { fmtDateTime } from '@/data/time'

const route = useRoute()
const router = useRouter()
const store = useAppStore()

const record = ref<RecordItem | null>(null)
const result = ref<DiagnoseResponse | null>(null)
const loading = ref(true)
const error = ref('')
const activeTab = ref<'diagnosis' | 'treatment' | 'trace'>('diagnosis')
const expandedIdx = ref(0)
const speaking = ref(false)
/** AI 过程中「检索召回片段」展开状态（按环节索引） */
const openSources = ref<Record<number, boolean>>({})
const toggleSources = (i: number) => { openSources.value[i] = !openSources.value[i] }

const top = computed(() => result.value?.diagnosis?.results?.[0] || null)
const gate = computed(() => result.value?.gate || null)
const treatment = computed(() => result.value?.treatment || null)
const trace = computed(() => result.value?.trace || [])
/** 决策链路：模型 / 规则 / 检索 / 工具分工与本次真实环境反馈 */
const decisions = computed(() => result.value?.decisions || [])
const autoReviewId = computed(() => result.value?.autoReviewRequestId ?? null)
/** 逐条建议的参考依据编号（与下方「本方案依据」编号一一对应） */
const evidenceIdsFor = (section: string, index: number) =>
  (treatment.value?.evidenceLinks || []).find((l) => l.section === section && l.index === index)?.ids || []
const kindLabel: Record<string, string> = {
  model: '模型', rule: '规则', retrieval: '检索', tool: '工具', cache: '缓存'
}

const urgencyMap: Record<string, { text: string; color: string; bg: string }> = {
  immediate: { text: '需立即处置', color: 'var(--c-danger)', bg: 'var(--c-danger-bg)' },
  within3days: { text: '建议 3 天内处理', color: 'var(--c-accent-600)', bg: 'var(--c-accent-100)' },
  observe: { text: '可继续观察', color: 'var(--c-primary-600)', bg: 'var(--c-primary-50)' }
}

/**
 * 第三轮复评 P1-4：恐慌级别与置信度/鉴别不确定联动。
 * 结论可能错误（低把握度、库外病名、明确的鉴别提示、次候选紧追）时，
 * 把「需立即处置」降为「建议尽快复核处置」，避免错误诊断叠加冲动用药。
 */
const urgencyDisplay = computed(() => {
  const t = top.value
  if (!t) return null
  const base = urgencyMap[t.urgency] || urgencyMap.within3days
  const second = result.value?.diagnosis?.results?.[1]
  const closeRunnerUp = Boolean(second && Number(t.confidence) - Number(second.confidence) < 0.15)
  const uncertain = Number(t.confidence) < 0.8 || !t.inKnowledgeBase ||
    /疑似|鉴别|不确定|需.*确认/.test(String(t.differential || '')) || closeRunnerUp
  if (t.urgency === 'immediate' && uncertain) {
    return { text: '建议尽快复核处置', color: 'var(--c-accent-600)', bg: 'var(--c-accent-100)', uncertain: true }
  }
  return { ...base, uncertain: false }
})

const gateTone = computed(() => {
  if (!gate.value) return null
  if (gate.value.decision === 'escalate') return { color: 'var(--c-danger)', bg: 'var(--c-danger-bg)' }
  return { color: 'var(--c-primary-600)', bg: 'var(--c-primary-50)' }
})

/** 语音播报：Web Speech API，优先选中文语音 */
const speak = (text: string) => {
  if (!('speechSynthesis' in window)) {
    store.showToast('当前浏览器不支持语音播报', 'error')
    return
  }
  if (speaking.value) {
    window.speechSynthesis.cancel()
    speaking.value = false
    return
  }
  const u = new SpeechSynthesisUtterance(text)
  u.lang = 'zh-CN'
  u.rate = 1.15
  u.pitch = 1.02
  const voices = window.speechSynthesis.getVoices()
  const zh = voices.find((v) => v.lang.includes('zh'))
  if (zh) u.voice = zh
  u.onend = () => (speaking.value = false)
  u.onerror = () => (speaking.value = false)
  speaking.value = true
  window.speechSynthesis.speak(u)
}

const broadcastText = computed(() => {
  if (!result.value || !top.value) return ''
  const t = treatment.value
  const parts = [
    `诊断结果：${result.value.cropName}，最可能是${top.value.name}，把握程度百分之${Math.round(top.value.confidence * 100)}。`,
    `主要依据：${top.value.symptomMatch.slice(0, 2).join('，')}。`,
    t?.summary ? `处置建议：${t.summary}。` : '',
    t?.chemicalPlan?.length
      ? `可用药剂包括${t.chemicalPlan.map((c) => c.chemical).join('、')}。请注意安全间隔期，采收前按时停药。`
      : '本情况无需使用杀菌剂，请按营养调控方案处理。'
  ]
  return parts.filter(Boolean).join('')
})

onMounted(async () => {
  const id = route.params.id as string
  try {
    // 优先使用内存中的最新结果（刚诊断完）
    const cached = store.restoreLastResult()
    if (cached && String(cached.recordId) === id) {
      result.value = cached
      loading.value = false
      // 同时拉取记录以获取完整字段
      try {
        record.value = await api.record(id)
      } catch {
        /* 不影响展示 */
      }
      return
    }
    const r = await api.record(id)
    record.value = r
    result.value = {
      cropId: r.cropId,
      cropName: r.cropName,
      diagnosis: r.diagnosis,
      gate: r.gate,
      treatment: r.treatment,
      validationViolations: r.validationViolations || [],
      kbSources: r.kbSources || [],
      trace: r.trace || [],
      meta: {
        totalMs: r.meta?.totalMs ?? 0,
        usedFallback: r.meta?.usedFallback ?? false,
        aiConfigured: r.meta?.aiConfigured ?? true
      },
      recordId: r.id,
      decisions: r.decisions || [],
      ablation: r.ablation || 'none',
      weatherWindow: r.weatherWindow || null,
      autoReviewRequestId: r.autoReviewRequestId ?? null
    }
  } catch (err) {
    error.value = (err as Error).message || '无法加载诊断结果'
  } finally {
    loading.value = false
  }
})
/** 申请人工复核：推送给全部专家，处理结果私信到消息中心 */
/** 用户上传的病叶原图：刚诊断完用会话大图，刷新/档案用记录缩略图 */
const imageSrc = computed(() => store.lastImage || record.value?.imageThumb || '')
const imageZoom = ref(false)

const showReview = ref(false)
const reviewQ = ref('')
const reviewSending = ref(false)
const reviewDone = ref(false)
const reviewRecordId = computed(() => String(result.value?.recordId || record.value?.id || ''))

const openReview = () => {
  if (!store.user) {
    store.showToast('请先登录后再申请人工复核', 'error')
    router.push('/')
    return
  }
  reviewQ.value = ''
  reviewDone.value = false
  showReview.value = true
}

const submitReview = async () => {
  if (reviewSending.value || !reviewRecordId.value) return
  reviewSending.value = true
  try {
    await api.createReviewRequest({
      recordId: Number(reviewRecordId.value),
      cropId: result.value?.cropId || null,
      region: store.user?.region || '',
      question: reviewQ.value.trim()
    })
    reviewDone.value = true
    store.showToast('已提交人工复核，专家处理结果将在「我的消息」通知您', 'success')
  } catch (e: any) {
    store.showToast(e?.message || '提交失败', 'error')
  } finally {
    reviewSending.value = false
  }
}
</script>

<template>
  <div class="result">
    <header class="page-head">
      <button class="page-head__back" @click="router.push('/')">
        <AppIcon name="arrow-left" :size="20" />
      </button>
      <h1 class="page-head__title">诊断结果</h1>
      <button class="page-head__reset" @click="speak(broadcastText)" :disabled="!result">
        <AppIcon :name="speaking ? 'volume-off' : 'volume'" :size="17" />
      </button>
    </header>

    <!-- 加载 -->
    <div v-if="loading" class="state">
      <div class="state__spinner"></div>
      <p>加载诊断结果…</p>
    </div>

    <!-- 错误 -->
    <div v-else-if="error" class="state">
      <AppIcon name="alert" :size="34" style="color: var(--c-danger)" />
      <p>{{ error }}</p>
      <button class="btn btn--ghost" @click="router.back()">返回上一页</button>
      <button class="btn btn--ghost" @click="router.push('/archive')">去我的档案</button>
    </div>

    <template v-else-if="result">
      <!-- ===== 结果摘要卡 ===== -->
      <section class="summary">
        <div class="summary__glow"></div>

        <div class="summary__head">
          <div class="summary__crop">
            <CropEmoji class="summary__crop-emoji" :emoji="store.crops.find((c) => c.id === result!.cropId)?.emoji || '🌿'" :name="result.cropName" :size="36" />
            <div>
              <span class="summary__crop-name">{{ result.cropName }}</span>
              <span class="summary__time">{{ fmtDateTime(record?.createdAt) }}</span>
            </div>
          </div>
          <span v-if="urgencyDisplay" class="summary__urgency" :style="{ color: urgencyDisplay.color, background: urgencyDisplay.bg }">
            {{ urgencyDisplay.text }}
          </span>
        </div>
        <p v-if="urgencyDisplay?.uncertain" class="summary__caution">
          <AppIcon name="shield" :size="13" /> 结论存在鉴别不确定（把握度不足、库外病名或次候选接近），建议先人工复核或联系农技员，再决定是否用药。
        </p>

        <div class="summary__main">
          <button v-if="imageSrc" class="summary__photo" type="button" :aria-label="'放大查看我上传的病叶原图'" @click="imageZoom = true">
            <img :src="imageSrc" alt="本次诊断上传的病叶照片" />
            <span class="summary__photo-tag"><AppIcon name="camera" :size="11" /> 我上传的原图 · 点击放大</span>
          </button>
          <div class="summary__info">
            <p class="summary__label">最可能的结果</p>
            <h2 class="summary__disease">{{ top?.name }}</h2>
            <p class="summary__obs">{{ result.diagnosis.observations }}</p>
          </div>
          <div class="summary__conf">
            <ConfidenceRing v-if="top" :model-value="top.confidence" :level="top.confidenceLevel" size="lg" />
            <span class="summary__conf-note">模型把握度（模型自评，非经校准概率）</span>
          </div>
        </div>

        <!-- 安全警示 -->
        <div v-if="gate && gate.flags.length" class="summary__flags">
          <div
            v-for="(f, i) in gate.flags"
            :key="i"
            class="flag"
            :class="`flag--${f.level}`"
          >
            <AppIcon :name="f.level === 'critical' ? 'alert-octagon' : f.level === 'warning' ? 'alert' : 'info'" :size="14" />
            <span>{{ f.message }}</span>
          </div>
        </div>
      </section>

      <!-- 安全闸门自动升级：告知已自动建单，农户无需再手动申请 -->
      <div v-if="gate?.decision === 'escalate'" class="auto-review">
        <AppIcon name="shield" :size="16" />
        <div class="auto-review__body">
          <strong>{{ autoReviewId ? '已自动提交人工复核' : '安全闸门建议人工复核' }}</strong>
          <p v-if="autoReviewId">
            该结论置信度低或命中风险规则，系统已自动创建复核工单 #{{ autoReviewId }} 并推送专家队列；专家回复会在「我的消息」通知您，无需重复申请。
          </p>
          <p v-else>该结论可靠性有限，建议由植保专家确认后再用药。</p>
        </div>
        <button v-if="!autoReviewId" class="auto-review__btn" @click="openReview">申请复核</button>
      </div>

      <!-- ===== 标签切换 ===== -->
      <nav class="tabs">
        <button
          v-for="t in [
            { k: 'diagnosis', label: '诊断依据', icon: 'search' },
            { k: 'treatment', label: '防治方案', icon: 'flask' },
            { k: 'trace', label: 'AI 过程', icon: 'cpu' }
          ]"
          :key="t.k"
          class="tabs__item"
          :class="{ 'is-active': activeTab === t.k }"
          @click="activeTab = t.k as any"
        >
          <AppIcon :name="t.icon" :size="15" />
          {{ t.label }}
        </button>
      </nav>

      <!-- ===== Tab: 诊断依据 ===== -->
      <div v-if="activeTab === 'diagnosis'" class="panel">
        <!-- 证据门槛：低分噪声候选不展示，口径如实可见 -->
        <div class="evidence-note">
          <AppIcon name="info" :size="14" />
          <span>
            候选证据门槛：置信度 ≥ 0.15 且不低于 Top1 的 25%；本次保留 {{ result.diagnosis.results.length }} 个候选，
            剔除 {{ result.diagnosis.weakCandidates || 0 }} 个弱相关候选。
            {{ result.diagnosis.confidenceNote || '置信度为模型自评，非校准概率。' }}
          </span>
        </div>
        <div v-for="(r, i) in result.diagnosis.results" :key="i" class="diag-item" :class="{ 'is-open': expandedIdx === i }">
          <button class="diag-item__head" @click="expandedIdx = expandedIdx === i ? -1 : i">
            <span class="diag-item__rank" :class="{ 'is-top': i === 0 }">{{ i + 1 }}</span>
            <div class="diag-item__title">
              <div class="diag-item__name-row">
                <strong>{{ r.name }}</strong>
                <span v-if="!r.inKnowledgeBase" class="diag-item__badge">知识库外</span>
              </div>
              <div class="diag-item__bar">
                <div class="diag-item__bar-fill" :class="`is-${r.confidenceLevel}`" :style="{ width: `${r.confidence * 100}%` }"></div>
              </div>
            </div>
            <span class="diag-item__pct" :class="`is-${r.confidenceLevel}`">{{ Math.round(r.confidence * 100) }}%</span>
            <AppIcon name="arrow-right" :size="15" class="diag-item__chevron" :class="{ 'is-open': expandedIdx === i }" />
          </button>

          <div v-show="expandedIdx === i" class="diag-item__body">
            <div v-if="r.symptomMatch.length" class="diag-block">
              <p class="diag-block__label"><AppIcon name="check-circle" :size="12" /> 与你描述吻合的症状</p>
              <ul class="diag-block__list">
                <li v-for="(s, j) in r.symptomMatch" :key="j">{{ s }}</li>
              </ul>
            </div>
            <div v-if="r.differential" class="diag-block">
              <p class="diag-block__label"><AppIcon name="info" :size="12" /> 与其他病害的区别</p>
              <p class="diag-block__text">{{ r.differential }}</p>
            </div>
          </div>
        </div>

        <!-- 观察到的其他细节 -->
        <div v-if="result.diagnosis.noticed.length" class="note-card">
          <p class="note-card__title"><AppIcon name="sparkle" :size="14" /> AI 还注意到</p>
          <ul>
            <li v-for="(n, i) in result.diagnosis.noticed" :key="i">{{ n }}</li>
          </ul>
        </div>

        <!-- 需要补充信息 -->
        <div v-if="result.diagnosis.needMoreInfo" class="note-card note-card--amber">
          <p class="note-card__title"><AppIcon name="alert" :size="14" /> 判断依据不足</p>
          <p class="note-card__text">{{ result.diagnosis.needMoreInfo }}</p>
        </div>

        <!-- 知识库来源 -->
        <div v-if="result.kbSources?.length" class="kb-source">
          <p class="kb-source__title"><AppIcon name="database" :size="13" /> 知识库检索来源 · 括号内为检索相关度</p>
          <div class="kb-source__list">
            <span v-for="s in result.kbSources" :key="s.name" class="kb-source__chip">
              {{ s.name }}
              <i>{{ Math.round(s.score * 100) }}%</i>
            </span>
          </div>
        </div>
      </div>

      <!-- ===== Tab: 防治方案 ===== -->
      <div v-if="activeTab === 'treatment'" class="panel">
        <!-- 策略摘要 -->
        <div class="treat-summary">
          <AppIcon name="leaf" :size="18" />
          <p>{{ treatment?.summary }}</p>
        </div>
        <div v-if="treatment?.individualNote" class="personal-note">
          <AppIcon name="sparkle" :size="14" />
          <div>
            <strong>结合当地环境的个体化提醒</strong>
            <p>{{ treatment.individualNote }}</p>
            <small>方案动作、药剂与剂量来自知识库与农药安全数据表；模型仅补充解释与复诊建议。</small>
          </div>
        </div>

        <!-- 立即行动 -->
        <div v-if="treatment?.immediateActions?.length" class="treat-section">
          <h3 class="treat-section__title">
            <span class="treat-section__num">1</span>
            立即要做的事
          </h3>
          <div class="action-list">
            <div v-for="(a, ai) in treatment.immediateActions" :key="a.step" class="action">
              <span class="action__step">{{ a.step }}</span>
              <div class="action__body">
                <strong>{{ a.action }}<span v-if="evidenceIdsFor('immediateActions', ai).length" class="ref-tag">参考依据 {{ evidenceIdsFor('immediateActions', ai).join('、') }}</span></strong>
                <p>{{ a.detail }}</p>
              </div>
            </div>
          </div>
        </div>

        <!-- 非化学措施 -->
        <div v-if="treatment?.nonChemical?.length" class="treat-section">
          <h3 class="treat-section__title">
            <span class="treat-section__num">2</span>
            农业与物理防治
            <span class="treat-section__hint">优先于化学药剂</span>
          </h3>
          <div class="measure-list">
            <div v-for="(m, i) in treatment.nonChemical" :key="i" class="measure">
              <span class="measure__tag">{{ m.type }}</span>
              <div class="measure__body">
                <strong>{{ m.measure }}<span v-if="evidenceIdsFor('nonChemical', i).length" class="ref-tag">参考依据 {{ evidenceIdsFor('nonChemical', i).join('、') }}</span></strong>
                <p>{{ m.detail }}</p>
              </div>
            </div>
          </div>
        </div>

        <!-- 化学防治 -->
        <div v-if="treatment?.chemicalPlan?.length" class="treat-section">
          <h3 class="treat-section__title">
            <span class="treat-section__num">3</span>
            药剂使用方案
          </h3>
          <div class="chem-list">
            <div v-for="(c, i) in treatment.chemicalPlan" :key="i" class="chem">
              <div class="chem__head">
                <strong class="chem__name">{{ c.chemical }}</strong>
                <span v-if="c.evidenceId" class="chem__evidence" :title="'对应下方依据 ' + c.evidenceId">依据 {{ c.evidenceId }}</span>
                <span class="chem__target">针对 {{ c.targetDisease }}</span>
              </div>
              <dl class="chem__grid">
                <div><dt>剂型/用量</dt><dd>{{ c.dosage }}</dd></div>
                <div><dt>施药方式</dt><dd>{{ c.method }}</dd></div>
                <div><dt>频次</dt><dd>{{ c.frequency }}</dd></div>
              </dl>
              <div class="chem__safe">
                <AppIcon name="clock" :size="13" />
                <span>{{ c.safeInterval }}</span>
              </div>
              <div v-if="c.avoidMix" class="chem__avoid">
                <AppIcon name="alert" :size="13" />
                <span>{{ c.avoidMix }}</span>
              </div>
              <p v-if="c.caution" class="chem__caution">{{ c.caution }}</p>
            </div>
          </div>
        </div>

        <!-- 生理性病害说明 -->
        <div v-if="result.diagnosis.isPhysiological" class="note-card note-card--amber">
          <p class="note-card__title"><AppIcon name="info" :size="14" /> 这是生理性病害</p>
          <p class="note-card__text">
            不需要打杀菌剂。请按上面的营养调控方案处理，避免无效用药和农药残留风险。
          </p>
        </div>

        <!-- 安全警示 -->
        <div v-if="treatment?.safetyWarnings?.length" class="safety">
          <h3 class="safety__title"><AppIcon name="shield" :size="15" /> 安全提醒</h3>
          <ul>
            <li v-for="(w, i) in treatment.safetyWarnings" :key="i">
              {{ w }}<span v-if="evidenceIdsFor('safetyWarnings', i).length" class="ref-tag">参考依据 {{ evidenceIdsFor('safetyWarnings', i).join('、') }}</span>
            </li>
          </ul>
        </div>

        <!-- 复诊 -->
        <div v-if="treatment?.followUp" class="follow-up">
          <AppIcon name="clock" :size="15" />
          <div>
            <strong>何时复诊</strong>
            <p>{{ treatment.followUp }}</p>
            <button class="follow-up__link" @click="router.push(`/followup/${route.params.id}`)">
              上传复诊照片对比 · 加重可一键复核 →
            </button>
          </div>
        </div>

        <!-- 建议找专家 -->
        <div v-if="treatment?.needExpert" class="expert">
          <AppIcon name="user" :size="17" />
          <div>
            <strong>建议联系当地农技站</strong>
            <p>本情况较为复杂或风险较高，专业人员的现场判断更可靠</p>
          </div>
        </div>

        <!-- 本方案依据：编号与药剂卡上的「依据 P1」一一对应 -->
        <div v-if="treatment?.evidence?.length" class="treat-evidence">
          <h3 class="treat-evidence__title"><AppIcon name="book" :size="15" /> 本方案依据（可逐条核对）</h3>
          <div class="treat-evidence__list">
            <div v-for="e in treatment.evidence" :key="e.id" class="treat-evidence__item">
              <span class="treat-evidence__id">{{ e.id }}</span>
              <div class="treat-evidence__body">
                <strong>{{ e.title }}<em v-if="e.kind === 'kb' && e.score"> · 相关度 {{ Math.round(e.score * 100) }}%</em></strong>
                <p>{{ e.detail }}</p>
                <p v-if="e.note" class="treat-evidence__note">{{ e.note }}</p>
                <span class="treat-evidence__src">来源：{{ e.source }}</span>
              </div>
            </div>
          </div>
          <p class="treat-evidence__disclaimer"><AppIcon name="info" :size="13" /> {{ treatment?.evidenceNote }}</p>
          <div v-if="treatment?.targetMismatchBlocked?.length" class="treat-guard">
            <AppIcon name="shield" :size="14" />
            <span>安全护栏已拦截 {{ treatment.targetMismatchBlocked.length }} 条越证用药（适应对象不含本次诊断结论），未进入本次处方；请按下方鉴别提示与农药标签核对。</span>
          </div>
          <div v-if="treatment?.notApplicable?.length" class="treat-na">
            <h4>不适用于本次诊断（鉴别提示）</h4>
            <p v-for="n in treatment.notApplicable" :key="n.chemical">
              <b>{{ n.chemical }}</b>：{{ n.reason }}<template v-if="n.note">（{{ n.note }}）</template>
            </p>
          </div>
        </div>
      </div>

      <!-- ===== Tab: AI 过程 ===== -->
      <div v-if="activeTab === 'trace'" class="panel">
        <div class="trace-head">
          <div class="trace-head__item">
            <span class="trace-head__num">约 {{ Math.max(1, Math.round((result.meta?.totalMs || 0) / 1000)) }} 秒</span>
            <span class="trace-head__label">完成耗时</span>
          </div>
          <div class="trace-head__divider"></div>
          <div class="trace-head__item">
            <span class="trace-head__num">{{ trace.length - 1 }}</span>
            <span class="trace-head__label">处理环节</span>
          </div>
          <div class="trace-head__divider"></div>
          <div class="trace-head__item">
            <span class="trace-head__num" :class="{ 'is-warn': result.meta?.usedFallback }">
              {{ result.meta?.usedFallback ? '降级' : '正常' }}
            </span>
            <span class="trace-head__label">运行状态</span>
          </div>
        </div>

        <!-- 决策链路：模型/规则/检索/工具分工 + 本次真实环境反馈，替代只展示 Agent 卡片 -->
        <div v-if="decisions.length" class="decision-flow">
          <div class="decision-flow__head">
            <div>
              <h3>决策链路与环境反馈</h3>
              <p>顺序工作流 + 确定性护栏：哪些是模型、哪些是规则/检索/工具调用，逐项可核对</p>
            </div>
            <span class="decision-flow__badge">目标 P50 ≤ 15 秒</span>
          </div>
          <div class="decision-flow__list">
            <div v-for="d in decisions" :key="d.step" class="decision-step" :class="`is-${d.kind}`">
              <div class="decision-step__top">
                <span class="decision-step__no">{{ d.step }}</span>
                <strong>{{ d.title }}</strong>
                <span class="decision-step__kind">{{ kindLabel[d.kind] || d.kind }}</span>
              </div>
              <div class="decision-step__grid">
                <div><dt>输入</dt><dd>{{ d.input }}</dd></div>
                <div><dt>判定/依据</dt><dd>{{ d.rule }}</dd></div>
                <div><dt>本次决策</dt><dd class="is-outcome">{{ d.outcome }}</dd></div>
                <div><dt>环境反馈</dt><dd>{{ d.feedback }}</dd></div>
              </div>
              <div v-if="d.branches?.length" class="decision-step__branches">
                <span
                  v-for="b in d.branches"
                  :key="b.key"
                  class="branch-chip"
                  :class="{ 'is-hit': b.hit, [`is-${b.key}`]: true }"
                  :title="b.rule"
                >{{ b.hit ? '● ' : '○ ' }}{{ b.label }}</span>
                <span class="branch-hint">分支规则：悬停查看判定条件；拒识由前置图片闸门触发</span>
              </div>
            </div>
          </div>
        </div>

        <div class="timeline">
          <div v-for="(t, i) in trace" :key="i" class="tl-item" :class="`is-${t.status}`">
            <div class="tl-item__dot"></div>
            <div class="tl-item__content">
              <div class="tl-item__head">
                <strong>{{ t.agent }}</strong>
                <span class="tl-item__ms">{{ ((t.durationMs || 0) / 1000).toFixed(1) }} 秒</span>
              </div>
              <p class="tl-item__detail">{{ t.detail }}</p>

              <!-- RAG 环节：检索召回的知识库原文片段（可展开，证明链路真实运行） -->
              <div v-if="t.sources?.length" class="tl-src">
                <button class="tl-src__toggle" @click="toggleSources(i)">
                  <AppIcon name="book" :size="13" />
                  <span>{{ openSources[i] ? '收起检索召回片段' : '查看检索召回片段' }}</span>
                  <AppIcon :name="openSources[i] ? 'chevron-up' : 'chevron-down'" :size="13" />
                </button>
                <div v-if="openSources[i]" class="tl-src__list">
                  <div v-for="(s, si) in t.sources" :key="s.id || si" class="tl-src__item">
                    <div class="tl-src__head">
                      <strong>{{ s.name }}</strong>
                      <span class="tl-src__meta">
                        {{ s.cropName ? s.cropName + ' · ' : '' }}检索相关度 {{ Math.round((s.score || 0) * 100) }}%
                      </span>
                    </div>
                    <p class="tl-src__snip">{{ s.snippet }}</p>
                  </div>
                </div>
              </div>

              <span class="tl-item__status" :class="`is-${t.status}`">
                {{
                  t.status === 'success' ? '成功'
                    : t.status === 'fallback' ? '降级运行'
                      : t.status === 'escalate' ? '转人工'
                        : t.status === 'proceed' ? '已通过安全校验' : '完成'
                }}
              </span>
            </div>
          </div>
        </div>

        <div class="trace-note">
          <AppIcon name="info" :size="13" />
          <span>
            这是带确定性护栏的顺序工作流，不是完全自治的多智能体：视觉识别与用药生成由模型完成，
            安全闸门、证据门槛、农药剂量核验与施药窗口由规则和检索/工具完成，各环节以结构化契约传递结果。
            RAG 环节只保留达到证据门槛的原文片段（可展开溯源）；置信度偏低时安全闸门会自动升级人工复核，百分比不是校准概率。
          </span>
        </div>
      </div>

      <!-- ===== 底部操作 ===== -->
      <!-- 7 天处置闭环入口：把一次性报告变成可执行的连续服务 -->
      <div class="care-entry">
        <button class="btn btn--outline" @click="router.push(`/care/${route.params.id}`)">
          <AppIcon name="clock" :size="17" /> 7 天处置计划 · 施药窗口与复诊提醒
          <AppIcon name="arrow-right" :size="15" />
        </button>
      </div>

      <div class="actions">
        <button class="btn btn--outline" @click="router.push('/diagnose')">
          <AppIcon name="camera" :size="17" /> 再诊断一次
        </button>
        <button class="btn btn--primary" @click="router.push('/qa')">
          <AppIcon name="chat" :size="17" /> 还有疑问？问 AI
        </button>
        <button class="btn btn--outline" @click="openReview">
          <AppIcon name="user" :size="17" /> 申请人工复核
        </button>
      </div>

      <!-- 人工复核弹层 -->
      <Teleport to="body">
        <Transition name="fade">
          <div v-if="showReview" class="review-mask" @click.self="showReview = false">
            <div class="review-dialog">
              <header class="review-dialog__head">
                <strong>{{ reviewDone ? '复核已提交' : '申请人工复核' }}</strong>
                <button class="review-dialog__close" @click="showReview = false"><AppIcon name="x" :size="14" /></button>
              </header>
              <template v-if="!reviewDone">
                <p class="review-dialog__sub">
                  诊断记录 #{{ reviewRecordId }} · {{ result?.cropName || '' }}<br />
                  专家将在人工复核后把结论私信到您的「我的消息」
                </p>
                <textarea
                  v-model="reviewQ"
                  rows="4"
                  maxlength="300"
                  class="review-dialog__input"
                  placeholder="补充说明：如发病面积、用药史、照片拍不清的细节…（选填）"
                />
                <button class="review-dialog__btn" :disabled="reviewSending" @click="submitReview">
                  {{ reviewSending ? '提交中…' : '提交复核请求' }}
                </button>
              </template>
              <div v-else class="review-dialog__done">
                <AppIcon name="check-circle" :size="32" />
                <p>已推送给全部驻点专家，请留意消息中心通知</p>
              </div>
            </div>
          </div>
        </Transition>
      </Teleport>

      <!-- 原图放大查看：不做伪造的病灶热区，改为展示 AI 关注的症状文字依据并说明来源 -->
      <Teleport to="body">
        <Transition name="fade">
          <div v-if="imageZoom" class="zoom-mask" @click.self="imageZoom = false">
            <div class="zoom-dialog">
              <header class="zoom-dialog__head">
                <strong>我上传的病叶原图</strong>
                <button class="zoom-dialog__close" aria-label="关闭原图预览" @click="imageZoom = false">
                  <AppIcon name="x" :size="16" />
                </button>
              </header>
              <img :src="imageSrc" alt="本次诊断上传的病叶照片" class="zoom-dialog__img" />
              <div v-if="top?.symptomMatch?.length" class="zoom-dialog__basis">
                <p class="zoom-dialog__basis-title">
                  <AppIcon name="search" :size="13" /> AI 关注的症状（文字依据）
                </p>
                <ul>
                  <li v-for="(s, i) in top.symptomMatch" :key="i">{{ s }}</li>
                </ul>
                <p class="zoom-dialog__basis-note">
                  以上为模型对照「{{ top.name }}」匹配到的症状描述，用于解释判断依据；平台不提供图像像素级病灶定位，图片具体位置请自行核对。
                </p>
              </div>
            </div>
          </div>
        </Transition>
      </Teleport>

      <p class="disclaimer">
        <AppIcon name="alert" :size="12" />
        AI 诊断仅供参考，不替代专业农技人员指导。用药请遵循农药标签与当地农技部门要求。
      </p>
    </template>
  </div>
</template>

<style scoped>
.result {
  min-height: 100dvh;
  background: transparent;
  padding-bottom: 24px;
}

.page-head {
  height: 54px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 12px;
  background: rgba(255, 255, 255, 0.9);
  backdrop-filter: blur(16px);
  border-bottom: 1px solid var(--c-line-soft);
  position: sticky;
  top: 0;
  z-index: 30;
}

.page-head__back,
.page-head__reset {
  width: 38px;
  height: 38px;
  border-radius: var(--r-sm);
  display: grid;
  place-items: center;
  color: var(--c-text-2);
}

.page-head__back:active,
.page-head__reset:active {
  background: var(--c-line-soft);
}

.page-head__reset:disabled {
  opacity: 0.35;
}

.page-head__title {
  font-size: 16.5px;
  font-weight: 700;
}

/* 状态 */
.state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  padding: 80px 30px;
  color: var(--c-text-3);
  font-size: 13.5px;
  text-align: center;
}

.state__spinner {
  width: 30px;
  height: 30px;
  border: 2.5px solid var(--c-primary-100);
  border-top-color: var(--c-primary-500);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

/* ===== 摘要卡 ===== */
.summary {
  position: relative;
  margin: 14px 16px 0;
  padding: 16px 16px 15px;
  border-radius: var(--r-xl);
  background: linear-gradient(160deg, #ffffff 0%, #f8fcf9 100%);
  border: 1px solid var(--c-primary-100);
  box-shadow: 0 8px 30px rgba(47, 152, 104, 0.09);
  overflow: hidden;
}

.summary__glow {
  position: absolute;
  top: -50px;
  right: -40px;
  width: 150px;
  height: 150px;
  border-radius: 50%;
  background: radial-gradient(circle, rgba(85, 180, 133, 0.16), transparent 68%);
  pointer-events: none;
}

.summary__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: 14px;
  position: relative;
}

.summary__crop {
  display: flex;
  align-items: center;
  gap: 9px;
}

.summary__crop-emoji {
  font-size: 22px;
  line-height: 1;
  flex: none;
}

.summary__crop > div {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.summary__crop-name {
  font-size: 13px;
  font-weight: 700;
  color: var(--c-text-1);
}

.summary__time {
  font-size: 12.5px;
  color: var(--c-text-4);
  font-variant-numeric: tabular-nums;
}

.summary__caution {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin: 0 0 10px;
  padding: 8px 10px;
  border-radius: 9px;
  font-size: 12px;
  line-height: 1.6;
  color: #8a5a16;
  background: #fdf3e0;
  border: 1px solid #f0dcb6;
}
.summary__caution svg { flex: 0 0 auto; margin-top: 2px; }

.summary__urgency {
  padding: 4px 10px;
  border-radius: var(--r-full);
  font-size: 12.5px;
  font-weight: 700;
  white-space: nowrap;
}

.summary__main {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  position: relative;
}

/* 用户上传的原图缩略图：左图右文，移动端图在文上 */
.summary__photo {
  position: relative;
  flex: 0 0 116px;
  width: 116px;
  height: 116px;
  border-radius: var(--r-md);
  overflow: hidden;
  border: 1px solid var(--c-line);
  background: var(--c-bg-muted);
  padding: 0;
  cursor: zoom-in;
  transition: transform var(--dur-fast), box-shadow var(--dur-fast);
}

.summary__photo:hover {
  transform: translateY(-2px);
  box-shadow: var(--sh-md);
}

.summary__photo img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.summary__photo-tag {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  padding: 4px 2px;
  font-size: 10.5px;
  font-weight: 600;
  color: #fff;
  background: linear-gradient(transparent, rgba(20, 30, 24, 0.82));
}

.summary__info {
  flex: 1;
  min-width: 0;
}

.summary__conf {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.summary__conf-note {
  font-size: 12.5px;
  line-height: 1.4;
  color: #475569;
  text-align: center;
  max-width: 130px;
}

.summary__label {
  font-size: 12.5px;
  color: var(--c-text-4);
  margin-bottom: 3px;
  letter-spacing: 0.3px;
}

.summary__disease {
  font-size: 22px;
  font-weight: 800;
  letter-spacing: -0.4px;
  color: var(--c-primary-800);
  margin-bottom: 7px;
  line-height: 1.25;
}

.summary__obs {
  font-size: 12px;
  line-height: 1.7;
  color: var(--c-text-3);
}

.summary__flags {
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin-top: 14px;
  padding-top: 13px;
  border-top: 1px dashed var(--c-line);
}

.flag {
  display: flex;
  gap: 8px;
  padding: 9px 11px;
  border-radius: var(--r-sm);
  font-size: 12.5px;
  line-height: 1.6;
  align-items: flex-start;
}

.flag :deep(.icon) {
  flex-shrink: 0;
  margin-top: 1px;
}

.flag--critical {
  background: var(--c-danger-bg);
  color: #b91c1c;
  font-weight: 600;
}

.flag--warning {
  background: var(--c-warning-bg);
  color: #92400e;
}

.flag--info {
  background: var(--c-info-bg);
  color: #1e40af;
}

/* ===== Tabs ===== */
.tabs {
  display: flex;
  gap: 6px;
  margin: 16px 16px 0;
  padding: 4px;
  border-radius: var(--r-full);
  background: var(--c-bg-muted);
  border: 1px solid var(--c-line-soft);
}

.tabs__item {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 36px;
  border-radius: var(--r-full);
  font-size: 12.5px;
  font-weight: 600;
  color: var(--c-text-3);
  transition: all var(--dur-base) var(--ease-out);
}

.tabs__item.is-active {
  background: var(--c-bg-card);
  color: var(--c-primary-700);
  box-shadow: var(--sh-xs);
}

/* ===== Panel ===== */
.panel {
  padding: 14px 16px 0;
}

/* 诊断项 */
.diag-item {
  border-radius: var(--r-md);
  background: var(--c-bg-card);
  border: 1px solid var(--c-line-soft);
  margin-bottom: 9px;
  overflow: hidden;
  transition: box-shadow var(--dur-base);
}

.diag-item.is-open {
  box-shadow: var(--sh-sm);
  border-color: var(--c-primary-200);
}

.diag-item__head {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 13px 14px;
  text-align: left;
}

.diag-item__rank {
  width: 22px;
  height: 22px;
  border-radius: 7px;
  display: grid;
  place-items: center;
  background: var(--c-bg-muted);
  color: var(--c-text-3);
  font-size: 12.5px;
  font-weight: 700;
  flex-shrink: 0;
}

.diag-item__rank.is-top {
  background: linear-gradient(140deg, var(--c-primary-400), var(--c-primary-600));
  color: #fff;
}

.diag-item__title {
  flex: 1;
  min-width: 0;
}

.diag-item__name-row {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
}

.diag-item__name-row strong {
  font-size: 14px;
  font-weight: 700;
  color: var(--c-text-1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.diag-item__badge {
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--c-warning-bg);
  color: #92400e;
  font-size: 12.5px;
  font-weight: 700;
  flex-shrink: 0;
}

.diag-item__bar {
  height: 4px;
  border-radius: 2px;
  background: var(--c-line-soft);
  overflow: hidden;
}

.diag-item__bar-fill {
  height: 100%;
  border-radius: 2px;
  transition: width 800ms var(--ease-out);
}

.diag-item__bar-fill.is-high {
  background: linear-gradient(90deg, var(--c-primary-400), var(--c-primary-600));
}
.diag-item__bar-fill.is-medium {
  background: linear-gradient(90deg, #fbbf24, #f59e0b);
}
.diag-item__bar-fill.is-low {
  background: linear-gradient(90deg, #f87171, #ef4444);
}

.diag-item__pct {
  font-family: var(--font-num);
  font-size: 14px;
  font-weight: 700;
  flex-shrink: 0;
  min-width: 38px;
  text-align: right;
}

.diag-item__pct.is-high {
  color: var(--c-primary-600);
}
.diag-item__pct.is-medium {
  color: var(--c-accent-500);
}
.diag-item__pct.is-low {
  color: var(--c-danger);
}

.diag-item__chevron {
  color: var(--c-text-4);
  transition: transform var(--dur-base) var(--ease-out);
  flex-shrink: 0;
}

.diag-item__chevron.is-open {
  transform: rotate(90deg);
}

.diag-item__body {
  padding: 0 14px 14px 46px;
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.diag-block__label {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 12.5px;
  font-weight: 700;
  color: var(--c-primary-700);
  margin-bottom: 6px;
}

.diag-block__list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.diag-block__list li {
  position: relative;
  padding-left: 12px;
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--c-text-2);
}

.diag-block__list li::before {
  content: '';
  position: absolute;
  left: 2px;
  top: 8px;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--c-primary-400);
}

.diag-block__text {
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--c-text-2);
}

/* 备注卡 */
.note-card {
  padding: 13px 14px;
  border-radius: var(--r-md);
  background: var(--c-info-bg);
  margin-bottom: 10px;
}

.note-card--amber {
  background: var(--c-warning-bg);
}

.note-card__title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 700;
  color: #1e40af;
  margin-bottom: 7px;
}

.note-card--amber .note-card__title {
  color: #92400e;
}

.note-card ul {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.note-card li {
  position: relative;
  padding-left: 12px;
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--c-text-2);
}

.note-card li::before {
  content: '';
  position: absolute;
  left: 2px;
  top: 8px;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--c-info);
}

.note-card__text {
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--c-text-2);
}

/* 知识库来源 */
.kb-source {
  padding: 12px 14px;
  border-radius: var(--r-md);
  background: var(--c-bg-muted);
  border: 1px dashed var(--c-line);
}

.kb-source__title {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--c-text-3);
  margin-bottom: 8px;
}

.kb-source__list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.kb-source__chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: var(--r-full);
  background: var(--c-bg-card);
  border: 1px solid var(--c-line);
  font-size: 12.5px;
  color: var(--c-text-2);
}

.kb-source__chip i {
  font-style: normal;
  font-size: 12.5px;
  color: var(--c-primary-600);
  font-weight: 700;
}

/* ===== 防治方案 ===== */
.treat-summary {
  display: flex;
  gap: 10px;
  padding: 14px;
  border-radius: var(--r-md);
  background: linear-gradient(135deg, var(--c-primary-50), var(--c-primary-100));
  border: 1px solid var(--c-primary-200);
  margin-bottom: 18px;
  align-items: flex-start;
}

.treat-summary :deep(.icon) {
  color: var(--c-primary-600);
  flex-shrink: 0;
  margin-top: 1px;
}

.treat-summary p {
  font-size: 13px;
  line-height: 1.7;
  font-weight: 600;
  color: var(--c-primary-800);
}

.treat-section {
  margin-bottom: 20px;
}

.treat-section__title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 700;
  margin-bottom: 11px;
  color: var(--c-text-1);
}

.treat-section__num {
  width: 20px;
  height: 20px;
  border-radius: 6px;
  display: grid;
  place-items: center;
  background: var(--c-primary-600);
  color: #fff;
  font-size: 12.5px;
  font-weight: 700;
  flex-shrink: 0;
}

.treat-section__hint {
  font-size: 12.5px;
  font-weight: 400;
  color: var(--c-primary-600);
  background: var(--c-primary-50);
  padding: 2px 7px;
  border-radius: 4px;
}

/* 行动项 */
.action-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.action {
  display: flex;
  gap: 11px;
  padding: 13px 14px;
  border-radius: var(--r-md);
  background: var(--c-bg-card);
  border: 1px solid var(--c-line-soft);
}

.action__step {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: var(--c-danger-bg);
  color: var(--c-danger);
  font-size: 12.5px;
  font-weight: 700;
  flex-shrink: 0;
}

.action__body strong {
  display: block;
  font-size: 13px;
  font-weight: 700;
  margin-bottom: 3px;
}

.action__body p {
  font-size: 12px;
  line-height: 1.65;
  color: var(--c-text-3);
}

/* 措施 */
.measure-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.measure {
  display: flex;
  gap: 10px;
  padding: 12px 13px;
  border-radius: var(--r-md);
  background: var(--c-bg-card);
  border: 1px solid var(--c-line-soft);
}

.measure__tag {
  padding: 2px 8px;
  height: fit-content;
  border-radius: 5px;
  background: var(--c-primary-50);
  color: var(--c-primary-700);
  font-size: 12.5px;
  font-weight: 700;
  white-space: nowrap;
  flex-shrink: 0;
}

.measure__body strong {
  display: block;
  font-size: 12.5px;
  font-weight: 700;
  margin-bottom: 2px;
}

.measure__body p {
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--c-text-3);
}

/* 化学方案 */
.chem-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.chem {
  padding: 14px;
  border-radius: var(--r-md);
  background: var(--c-bg-card);
  border: 1px solid var(--c-line);
  box-shadow: var(--sh-xs);
}

.chem__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 11px;
}

.chem__name {
  font-size: 14.5px;
  font-weight: 700;
  color: var(--c-text-1);
}

.chem__target {
  font-size: 12.5px;
  padding: 2px 8px;
  border-radius: var(--r-full);
  background: var(--c-accent-100);
  color: var(--c-accent-600);
  font-weight: 600;
  white-space: nowrap;
}

.chem__evidence {
  font-size: 11.5px;
  padding: 2px 7px;
  border-radius: var(--r-full);
  border: 1px solid var(--c-accent-300, var(--c-line));
  color: var(--c-accent-600);
  font-weight: 600;
  white-space: nowrap;
  margin-right: auto;
}

/* 防治方案依据（编号溯源） */
.treat-evidence {
  margin-top: 18px;
  padding: 16px;
  border-radius: var(--r-md);
  background: var(--c-bg-card);
  border: 1px solid var(--c-line);
}

.treat-evidence__title {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 14px;
  font-weight: 700;
  color: var(--c-text-1);
  margin: 0 0 12px;
}

.treat-evidence__list {
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.treat-evidence__item {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  padding: 10px 12px;
  border-radius: var(--r-sm, 10px);
  background: var(--c-bg-soft, #f5f8f6);
}

.treat-evidence__id {
  flex: none;
  min-width: 30px;
  padding: 3px 6px;
  border-radius: 6px;
  background: var(--c-accent-100);
  color: var(--c-accent-600);
  font-size: 11.5px;
  font-weight: 700;
  text-align: center;
}

.treat-evidence__body {
  min-width: 0;
}

.treat-evidence__body strong {
  font-size: 13px;
  color: var(--c-text-1);
}

.treat-evidence__body strong em {
  font-style: normal;
  font-weight: 500;
  color: var(--c-text-3);
}

.treat-evidence__body p {
  margin: 4px 0 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--c-text-2);
}

.treat-evidence__body .treat-evidence__note {
  color: var(--c-text-3);
}

.treat-evidence__src {
  display: inline-block;
  margin-top: 5px;
  font-size: 11.5px;
  color: var(--c-text-3);
}

.treat-evidence__disclaimer {
  display: flex;
  gap: 6px;
  align-items: flex-start;
  margin: 12px 0 0;
  padding: 9px 11px;
  border: 1px solid var(--c-accent-300, #f0b877);
  border-radius: 10px;
  background: var(--c-accent-100, #fdf0e4);
  font-size: 12px;
  line-height: 1.6;
  color: #7a5518;
}

.treat-na {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--c-bg-muted, #f9fbfa);
  border: 1px solid var(--c-line);
}
.treat-guard {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  margin-bottom: 10px;
  padding: 9px 11px;
  border-radius: 9px;
  font-size: 12px;
  line-height: 1.6;
  color: #8a5a16;
  background: #fdf3e0;
  border: 1px solid #f0dcb6;
}

.treat-guard svg { flex: 0 0 auto; margin-top: 2px; }

.treat-na h4 { margin: 0 0 6px; font-size: 12.5px; color: var(--c-text-2); }
.treat-na p { margin: 4px 0 0; font-size: 11.5px; line-height: 1.6; color: var(--c-text-3); }
.treat-na b { color: var(--c-text-2); }

.chem__grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px 12px;
  margin-bottom: 10px;
}

.chem__grid > div:last-child {
  grid-column: span 2;
}

.chem__grid dt {
  font-size: 12.5px;
  color: var(--c-text-4);
  margin-bottom: 1px;
}

.chem__grid dd {
  font-size: 12px;
  font-weight: 600;
  color: var(--c-text-1);
  line-height: 1.5;
}

.chem__safe,
.chem__avoid {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 8px 10px;
  border-radius: var(--r-xs);
  font-size: 12.5px;
  line-height: 1.55;
  margin-bottom: 6px;
}

.chem__safe {
  background: var(--c-primary-50);
  color: var(--c-primary-800);
}

.chem__safe :deep(.icon) {
  color: var(--c-primary-600);
  flex-shrink: 0;
  margin-top: 1px;
}

.chem__avoid {
  background: var(--c-warning-bg);
  color: #92400e;
  margin-bottom: 0;
}

.chem__avoid :deep(.icon) {
  flex-shrink: 0;
  margin-top: 1px;
}

.chem__caution {
  margin-top: 7px;
  padding-top: 7px;
  border-top: 1px dashed var(--c-line);
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--c-text-3);
}

/* 安全警示 */
.safety {
  padding: 14px;
  border-radius: var(--r-md);
  background: var(--c-warning-bg);
  border: 1px solid #fde68a;
  margin-bottom: 14px;
}

.safety__title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 700;
  color: #92400e;
  margin-bottom: 9px;
}

.safety ul {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.safety li {
  position: relative;
  padding-left: 13px;
  font-size: 12px;
  line-height: 1.65;
  color: #78350f;
}

.safety li::before {
  content: '';
  position: absolute;
  left: 2px;
  top: 7px;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--c-warning);
}

/* 复诊 */
.follow-up {
  display: flex;
  gap: 10px;
  padding: 13px 14px;
  border-radius: var(--r-md);
  background: var(--c-info-bg);
  margin-bottom: 12px;
  align-items: flex-start;
}

.follow-up :deep(.icon) {
  color: var(--c-info);
  flex-shrink: 0;
  margin-top: 2px;
}

.follow-up strong {
  display: block;
  font-size: 12.5px;
  font-weight: 700;
  color: #1e40af;
  margin-bottom: 3px;
}

.follow-up p {
  font-size: 12px;
  line-height: 1.65;
  color: #1e3a8a;
}

.follow-up__link {
  margin-top: 7px;
  min-height: 36px;
  padding: 0 12px;
  border-radius: 9px;
  border: 1px solid rgba(30, 64, 175, 0.28);
  background: rgba(255, 255, 255, 0.7);
  color: #1e40af;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}

/* 专家 */
.expert {
  display: flex;
  gap: 11px;
  padding: 14px;
  border-radius: var(--r-md);
  background: linear-gradient(135deg, #fef2f2, #fff5f5);
  border: 1px solid #fecaca;
  align-items: flex-start;
}

.expert :deep(.icon) {
  color: var(--c-danger);
  flex-shrink: 0;
  margin-top: 2px;
}

.expert strong {
  display: block;
  font-size: 13px;
  font-weight: 700;
  color: #991b1b;
  margin-bottom: 3px;
}

.expert p {
  font-size: 12.5px;
  line-height: 1.65;
  color: #b91c1c;
}

/* ===== AI 过程 ===== */
.trace-head {
  display: flex;
  align-items: center;
  padding: 15px;
  border-radius: var(--r-md);
  background: var(--c-bg-card);
  border: 1px solid var(--c-line-soft);
  margin-bottom: 16px;
}

.trace-head__item {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
}

.trace-head__num {
  font-family: var(--font-num);
  font-size: 19px;
  font-weight: 700;
  color: var(--c-primary-700);
}

.trace-head__num.is-warn {
  color: var(--c-accent-500);
  font-size: 16px;
}

.trace-head__label {
  font-size: 12.5px;
  color: var(--c-text-4);
}

.trace-head__divider {
  width: 1px;
  height: 26px;
  background: var(--c-line);
}

.timeline {
  position: relative;
  padding-left: 20px;
}

.timeline::before {
  content: '';
  position: absolute;
  left: 5px;
  top: 8px;
  bottom: 8px;
  width: 2px;
  background: linear-gradient(var(--c-primary-200), var(--c-line-soft));
}

.tl-item {
  position: relative;
  margin-bottom: 12px;
}

.tl-item__dot {
  position: absolute;
  left: -20px;
  top: 6px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--c-bg-card);
  border: 2.5px solid var(--c-primary-400);
}

.tl-item.is-fallback .tl-item__dot {
  border-color: var(--c-accent-500);
}
.tl-item.is-escalate .tl-item__dot {
  border-color: var(--c-danger);
}
.tl-item.is-success:last-child .tl-item__dot {
  border-color: var(--c-primary-600);
  background: var(--c-primary-600);
}

.tl-item__content {
  padding: 11px 13px;
  border-radius: var(--r-sm);
  background: var(--c-bg-card);
  border: 1px solid var(--c-line-soft);
}

.tl-item__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 3px;
}

.tl-item__head strong {
  font-size: 12.5px;
  font-weight: 700;
}

.tl-item__ms {
  font-family: var(--font-num);
  font-size: 12.5px;
  color: var(--c-text-4);
}

.tl-item__detail {
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--c-text-3);
  margin-bottom: 6px;
}

/* RAG 召回片段 */
.tl-src {
  margin: 8px 0 2px;
}

.tl-src__toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  border: 1px dashed var(--c-primary-200, #bfe0d2);
  border-radius: 8px;
  background: var(--c-primary-50, #f2faf6);
  color: var(--c-primary-700, #1d6b4a);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.18s, border-color 0.18s;
}

.tl-src__toggle:hover {
  background: var(--c-primary-100, #e3f3ea);
  border-color: var(--c-primary-300, #9ed3ba);
}

.tl-src__list {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.tl-src__item {
  padding: 10px 12px;
  border-radius: 10px;
  background: #f7faf8;
  border-left: 3px solid var(--c-primary-400, #57b98c);
}

.tl-src__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.tl-src__head strong {
  font-size: 13px;
  color: var(--c-text, #22352c);
}

.tl-src__meta {
  font-size: 12.5px;
  color: var(--c-text-3, #7d8f86);
}

.tl-src__snip {
  margin-top: 4px;
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--c-text-2, #4b6055);
}

.tl-item__status {
  display: inline-block;
  padding: 1px 7px;
  border-radius: 4px;
  font-size: 12.5px;
  font-weight: 700;
  background: var(--c-primary-50);
  color: var(--c-primary-700);
}

.tl-item__status.is-fallback {
  background: var(--c-warning-bg);
  color: #92400e;
}

.tl-item__status.is-escalate {
  background: var(--c-danger-bg);
  color: #b91c1c;
}

.trace-note {
  display: flex;
  gap: 8px;
  padding: 11px 13px;
  border-radius: var(--r-sm);
  background: var(--c-bg-muted);
  border: 1px dashed var(--c-line);
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--c-text-3);
  margin-top: 6px;
}

.trace-note :deep(.icon) {
  flex-shrink: 0;
  margin-top: 2px;
}

/* 底部 */
.actions {
  display: flex;
  gap: 10px;
  padding: 20px 16px 0;
}

.actions .btn:nth-child(2),
.actions .btn:nth-child(3) { flex: 1; }

@media (max-width: 480px) {
  /* 三个操作按钮在窄屏改为 50/50/100 排布，避免 nowrap 造成横向溢出 */
  .actions { flex-wrap: wrap; }
  .actions .btn,
  .actions .btn:nth-child(2),
  .actions .btn:nth-child(3) { flex: 1 1 calc(50% - 5px); min-width: 0; white-space: normal; line-height: 1.35; }
  .actions .btn:nth-child(3) { flex-basis: 100%; }
  .care-entry .btn { white-space: normal; line-height: 1.4; padding: 8px 12px; }
}

.care-entry { padding: 16px 16px 0; }
.care-entry .btn {
  width: 100%;
  min-height: 48px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  border-color: var(--c-primary-300);
  color: var(--c-primary-700);
  background: var(--c-primary-50);
}

.disclaimer {
  display: flex;
  align-items: flex-start;
  justify-content: center;
  gap: 5px;
  padding: 14px 24px 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--c-text-4);
  text-align: center;
}

.disclaimer :deep(.icon) {
  flex-shrink: 0;
  margin-top: 2px;
}

/* ===== 原图放大层 ===== */
.zoom-mask {
  position: fixed;
  inset: 0;
  z-index: 3000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: rgba(14, 22, 17, 0.78);
  backdrop-filter: blur(4px);
}

.zoom-dialog {
  width: 100%;
  max-width: 640px;
  max-height: 90dvh;
  overflow-y: auto;
  border-radius: var(--r-lg);
  background: var(--c-bg-card);
  box-shadow: var(--sh-lg);
}

.zoom-dialog__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 16px;
  border-bottom: 1px solid var(--c-line-soft);
}

.zoom-dialog__head strong {
  font-size: 14.5px;
  color: var(--c-text-1);
}

.zoom-dialog__close {
  width: 36px;
  height: 36px;
  display: grid;
  place-items: center;
  border-radius: 10px;
  color: var(--c-text-2);
  background: var(--c-bg-muted);
  border: 1px solid var(--c-line-soft);
}

.zoom-dialog__img {
  display: block;
  width: 100%;
  max-height: 56dvh;
  object-fit: contain;
  background: #0f1712;
}

.zoom-dialog__basis {
  padding: 14px 16px 16px;
}

.zoom-dialog__basis-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13.5px;
  font-weight: 700;
  color: var(--c-primary-700);
  margin-bottom: 8px;
}

.zoom-dialog__basis ul {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  list-style: none;
  margin-bottom: 10px;
}

.zoom-dialog__basis li {
  padding: 5px 10px;
  border-radius: var(--r-full);
  font-size: 12.5px;
  color: var(--c-primary-800);
  background: var(--c-primary-50);
  border: 1px solid var(--c-primary-100);
}

.zoom-dialog__basis-note {
  font-size: 12px;
  line-height: 1.7;
  color: var(--c-text-3);
}

@media (max-width: 420px) {
  .summary__main {
    flex-wrap: wrap;
  }
  .summary__photo {
    flex: 0 0 100%;
    width: 100%;
    height: 150px;
  }
}
</style>

<style scoped>
@media (min-width: 960px) {
  .summary {
    max-width: var(--max-w-mobile);
    margin-left: auto;
    margin-right: auto;
    width: calc(100% - 64px);
    padding: 24px 28px;
  }
  .tabs {
    max-width: var(--max-w-mobile);
    margin: 20px auto 0;
    width: calc(100% - 64px);
  }
  .panel {
    max-width: var(--max-w-mobile);
    margin: 0 auto;
    padding-left: 0;
    padding-right: 0;
    width: calc(100% - 64px);
  }
  .actions {
    max-width: var(--max-w-mobile);
    margin: 0 auto;
    padding: 24px 0 0;
    width: calc(100% - 64px);
  }

  /* 桌面端字号与间距放大 */
  .summary__disease {
    font-size: 25px;
  }
  .summary__label,
  .summary__crop-name {
    font-size: 14.5px;
  }
  .summary__obs {
    font-size: 14px;
    line-height: 1.75;
  }
  .tabs__item {
    font-size: 14.5px;
    height: 42px;
  }
  .diag-item__title strong {
    font-size: 16.5px;
  }
  .diag-item__pct {
    font-size: 14.5px;
  }
  .diag-block__list li,
  .diag-block__text,
  .note-card ul li,
  .note-card__text {
    font-size: 14px;
    line-height: 1.85;
  }
  .diag-block__label,
  .note-card__title {
    font-size: 14px;
  }
  .treat-summary p,
  .treat-section__title {
    font-size: 14.5px;
  }
  .action__body p {
    font-size: 13.5px;
    line-height: 1.8;
  }
  .action__step {
    width: 26px;
    height: 26px;
    font-size: 13px;
  }
  .kb-source__chip {
    font-size: 13px;
  }
  .actions .btn {
    font-size: 14.5px;
    height: 46px;
  }
}
</style>

<style scoped>
/* 人工复核弹层 */
.review-mask {
  position: fixed;
  inset: 0;
  z-index: 150;
  background: rgba(14, 30, 22, 0.5);
  backdrop-filter: blur(3px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}

.review-dialog {
  width: min(480px, 100%);
  background: var(--c-bg-page);
  border-radius: var(--r-xl);
  padding: 18px;
}

.review-dialog__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}

.review-dialog__head strong {
  font-size: 15.5px;
  font-weight: 800;
  color: var(--c-text-1);
}

.review-dialog__close {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: var(--c-bg-muted);
  color: var(--c-text-3);
}

.review-dialog__sub {
  font-size: 12px;
  line-height: 1.8;
  color: var(--c-text-3);
  background: var(--c-bg-muted);
  border-radius: 10px;
  padding: 10px 12px;
  margin-bottom: 10px;
}

.review-dialog__input {
  width: 100%;
  padding: 11px 13px;
  border-radius: 12px;
  border: 1px solid var(--c-line);
  background: var(--c-bg-card);
  font-size: 13px;
  line-height: 1.7;
  color: var(--c-text-1);
  resize: vertical;
  font-family: inherit;
}

.review-dialog__input:focus {
  outline: none;
  border-color: var(--c-primary-500);
}

.review-dialog__btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 40px;
  margin-top: 12px;
  border-radius: var(--r-full);
  font-size: 13px;
  font-weight: 700;
  color: #fff;
  background: var(--c-primary-600);
  border: none;
}

.review-dialog__btn:disabled {
  opacity: 0.5;
}

.review-dialog__done {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 9px;
  padding: 18px 0 6px;
  color: var(--c-primary-600);
  font-size: 13.5px;
  font-weight: 700;
  text-align: center;
}

/* ===== 第七部分：证据门槛 / 逐条依据 / 自动复核 / 决策链路 ===== */
.personal-note {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  padding: 12px 14px;
  margin: -4px 0 16px;
  border: 1px dashed var(--c-primary-200);
  border-radius: 12px;
  background: var(--c-primary-50);
}
.personal-note > svg { flex: none; margin-top: 2px; color: var(--c-primary-600); }
.personal-note strong { font-size: 12.5px; color: var(--c-primary-700); }
.personal-note p { margin: 4px 0; font-size: 12.5px; line-height: 1.6; color: var(--c-text-1); }
.personal-note small { font-size: 11px; line-height: 1.6; color: var(--c-text-3); }
.evidence-note {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  padding: 11px 13px;
  margin-bottom: 14px;
  border: 1px solid var(--c-line);
  border-radius: 10px;
  background: var(--c-primary-50);
  color: var(--c-text-2);
  font-size: 12px;
  line-height: 1.7;
}
.evidence-note svg { flex: none; margin-top: 2px; color: var(--c-primary-600); }
.ref-tag {
  display: inline-block;
  margin-left: 8px;
  padding: 1px 7px;
  border-radius: var(--r-full);
  background: var(--c-accent-100);
  color: var(--c-accent-600);
  font-size: 10.5px;
  font-weight: 600;
  vertical-align: 1px;
  white-space: nowrap;
}
.safety .ref-tag { background: rgba(255, 255, 255, .18); color: inherit; }

.auto-review {
  display: flex;
  gap: 11px;
  align-items: flex-start;
  padding: 13px 15px;
  margin-bottom: 14px;
  border: 1px solid var(--c-accent-300);
  border-left: 3px solid var(--c-accent-600);
  border-radius: 12px;
  background: var(--c-warning-bg);
}
.auto-review > svg { flex: none; margin-top: 2px; color: var(--c-accent-600); }
.auto-review__body { flex: 1; min-width: 0; }
.auto-review__body strong { display: block; font-size: 13.5px; color: var(--c-text-1); }
.auto-review__body p { margin: 4px 0 0; font-size: 12px; line-height: 1.65; color: var(--c-text-2); }
.auto-review__btn {
  flex: none;
  padding: 7px 13px;
  border: 1px solid var(--c-accent-600);
  border-radius: 9px;
  background: #fff;
  color: var(--c-accent-600);
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}

.decision-flow {
  margin: 16px 0 20px;
  padding: 16px;
  border: 1px solid var(--c-line);
  border-radius: 14px;
  background: var(--c-bg-card);
}
.decision-flow__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
.decision-flow__head h3 { margin: 0; font-size: 14px; color: var(--c-text-1); }
.decision-flow__head p { margin: 5px 0 0; font-size: 11.5px; line-height: 1.6; color: var(--c-text-3); }
.decision-flow__badge {
  flex: none;
  padding: 4px 9px;
  border-radius: var(--r-full);
  background: var(--c-primary-50);
  color: var(--c-primary-600);
  font-size: 11px;
  font-weight: 700;
}
.decision-flow__list { display: grid; gap: 10px; }
.decision-step { padding: 12px 13px; border: 1px solid var(--c-line); border-radius: 11px; background: var(--c-bg-muted); }
.decision-step__top { display: flex; align-items: center; gap: 8px; margin-bottom: 9px; }
.decision-step__no {
  display: grid; place-items: center; width: 20px; height: 20px;
  border-radius: 50%; background: var(--c-primary-600); color: #fff;
  font-size: 11px; font-weight: 700;
}
.decision-step__top strong { flex: 1; min-width: 0; font-size: 12.5px; color: var(--c-text-1); }
.decision-step__kind {
  flex: none; padding: 2px 8px; border-radius: var(--r-full);
  background: var(--c-accent-100); color: var(--c-accent-600); font-size: 10.5px; font-weight: 700;
}
.decision-step.is-rule .decision-step__kind { background: var(--c-danger-bg); color: var(--c-danger); }
.decision-step.is-tool .decision-step__kind { background: var(--c-primary-50); color: var(--c-primary-600); }
.decision-step.is-cache .decision-step__kind { background: var(--c-line); color: var(--c-text-2); }
.decision-step__grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px 14px; }
.decision-step__grid > div { min-width: 0; }
.decision-step__grid dt { font-size: 10.5px; color: var(--c-text-3); }
.decision-step__grid dd { margin: 2px 0 0; font-size: 11.5px; line-height: 1.55; color: var(--c-text-2); word-break: break-word; }
.decision-step__grid dd.is-outcome { color: var(--c-primary-700); font-weight: 600; }
.decision-step__branches { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 10px; }
.branch-chip {
  padding: 3px 9px; border-radius: var(--r-full); border: 1px solid var(--c-line);
  background: #fff; color: var(--c-text-3); font-size: 10.5px;
}
.branch-chip.is-hit { border-color: var(--c-primary-600); background: var(--c-primary-50); color: var(--c-primary-600); font-weight: 700; }
.branch-chip.is-hit.is-escalate { border-color: var(--c-danger); background: var(--c-danger-bg); color: var(--c-danger); }
.branch-hint { font-size: 10.5px; color: var(--c-text-3); }

@media (max-width: 520px) {
  .decision-flow { padding: 13px; }
  .decision-flow__head { flex-direction: column; gap: 6px; }
  .decision-step__grid { grid-template-columns: 1fr; }
  .auto-review { flex-wrap: wrap; }
  .auto-review__btn { align-self: flex-end; }
}
</style>
