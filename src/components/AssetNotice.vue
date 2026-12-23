<script setup lang="ts">
/**
 * 图片素材来源与授权说明（评审报告 P1-3 第 4 项「授权明确」）
 * 如实标注来源类型与许可状态，不把"已清除叠加字"表述为"已取得授权"。
 */
import { ref, onMounted, onBeforeUnmount } from 'vue'
import AppIcon from '@/components/AppIcon.vue'

const open = ref(false)
const onKey = (e: KeyboardEvent) => {
  if (e.key === 'Escape') open.value = false
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))

const groups = [
  { name: '作物实拍', count: 55, spec: '320×320 方形', use: '作物图标、图谱卡片、诊断/问答/档案筛选' },
  { name: '病害症状', count: 73, spec: '720×540（4:3）', use: '知识库缩略图、病害详情主图、诊断示例' },
  { name: '风景横幅', count: 16, spec: '1536 宽为主', use: '页面背景、首页横幅' },
  { name: '图集横幅', count: 10, spec: '1400/1600 宽', use: '作物图集、百科横幅' }
]
</script>

<template>
  <button class="asset-note__btn" type="button" @click="open = true">
    <AppIcon name="info" :size="13" /> 图片素材与授权说明
  </button>

  <Teleport to="body">
    <div v-if="open" class="asset-mask" @click.self="open = false">
      <div class="asset-dialog" role="dialog" aria-modal="true" aria-label="图片素材与授权说明">
        <header class="asset-dialog__head">
          <h2>图片素材与授权说明</h2>
          <button type="button" aria-label="关闭" @click="open = false">
            <AppIcon name="x" :size="16" />
          </button>
        </header>

        <div class="asset-dialog__body">
          <p class="asset-dialog__lead">
            站内共使用 <strong>154 张</strong>图片素材，分为四类，均已统一规格与色调；逐张台账见项目
            <code>docs/ASSET_MANIFEST.csv</code>，来源与许可状态说明见 <code>docs/ASSET_CREDITS.md</code>。
          </p>

          <div class="asset-groups">
            <div v-for="g in groups" :key="g.name" class="asset-group">
              <div class="asset-group__top">
                <strong>{{ g.name }}</strong><span>{{ g.count }} 张 · {{ g.spec }}</span>
              </div>
              <p>{{ g.use }}</p>
            </div>
          </div>

          <div class="asset-status">
            <AppIcon name="info" :size="15" />
            <div>
              <strong>许可状态：待补授权证明</strong>
              <p>
                作物图来自开放百科主图、病害图来自公开植保资料网页与病害图集、横幅来自公开图库与项目既有素材。
                项目未留存逐张作者、原始链接与许可版本，因此不宣称"均已授权"或"全部为公有领域 / CC 授权"。
              </p>
            </div>
          </div>

          <p class="asset-dialog__note">
            本轮已清除病害图上可见的第三方叠加字与站名水印，并统一裁边、色彩与清晰度；
            <strong>清除水印只解决显示质量，不等于取得授权</strong>。正式对外展示前需补齐授权证明，或替换为授权明确、自拍并留档的素材。
            图谱扩充后新增病害暂无症状实拍图，改用按病害类型与识别要点自动绘制的独立症状示意图，列表与详情页均标注「症状示意 / 非实拍」，不冒充实拍照片、不复用同一张作物照。
          </p>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.asset-note__btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 32px;
  margin-top: 10px;
  padding: 0 12px;
  border: 1px solid var(--c-line);
  border-radius: 999px;
  background: var(--c-bg-card);
  color: var(--c-text-3);
  font-size: 12px;
  cursor: pointer;
  transition: all var(--dur-fast);
}
.asset-note__btn:hover { color: var(--c-primary-600); border-color: var(--c-primary-100); }
.asset-note__btn:focus-visible { outline: 2px solid var(--c-primary-500); outline-offset: 2px; }

.asset-mask {
  position: fixed;
  inset: 0;
  z-index: 9500; /* 高于适老化浮动入口(9000)，弹层文字不被压住；低于 toast(9999) */
  display: grid;
  place-items: center;
  padding: 20px;
  background: rgba(18, 38, 28, 0.46);
  backdrop-filter: blur(3px);
}
.asset-dialog {
  width: min(560px, 100%);
  max-height: min(80dvh, 720px);
  display: flex;
  flex-direction: column;
  border-radius: 18px;
  background: var(--c-bg-card);
  box-shadow: 0 24px 70px rgba(16, 44, 30, 0.28);
  overflow: hidden;
}
.asset-dialog__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid var(--c-line);
}
.asset-dialog__head h2 { font-size: 16px; font-weight: 800; color: var(--c-text-1); }
.asset-dialog__head button {
  width: 32px; height: 32px;
  display: grid; place-items: center;
  border: 0; border-radius: 9px;
  background: var(--c-bg-muted); color: var(--c-text-3); cursor: pointer;
}
.asset-dialog__body { padding: 18px 20px 22px; overflow-y: auto; }
.asset-dialog__lead { font-size: 13px; line-height: 1.8; color: var(--c-text-2); margin-bottom: 14px; }
.asset-dialog__lead code,
.asset-dialog__note code {
  padding: 1px 5px; border-radius: 5px;
  background: var(--c-bg-muted); font-size: 11.5px; color: var(--c-primary-700);
}
.asset-groups { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.asset-group {
  padding: 10px 12px; border-radius: 12px;
  background: var(--c-bg-muted); border: 1px solid var(--c-line);
}
.asset-group__top { display: flex; align-items: baseline; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
.asset-group__top strong { font-size: 13px; color: var(--c-text-1); }
.asset-group__top span { font-size: 11px; color: var(--c-text-3); }
.asset-group p { margin-top: 3px; font-size: 11.5px; line-height: 1.6; color: var(--c-text-3); }
.asset-status {
  display: flex; gap: 9px; margin-top: 14px; padding: 12px 14px;
  border-radius: 12px;
  background: var(--c-primary-50);
  border: 1px solid var(--c-primary-100);
  color: var(--c-primary-700);
}
.asset-status > svg { flex: none; margin-top: 2px; }
.asset-status strong { display: block; font-size: 13px; margin-bottom: 3px; }
.asset-status p { font-size: 12px; line-height: 1.75; }
.asset-dialog__note { margin-top: 14px; font-size: 12px; line-height: 1.85; color: var(--c-text-3); }
.asset-dialog__note strong { color: var(--c-text-1); }

@media (max-width: 480px) {
  .asset-groups { grid-template-columns: 1fr; }
  .asset-mask { padding: 12px; }
  .asset-dialog__body { padding: 16px; }
}
</style>
