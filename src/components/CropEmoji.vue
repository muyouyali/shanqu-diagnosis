<script setup lang="ts">
/**
 * 作物图标：优先渲染真实作物照片（public/crops/img/），
 * 其次是 base64 自定义图片（dataURL），无匹配时用统一线性图标兜底。
 * 报告 P1-3 第 2 项：不再回退系统 emoji 字形，避免不同系统渲染差异。
 */
import { computed } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import { cropImageOf } from '../data/cropImages'

const props = defineProps<{ emoji?: string; name?: string; size?: number }>()

const img = computed(() => {
  if (props.emoji && props.emoji.startsWith('data:')) return props.emoji
  return cropImageOf(props.emoji, props.name)
})
const px = computed(() => `${props.size || 22}px`)
</script>

<template>
  <img v-if="img" class="crop-emoji crop-emoji--img" :src="img" alt="" loading="lazy" />
  <span v-else class="crop-emoji crop-emoji--icon" :aria-label="name || '作物'">
    <AppIcon name="leaf" :size="Math.round((size || 22) * 0.72)" />
  </span>
</template>

<style scoped>
.crop-emoji {
  line-height: 1;
}

.crop-emoji--img {
  width: v-bind(px);
  height: v-bind(px);
  object-fit: cover;
  border-radius: 8px;
  display: block;
  box-shadow: 0 1px 3px rgba(31, 61, 46, 0.16);
  background: #f2f6f3;
}

/* 无对应实拍图时统一线性图标，不再显示系统 emoji 文本 */
.crop-emoji--icon {
  width: v-bind(px);
  height: v-bind(px);
  display: grid;
  place-items: center;
  border-radius: 8px;
  color: var(--c-primary-600);
  background: var(--c-primary-50);
  box-shadow: inset 0 0 0 1px var(--c-primary-100);
}
</style>
