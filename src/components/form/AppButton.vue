<script setup lang="ts">
/**
 * 通用按钮组件
 * - loading 状态：按钮置灰 + 旋转加载动画，防止重复提交
 * - variant：primary 绿色主按钮 / soft 浅色次要按钮 / ghost 幽灵按钮
 * - 所有按钮自带 hover / active 按压反馈
 */
withDefaults(
  defineProps<{
    loading?: boolean
    disabled?: boolean
    variant?: 'primary' | 'soft' | 'ghost'
    block?: boolean
    type?: 'button' | 'submit'
    title?: string
  }>(),
  { variant: 'primary', type: 'button' },
)

defineEmits<{ (e: 'click'): void }>()
</script>

<template>
  <button
    class="abtn"
    :class="[`abtn--${variant}`, { 'is-loading': loading, 'abtn--block': block }]"
    :type="type"
    :disabled="disabled || loading"
    :title="title"
    @click="$emit('click')"
  >
    <!-- 旋转加载动画 -->
    <span v-if="loading" class="abtn__spinner" aria-hidden="true" />
    <span class="abtn__txt" :class="{ 'is-hidden': loading }"><slot /></span>
  </button>
</template>

<style scoped>
.abtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 46px;
  padding: 0 20px;
  border-radius: 999px;
  font-size: 15px;
  font-weight: 800;
  letter-spacing: 1.5px;
  border: 1px solid transparent;
  cursor: pointer;
  position: relative;
  transition: transform 0.15s, box-shadow 0.15s, background 0.15s, opacity 0.15s;
}

.abtn--block {
  width: 100%;
}

/* 主按钮：品牌绿 */
.abtn--primary {
  color: #fff;
  background: #1f6b4a;
  border-color: #1f6b4a;
  box-shadow: 0 8px 20px -8px rgba(31, 107, 74, 0.65);
}

.abtn--primary:hover:not(:disabled) {
  transform: translateY(-1px);
  box-shadow: 0 12px 26px -8px rgba(31, 107, 74, 0.72);
  background: #185c3f;
}

/* 次要按钮：浅色玻璃 */
.abtn--soft {
  color: #1f6b4a;
  background: #f3f9f4;
  border-color: #c5ddc9;
}

.abtn--soft:hover:not(:disabled) {
  background: #e7f4ea;
  transform: translateY(-1px);
}

/* 幽灵按钮 */
.abtn--ghost {
  color: #1f6b4a;
  background: transparent;
  border-color: #b9d3bf;
}

.abtn--ghost:hover:not(:disabled) {
  background: #eef6ef;
}

/* 按压反馈（所有变体） */
.abtn:active:not(:disabled) {
  transform: scale(0.97);
}

.abtn:disabled {
  opacity: 1;
  cursor: not-allowed;
}
.abtn--primary:disabled {
  background: #e9eee9;
  border-color: #dfe8e0;
  color: #44584c;
  box-shadow: none;
}

/* loading 时文字隐藏、spinner 居中 */
.abtn.is-loading {
  opacity: 0.75;
}

.abtn__txt.is-hidden {
  opacity: 0;
}

.abtn__spinner {
  position: absolute;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  border: 2.5px solid rgba(255, 255, 255, 0.35);
  border-top-color: #fff;
  animation: abtnSpin 0.7s linear infinite;
}

@keyframes abtnSpin {
  to {
    transform: rotate(360deg);
  }
}

/* 浅色次要按钮上的 loading 环改主绿，保证可见 */
.abtn--soft .abtn__spinner,
.abtn--ghost .abtn__spinner {
  border-color: rgba(31, 107, 74, 0.22);
  border-top-color: #1f6b4a;
}
</style>
