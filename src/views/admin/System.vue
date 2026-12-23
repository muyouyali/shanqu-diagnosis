<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { useAppStore } from '@/stores/app'
import AppIcon from '@/components/AppIcon.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import api from '@/api'
import { fmtTime } from '@/data/time'
import type { HealthResponse, MetricsResponse } from '@/types'

const store = useAppStore()
const health = ref<HealthResponse | null>(null)
const metrics = ref<MetricsResponse | null>(null)
/** 端到端诊断延迟：来自最近真实任务，不是压测或推测值 */
const diagLatency = computed(() => metrics.value?.diagLatency || null)
const p50Pct = computed(() => Math.min(100, ((diagLatency.value?.p50Sec ?? 0) / (diagLatency.value?.targetSec || 15)) * 100))
const p95Pct = computed(() => Math.min(100, ((diagLatency.value?.p95Sec ?? 0) / (diagLatency.value?.targetSec || 15)) * 100))
const loading = ref(true)
let timer: ReturnType<typeof setInterval> | null = null

const load = async () => {
  try {
    const [h, m] = await Promise.all([api.health(), api.metrics()])
    health.value = h
    metrics.value = m
  } catch (err) {
    store.showToast((err as Error).message, 'error')
  } finally {
    loading.value = false
  }
}

const refreshing = ref(false)
const refreshStatus = async () => {
  if (refreshing.value) return
  refreshing.value = true
  try {
    await load()
    store.showToast('状态已刷新', 'success')
  } finally {
    refreshing.value = false
  }
}

const resetOpen = ref(false)
const resetting = ref(false)
const resetDemo = async () => {
  resetting.value = true
  try {
    await api.resetDemo()
    store.showToast('演示数据已重置', 'success')
    resetOpen.value = false
    await load()
  } catch (err) {
    store.showToast((err as Error).message, 'error')
  } finally {
    resetting.value = false
  }
}

const fmtUptime = (s: number) => {
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return h > 0 ? `${h} 小时 ${m} 分` : `${m} 分 ${s % 60} 秒`
}

onMounted(() => {
  load()
  timer = setInterval(load, 10000)
})

onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
})
</script>

<template>
  <div class="system">
    <div v-if="loading" class="loading-state">
      <div class="spinner"></div>
    </div>

    <template v-else>
      <!-- 服务状态 -->
      <div class="status-hero" :class="{ 'is-warn': !health?.ai.configured }">
        <div class="status-hero__icon">
          <AppIcon :name="health?.ai.configured ? 'check-circle' : 'alert'" :size="26" />
        </div>
        <div class="status-hero__body">
          <h2 class="status-hero__title">
            {{ health?.ai.configured ? '系统运行正常' : 'AI 服务未配置' }}
          </h2>
          <p class="status-hero__desc">
            {{
              health?.ai.configured
                ? '所有模块可用，诊断能力处于完整状态'
                : '当前以「知识库降级模式」运行：无图像识别，仅支持症状文字匹配。请配置 .env 中的 AI 参数以启用完整能力。'
            }}
          </p>
        </div>
        <div class="status-hero__meta">
          <span>版本 v{{ health?.version }}</span>
          <span>运行 {{ fmtUptime(health?.uptime || 0) }}</span>
        </div>
      </div>

      <!-- 配置信息 -->
      <div class="grid-2">
        <div class="panel">
          <h3 class="panel__title">
            <AppIcon name="cpu" :size="16" />
            AI 服务配置
          </h3>
          <div class="kv-list">
            <div class="kv">
              <span class="kv__k">接入状态</span>
              <span class="kv__v" :class="health?.ai.configured ? 'is-ok' : 'is-warn'">
                {{ health?.ai.configured ? '已配置' : '未配置' }}
              </span>
            </div>
            <div class="kv">
              <span class="kv__k">{{ health?.ai.protected ? '服务接入' : '服务地址' }}</span>
              <span class="kv__v" :class="{ mono: !health?.ai.protected }">{{ health?.ai.baseUrl || '未接入' }}</span>
            </div>
            <div class="kv">
              <span class="kv__k">{{ health?.ai.protected ? '视觉能力' : '视觉模型' }}</span>
              <span class="kv__v" :class="{ mono: !health?.ai.protected }">{{ health?.ai.visionModel || '未配置' }}</span>
            </div>
            <div class="kv">
              <span class="kv__k">{{ health?.ai.protected ? '文本能力' : '文本模型' }}</span>
              <span class="kv__v" :class="{ mono: !health?.ai.protected }">{{ health?.ai.textModel || '未配置' }}</span>
            </div>
            <div class="kv">
              <span class="kv__k">密钥</span>
              <span class="kv__v mono">{{ health?.ai.keyStatus || (health?.ai.configured ? '已配置' : '未配置') }}</span>
            </div>
            <div class="kv">
              <span class="kv__k">协议</span>
              <span class="kv__v">OpenAI 兼容 · 可热切换服务商</span>
            </div>
          </div>
          <div class="hint-box">
            <AppIcon name="info" :size="13" />
            <span>本系统采用统一适配层，更换服务商只需修改 .env 中的 4 项配置，代码无需改动。</span>
          </div>
        </div>

        <div class="panel">
          <h3 class="panel__title">
            <AppIcon name="database" :size="16" />
            知识库与运行指标
          </h3>
          <div class="stat-grid">
            <div class="stat">
              <span class="stat__num">{{ health?.kb.crops }}</span>
              <span class="stat__label">特色作物</span>
            </div>
            <div class="stat">
              <span class="stat__num">{{ health?.kb.diseases }}</span>
              <span class="stat__label">病害条目</span>
            </div>
            <div class="stat">
              <span class="stat__num">{{ health?.kb.pesticides }}</span>
              <span class="stat__label">农药安全数据</span>
            </div>
            <div class="stat">
              <span class="stat__num">{{ metrics?.calls || 0 }}</span>
              <span class="stat__label">模型调用次数</span>
            </div>
            <div class="stat">
              <span class="stat__num">{{ metrics?.avgLatencyMs || 0 }}</span>
              <span class="stat__label">平均模型调用延迟（毫秒）</span>
            </div>
            <div class="stat">
              <span class="stat__num">{{ metrics?.totalTokens || 0 }}</span>
              <span class="stat__label">累计 Token</span>
            </div>
          </div>
          <div class="biz-line">
            <span>真实农户业务：图像诊断 <b>{{ metrics?.business?.diagnose?.calls || 0 }}</b> 次 · 农技问答 <b>{{ metrics?.business?.qa?.calls || 0 }}</b> 次</span>
            <span>演示/评审调用 <b>{{ metrics?.business?.demo?.calls || 0 }}</b> 次（单列，不计真实业务）</span>
            <span>模型调用失败 <b>{{ metrics?.failures || 0 }}</b> 次</span>
          </div>
          <div class="hint-box">
            <AppIcon name="info" :size="13" />
            <span>指标由服务端真实记账并持久化，进程重启不清零；每 10 秒自动刷新。</span>
          </div>
        </div>
      </div>

      <!-- 最近一次真实业务调用：耗时、模型角色、是否降级 -->
      <div class="panel last-call">
        <div class="panel__head">
          <h3 class="panel__title">
            <AppIcon name="sparkle" :size="16" />
            最近一次真实调用
          </h3>
          <span class="panel__sub">{{ metrics?.lastBusiness ? fmtTime(metrics.lastBusiness.at) : '等待首次调用' }}</span>
        </div>
        <div v-if="metrics?.lastBusiness" class="last-call__grid">
          <div><span>业务链路</span><b>{{ metrics.lastBusiness.kind === 'diagnose' ? '图像诊断' : '农技问答' }}</b></div>
          <div><span>完成耗时</span><b>{{ (metrics.lastBusiness.latencyMs / 1000).toFixed(1) }} 秒</b></div>
          <div><span>模型角色</span><b>{{ metrics.lastBusiness.kind === 'diagnose' ? '视觉识别 + 个体化处置解释' : 'RAG 文本生成' }}</b></div>
          <div>
            <span>运行状态</span>
            <b :class="metrics.lastBusiness.ok ? 'is-ok' : 'is-warn'">
              {{ metrics.lastBusiness.ok ? (metrics.lastBusiness.degraded ? '成功 · 降级运行' : '成功 · 完整链路') : '调用失败' }}
            </b>
          </div>
        </div>
        <div v-else class="empty-hint">完成一次诊断或问答后，这里会显示真实耗时与是否降级。</div>
        <p v-if="metrics?.lastBusiness?.note" class="last-call__note">{{ metrics.lastBusiness.note }}</p>
      </div>

      <!-- AI 性能与延迟：第七部分第 4 条，把延迟当作 AI 体验的一部分 -->
      <div class="panel perf">
        <div class="panel__head">
          <h3 class="panel__title">
            <AppIcon name="clock" :size="16" />
            AI 性能与延迟
          </h3>
          <span class="panel__sub">目标 P50 ≤ {{ diagLatency?.targetSec || 15 }} 秒 · 真实任务记账</span>
        </div>

        <div class="perf__grid">
          <div class="perf__cell">
            <span>P50 端到端</span>
            <b>{{ diagLatency?.p50Sec ?? diagLatency?.singleSec ?? '待采样' }}<i v-if="diagLatency?.p50Sec != null || diagLatency?.singleSec != null">秒</i></b>
          </div>
          <div class="perf__cell">
            <span>P95 端到端</span>
            <b>{{ diagLatency?.p95Sec ?? '待采样' }}<i v-if="diagLatency?.p95Sec != null">秒</i></b>
          </div>
          <div class="perf__cell">
            <span>样本量</span>
            <b>{{ diagLatency?.samples ?? 0 }}<i>次</i></b>
          </div>
          <div class="perf__cell">
            <span>P50 达标</span>
            <b :class="diagLatency?.p50Sec == null ? '' : diagLatency.p50Sec <= (diagLatency.targetSec || 15) ? 'is-ok' : 'is-warn'">
              {{ diagLatency?.p50Sec == null ? '样本不足' : diagLatency.p50Sec <= (diagLatency.targetSec || 15) ? '已达标' : '超目标' }}
            </b>
          </div>
        </div>

        <div v-if="diagLatency?.p50Sec != null" class="perf__bars">
          <div class="perf__row">
            <span>P50 / 目标</span>
            <div class="perf__track"><div class="perf__fill" :class="{ 'is-over': p50Pct >= 100 }" :style="{ width: p50Pct + '%' }"></div></div>
            <b>{{ diagLatency.p50Sec }} / {{ diagLatency.targetSec }}s</b>
          </div>
          <div class="perf__row">
            <span>P95 / 目标</span>
            <div class="perf__track"><div class="perf__fill" :class="{ 'is-over': p95Pct >= 100 }" :style="{ width: p95Pct + '%' }"></div></div>
            <b>{{ diagLatency.p95Sec }} / {{ diagLatency.targetSec }}s</b>
          </div>
        </div>
        <div v-else-if="diagLatency?.singleSec != null" class="empty-hint">
          目前仅 1 次真实诊断，端到端 {{ diagLatency.singleSec }} 秒，仅供参考；完成 2 次以上后显示 P50/P95 与目标对比。
        </div>
        <div v-else class="empty-hint">完成 2 次以上真实诊断后，这里会显示 P50/P95 与目标对比。</div>

        <div class="perf__measures">
          <strong>已实施的延迟优化</strong>
          <p>方案骨架由知识库与农药安全数据表确定性生成、模型只做个体化解释 · 高频病害复用结构化方案缓存 · 常见问题缓存检索结果 · 问答逐字小包合并为短语帧 · 等待期间持续给出真实阶段消息，不放假进度。</p>
        </div>
        <details class="perf__dev">
          <summary>评估与研发口径（展开查看）</summary>
          <div class="hint-box">
            <AppIcon name="info" :size="13" />
            <span>
              {{ diagLatency?.note || '数据来自最近真实诊断任务' }}；消融开关：{{ metrics?.ablation === 'none' ? '未启用（线上默认）' : (metrics?.ablation || '未启用') }}。
              可复现评估请用 scripts/evaluate.mjs 配合标注集实测，不用站内示例充当盲测。
            </span>
          </div>
        </details>
      </div>

      <!-- 调用记录 -->
      <div class="panel">
        <div class="panel__head">
          <h3 class="panel__title">
            <AppIcon name="clock" :size="16" />
            最近模型调用
          </h3>
          <span class="panel__sub">每 10 秒自动刷新</span>
        </div>

        <div v-if="!metrics?.history?.length" class="empty-hint">
          暂无调用记录。完成一次图像诊断后，这里会显示模型调用的耗时与 Token 消耗。
        </div>

        <div v-else class="call-list">
          <div v-for="(h, i) in metrics.history.slice(-8).reverse()" :key="i" class="call-item">
            <span class="call-item__dot"></span>
            <span class="call-item__model mono">{{ h.model }}</span>
            <span class="call-item__time">{{ fmtTime(h.at) }}</span>
            <span class="call-item__latency">{{ h.latencyMs }}ms</span>
            <span class="call-item__token">{{ h.tokens }} tokens</span>
          </div>
        </div>
      </div>

      <!-- 操作 -->
      <div class="panel">
        <h3 class="panel__title">
          <AppIcon name="settings" :size="16" />
          运维操作
        </h3>
        <div class="actions-row">
          <button class="btn btn--outline" :disabled="refreshing" @click="refreshStatus">
            <AppIcon name="refresh" :size="16" /> {{ refreshing ? '刷新中…' : '刷新状态' }}
          </button>
          <button v-if="store.user?.canManage" class="btn btn--outline" @click="resetOpen = true">
            <AppIcon name="database" :size="16" /> 重置演示数据
          </button>
        </div>
        <div class="hint-box hint-box--warn">
          <AppIcon name="alert" :size="13" />
          <span>
            演示库按 source 口径（live / demo / example）与 seedBatch 批次区分真实链路样例与演示数据。演示专家账号为只读，重置/清空等运维操作仅管理员可执行。
          </span>
        </div>
      </div>
    </template>
  </div>
  <ConfirmDialog
    :open="resetOpen"
    title="重置演示数据"
    description="将恢复为初始的多样化模拟诊断记录，当前演示记录会被覆盖。"
    :impact="['恢复演示库模板：诊断记录、工单、咨询、作物提交与闭环样例', '内置真实链路样例按启动时间轴对齐到最近 14 天，知识库与账号数据不受影响', '操作将写入管理审计日志']"
    confirm-text="确认重置"
    :busy="resetting"
    @confirm="resetDemo"
    @cancel="resetOpen = false"
  />
</template>

<style scoped>
.system {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.loading-state {
  display: grid;
  place-items: center;
  padding: 100px 0;
}

.spinner {
  width: 28px;
  height: 28px;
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

/* 状态条 */
.status-hero {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 20px 24px;
  border-radius: var(--r-lg);
  background: linear-gradient(135deg, #ecfdf5, #f7fdfa);
  border: 1px solid #a7f3d0;
}

.status-hero.is-warn {
  background: linear-gradient(135deg, #fffbeb, #fffdf7);
  border-color: #fde68a;
}

.status-hero__icon {
  width: 46px;
  height: 46px;
  border-radius: 14px;
  display: grid;
  place-items: center;
  background: var(--c-primary-600);
  color: #fff;
  flex-shrink: 0;
}

.status-hero.is-warn .status-hero__icon {
  background: var(--c-warning);
}

.status-hero__body {
  flex: 1;
  min-width: 0;
}

.status-hero__title {
  font-size: 17px;
  font-weight: 700;
  margin-bottom: 3px;
  color: var(--c-text-1);
}

.status-hero__desc {
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--c-text-2);
}

.status-hero__meta {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 3px;
  font-size: 12.5px;
  color: var(--c-text-4);
  flex-shrink: 0;
}

/* 面板 */
.grid-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
}

.panel {
  padding: 18px;
  border-radius: var(--r-lg);
  background: var(--c-bg-card);
  border: 1px solid var(--c-line-soft);
  box-shadow: var(--sh-xs);
}

.panel__head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: 14px;
}

.panel__title {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 14px;
  font-weight: 700;
  margin-bottom: 14px;
}

.panel__head .panel__title {
  margin-bottom: 0;
}

.panel__title :deep(.icon) {
  color: var(--c-primary-600);
}

.panel__sub {
  font-size: 12.5px;
  color: var(--c-text-4);
}

/* KV */
.kv-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.kv {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 0;
  border-bottom: 1px solid var(--c-line-soft);
}

.kv:last-child {
  border-bottom: none;
}

.kv__k {
  font-size: 12px;
  color: var(--c-text-4);
  flex-shrink: 0;
}

.kv__v {
  font-size: 12px;
  color: var(--c-text-1);
  font-weight: 500;
  text-align: right;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.kv__v.mono {
  font-family: ui-monospace, 'SF Mono', Menlo, monospace;
  font-size: 12.5px;
}

.kv__v.is-ok {
  color: var(--c-primary-600);
  font-weight: 700;
}

.kv__v.is-warn {
  color: var(--c-accent-600);
  font-weight: 700;
}

/* 统计格 */
.stat-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 10px;
}

.stat {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 13px 8px;
  border-radius: var(--r-md);
  background: var(--c-bg-muted);
}

.stat__num {
  font-family: var(--font-num);
  font-size: 20px;
  font-weight: 700;
  color: var(--c-primary-700);
  line-height: 1.2;
}

.stat__label {
  font-size: 12.5px;
  color: var(--c-text-4);
  text-align: center;
}

/* 业务链路增量与最近一次调用 */
.biz-line {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 6px;
  margin-top: 12px;
  font-size: 12.5px;
  color: var(--c-text-3);
}
.biz-line b {
  font-family: var(--font-num);
  color: var(--c-primary-700);
}
.last-call__grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 10px;
}
.last-call__grid > div {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 11px 12px;
  border-radius: var(--r-md);
  background: var(--c-bg-muted);
}
.last-call__grid span {
  font-size: 12px;
  color: var(--c-text-4);
}
.last-call__grid b {
  font-size: 13.5px;
  color: var(--c-text-1);
  font-weight: 700;
}
.last-call__grid b.is-ok {
  color: var(--c-primary-600);
}
.last-call__grid b.is-warn {
  color: var(--c-accent-600);
}
.last-call__note {
  margin-top: 10px;
  font-size: 12.5px;
  color: var(--c-text-4);
}

/* 提示 */
.hint-box {
  display: flex;
  gap: 8px;
  margin-top: 14px;
  padding: 10px 12px;
  border-radius: var(--r-sm);
  background: var(--c-bg-muted);
  border: 1px dashed var(--c-line);
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--c-text-3);
  align-items: flex-start;
}

.hint-box--warn {
  background: var(--c-warning-bg);
  border-color: #fde68a;
  color: #92400e;
}

.hint-box :deep(.icon) {
  flex-shrink: 0;
  margin-top: 2px;
}

/* 调用列表 */
.call-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.call-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 13px;
  border-radius: var(--r-sm);
  background: var(--c-bg-muted);
  font-size: 12.5px;
}

.call-item__dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--c-success);
  flex-shrink: 0;
}

.call-item__model {
  flex: 1;
  color: var(--c-text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mono {
  font-family: ui-monospace, 'SF Mono', Menlo, monospace;
  font-size: 12.5px;
}

.call-item__time {
  color: var(--c-text-4);
  font-variant-numeric: tabular-nums;
}

.call-item__latency {
  color: var(--c-primary-600);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  width: 60px;
  text-align: right;
}

.call-item__token {
  color: var(--c-text-4);
  font-variant-numeric: tabular-nums;
  width: 80px;
  text-align: right;
}

.empty-hint {
  padding: 30px 16px;
  text-align: center;
  font-size: 12px;
  color: var(--c-text-4);
  line-height: 1.7;
}

.actions-row {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}

@media (max-width: 1000px) {
  .grid-2 {
    grid-template-columns: 1fr;
  }
  .stat-grid {
    grid-template-columns: repeat(2, 1fr);
  }
  .last-call__grid {
    grid-template-columns: repeat(2, 1fr);
  }
}
@media (max-width: 560px) {
  .biz-line {
    flex-direction: column;
  }
}

/* ===== AI 性能与延迟 ===== */
.perf__grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 10px;
  margin-bottom: 14px;
}
.perf__cell {
  padding: 12px;
  border: 1px solid var(--c-line);
  border-radius: 12px;
  background: var(--c-bg-muted);
}
.perf__cell > span { display: block; font-size: 11.5px; color: var(--c-text-3); }
.perf__cell > b { display: block; margin-top: 5px; font-size: 22px; color: var(--c-text-1); }
.perf__cell > b i { margin-left: 3px; font-size: 11.5px; font-style: normal; font-weight: 500; color: var(--c-text-3); }
.perf__cell > b.is-ok { color: var(--c-primary-600); font-size: 16px; }
.perf__cell > b.is-warn { color: var(--c-accent-600); font-size: 16px; }
.perf__bars { display: grid; gap: 9px; margin-bottom: 14px; }
.perf__row { display: flex; align-items: center; gap: 10px; font-size: 11.5px; color: var(--c-text-3); }
.perf__row > span { width: 82px; flex: none; }
.perf__row > b { width: 68px; flex: none; text-align: right; color: var(--c-text-2); font-size: 11.5px; }
.perf__track { flex: 1; height: 7px; border-radius: 99px; background: var(--c-line-soft); overflow: hidden; }
.perf__fill { height: 100%; border-radius: 99px; background: var(--c-primary-500); transition: width .3s; }
.perf__fill.is-over { background: var(--c-accent-500); }
.perf__measures {
  padding: 11px 13px;
  margin-bottom: 12px;
  border: 1px solid var(--c-line);
  border-radius: 10px;
  background: var(--c-primary-50);
}
.perf__measures strong { font-size: 12px; color: var(--c-primary-700); }
.perf__measures p { margin: 5px 0 0; font-size: 11.5px; line-height: 1.65; color: var(--c-text-2); }
@media (max-width: 760px) {
  .perf__grid { grid-template-columns: repeat(2, 1fr); }
}

.perf__dev { margin-top: 10px; }
.perf__dev summary {
  cursor: pointer; font-size: 12px; color: var(--c-text-3);
  padding: 6px 0; list-style: none;
}
.perf__dev summary::-webkit-details-marker { display: none; }
.perf__dev summary::before { content: '▸ '; }
.perf__dev[open] summary::before { content: '▾ '; }
.perf__dev .hint-box { margin-top: 4px; }
</style>
