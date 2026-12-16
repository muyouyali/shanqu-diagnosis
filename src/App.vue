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
    <div v-if="store.toast.show" class="toast" :class="`toast--${store.toast.type}`">
      <AppIcon
        :name="store.toast.type === 'success' ? 'check-circle' : store.toast.type === 'error' ? 'alert' : 'info'"
        :size="17"
      />
      <span>{{ store.toast.text }}</span>
    </div>
  </transition>
</template>

<style scoped>
.toast {
  position: fixed;
  top: max(18px, env(safe-area-inset-top, 0px));
  left: 50%;
  transform: translateX(-50%);
  z-index: 9999;
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: min(88vw, 420px);
  padding: 11px 18px;
  border-radius: var(--r-full);
  font-size: 13.5px;
  font-weight: 500;
  line-height: 1.4;
  color: #fff;
  background: rgba(22, 32, 27, 0.92);
  backdrop-filter: blur(12px);
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.22);
}

.toast--success {
  background: linear-gradient(135deg, var(--c-primary-600), var(--c-primary-700));
}
.toast--error {
  background: linear-gradient(135deg, #e05252, #c23b3b);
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
