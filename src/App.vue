<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useAppStore } from '@/stores/app'
import AppIcon from '@/components/AppIcon.vue'
import { autoLocateOnce } from '@/data/autoLocate'

const store = useAppStore()
const route = useRoute()
const a11yOpen = ref(false)

/** 适老化偏好：作用于根元素，tokens.css 中提供全局覆盖规则 */
const applyA11y = () => {
  document.documentElement.classList.toggle('a11y-large-text', store.largeText)
  document.documentElement.classList.toggle('a11y-high-contrast', store.highContrast)
}
watch(() => [store.largeText, store.highContrast], applyA11y, { immediate: true })

/** 三级页面原型：品牌页保留山野大图，任务页/管理台用实色底 */
watch(
  () => route.fullPath,
  (p) => {
    const path = p.split('?')[0]
    const page = path === '/' || path === '/login' ? 'brand' : path.startsWith('/admin') ? 'admin' : 'task'
    document.body.dataset.page = page
  },
  { immediate: true }
)

/** 会话过期：统一清空登录态并提示（顶栏头像随之变回「登录」） */
const onAuthExpired = () => {
  store.user = null
  store.unread = 0
  store.showToast('登录已过期，请重新登录', 'error')
}

onMounted(() => {
  window.addEventListener('ylnz:auth-expired', onAuthExpired)
  // 启动时静默 IP 定位一次：天气/作物/预警自动对准用户所在州市
  autoLocateOnce()
})
onUnmounted(() => window.removeEventListener('ylnz:auth-expired', onAuthExpired))
</script>

<template>
  <router-view />

  <!-- 全局轻提示 -->
  <transition name="toast">
    <div v-if="store.toast.show" class="toast" :class="`toast--${store.toast.type}`" role="status">
      <AppIcon
        :name="store.toast.type === 'success' ? 'check-circle' : store.toast.type === 'error' ? 'alert' : 'info'"
        :size="17"
      />
      <span class="toast__text">{{ store.toast.text }}</span>
      <button class="toast__close" aria-label="关闭提示" @click="store.toast.show = false">
        <AppIcon name="x" :size="14" />
      </button>
    </div>
  </transition>

  <!-- 适老化入口：全站可用，不侵入页面布局；避免遮挡移动端底部导航 -->
  <div class="a11y">
    <button
      class="a11y__trigger"
      :class="{ 'is-on': store.largeText || store.highContrast }"
      :aria-expanded="a11yOpen"
      aria-label="显示与阅读设置"
      @click="a11yOpen = !a11yOpen"
    >Aa</button>
    <div v-if="a11yOpen" class="a11y__panel" role="group" aria-label="显示与阅读设置">
      <strong class="a11y__title">阅读设置</strong>
      <label class="a11y__row">
        <span>大字模式<small>提升最小字号，方便田间断网阅读</small></span>
        <input type="checkbox" :checked="store.largeText" @change="store.setLargeText(($event.target as HTMLInputElement).checked)" />
      </label>
      <label class="a11y__row">
        <span>高对比模式<small>加深文字与边框，强光下更清晰</small></span>
        <input type="checkbox" :checked="store.highContrast" @change="store.setHighContrast(($event.target as HTMLInputElement).checked)" />
      </label>
      <button class="a11y__close" @click="a11yOpen = false">收起</button>
    </div>
  </div>
</template>

<style scoped>
/* 提示固定在顶部导航下方，避免压住「病害图谱 / 农技问答」等导航文字 */
.toast {
  position: fixed;
  top: calc(var(--header-h, 56px) + 14px + env(safe-area-inset-top, 0px));
  left: 50%;
  transform: translateX(-50%);
  z-index: 9999;
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: min(88vw, 460px);
  padding: 10px 10px 10px 16px;
  border-radius: 14px;
  font-size: 13.5px;
  font-weight: 500;
  line-height: 1.45;
  color: #fff;
  background: #16201b;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.24);
}
.toast__text {
  flex: 1;
  min-width: 0;
}
.toast__close {
  display: grid;
  place-items: center;
  flex-shrink: 0;
  width: 36px;
  height: 36px;
  border: none;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.14);
  color: #fff;
  cursor: pointer;
}
.toast__close:hover {
  background: rgba(255, 255, 255, 0.24);
}

.toast--success {
  background: #16754a;
}
.toast--error {
  background: #c23b3b;
}

.toast-enter-active,
.toast-leave-active {
  transition: all 280ms var(--ease-spring);
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translate(-50%, -14px) scale(0.94);
}

/* 首次访问漫游引导期间收起浮钮，避免与引导卡片的「下一步」按钮重叠 */
:global(body.is-touring .a11y) { display: none; }

/* ===== 适老化入口 ===== */
.a11y {
  position: fixed;
  right: 14px;
  bottom: calc(84px + env(safe-area-inset-bottom, 0px));
  z-index: 9000;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
}
.a11y__trigger {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  border: 1px solid var(--c-line);
  background: var(--c-bg-card);
  color: var(--c-primary-700);
  font-size: 15px;
  font-weight: 700;
  letter-spacing: -0.5px;
  cursor: pointer;
  box-shadow: var(--sh-md);
}
.a11y__trigger.is-on {
  background: var(--c-primary-600);
  color: #fff;
  border-color: var(--c-primary-600);
}
.a11y__panel {
  width: 244px;
  padding: 14px;
  border-radius: 14px;
  border: 1px solid var(--c-line);
  background: var(--c-bg-card);
  box-shadow: var(--sh-lg);
}
.a11y__title {
  display: block;
  font-size: 13.5px;
  color: var(--c-text-1);
  margin-bottom: 10px;
}
.a11y__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 0;
  border-top: 1px solid var(--c-line-soft);
  font-size: 13px;
  color: var(--c-text-1);
  cursor: pointer;
}
.a11y__row small {
  display: block;
  margin-top: 2px;
  font-size: 11.5px;
  color: var(--c-text-3);
}
.a11y__row input {
  flex: none;
  width: 18px;
  height: 18px;
  accent-color: var(--c-primary-600);
  cursor: pointer;
}
.a11y__close {
  width: 100%;
  min-height: 36px;
  margin-top: 8px;
  border: 1px solid var(--c-line);
  border-radius: 10px;
  background: var(--c-bg-muted);
  color: var(--c-text-2);
  font-size: 12.5px;
  cursor: pointer;
}
@media (min-width: 900px) {
  .a11y { bottom: 24px; }
}

/* 移动端只保留一个回到顶部悬浮球：Aa 设置已收进个人中心，避免遮挡主按钮与长内容 */
@media (max-width: 720px) {
  body .a11y { display: none; }
}
</style>
