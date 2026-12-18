<script setup lang="ts">
import AppIcon from './AppIcon.vue'

withDefaults(
  defineProps<{
    open: boolean
    title: string
    description?: string
    impact?: string[]
    confirmText?: string
    busy?: boolean
  }>(),
  { description: '', impact: () => [], confirmText: '确认执行', busy: false }
)

const emit = defineEmits<{ confirm: []; cancel: [] }>()
</script>

<template>
  <Teleport to="body">
    <Transition name="confirm">
      <div v-if="open" class="cfd__mask" @click.self="emit('cancel')">
        <div class="cfd" role="alertdialog" aria-modal="true" :aria-label="title">
          <div class="cfd__icon"><AppIcon name="alert" :size="20" /></div>
          <h3 class="cfd__title">{{ title }}</h3>
          <p v-if="description" class="cfd__desc">{{ description }}</p>
          <div v-if="impact.length" class="cfd__impact">
            <p class="cfd__impact-title">影响范围</p>
            <ul>
              <li v-for="line in impact" :key="line">{{ line }}</li>
            </ul>
          </div>
          <div class="cfd__actions">
            <button type="button" class="cfd__btn" @click="emit('cancel')">取消</button>
            <button
              type="button"
              class="cfd__btn cfd__btn--danger"
              :disabled="busy"
              @click="emit('confirm')"
            >
              {{ busy ? '处理中…' : confirmText }}
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.cfd__mask {
  position: fixed;
  inset: 0;
  z-index: 600;
  background: rgba(10, 20, 15, 0.45);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}

.cfd {
  width: 100%;
  max-width: 420px;
  padding: 22px 22px 18px;
  border-radius: var(--r-xl);
  background: var(--c-bg-card);
  box-shadow: var(--sh-lg);
}

.cfd__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  border-radius: var(--r-md);
  background: #fff1e8;
  color: #c2602a;
  margin-bottom: 12px;
}

.cfd__title {
  font-size: 16px;
  font-weight: 700;
  color: var(--c-text-1);
}

.cfd__desc {
  margin-top: 8px;
  font-size: 13.5px;
  line-height: 1.7;
  color: var(--c-text-3);
}

.cfd__impact {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: var(--r-md);
  background: #fff8ee;
  border: 1px solid #f4e3c8;
}
.cfd__impact-title {
  font-size: 12.5px;
  font-weight: 700;
  color: #9a6b2a;
}
.cfd__impact ul {
  margin: 6px 0 0;
  padding-left: 18px;
}
.cfd__impact li {
  font-size: 12.5px;
  line-height: 1.7;
  color: #8a744c;
}

.cfd__actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  margin-top: 18px;
}
.cfd__btn {
  min-height: 44px;
  border-radius: var(--r-md);
  border: 1.5px solid var(--c-line);
  background: var(--c-bg-card);
  color: var(--c-text-2);
  font-size: 14px;
  font-weight: 600;
}
.cfd__btn--danger {
  border-color: #c2602a;
  background: #c2602a;
  color: #fff;
}
.cfd__btn--danger:disabled {
  opacity: 0.7;
}

.confirm-enter-active,
.confirm-leave-active {
  transition: opacity var(--dur-base);
}
.confirm-enter-active .cfd,
.confirm-leave-active .cfd {
  transition: transform var(--dur-base) var(--ease-out);
}
.confirm-enter-from,
.confirm-leave-to {
  opacity: 0;
}
.confirm-enter-from .cfd,
.confirm-leave-to .cfd {
  transform: translateY(12px) scale(0.98);
}
</style>
