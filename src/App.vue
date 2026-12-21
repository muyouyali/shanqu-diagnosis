<script setup lang="ts">
import { onMounted, onUnmounted, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useAppStore } from '@/stores/app'
import AppIcon from '@/components/AppIcon.vue'
import { autoLocateOnce } from '@/data/autoLocate'

const store = useAppStore()
const route = useRoute()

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
</style>
