<script setup lang="ts">
/**
 * 病斑圈选标注（专家结构化纠错）
 * 在农户上报原图上拖拽框出病斑，坐标按图片宽高归一化到 0~1，
 * 因此不同尺寸的屏幕/缩略图都能还原同一个框；只读模式用于农户端与案例库回显。
 */
import { ref, computed } from 'vue'

export interface LesionBox {
  id: string
  /** 归一化坐标：0~1 */
  x: number
  y: number
  w: number
  h: number
}

const props = withDefaults(defineProps<{
  src?: string
  modelValue?: LesionBox[]
  readonly?: boolean
  max?: number
}>(), { src: '', modelValue: () => [], readonly: false, max: 8 })

const emit = defineEmits<{ 'update:modelValue': [value: LesionBox[]] }>()

const stage = ref<HTMLElement | null>(null)
const draft = ref<LesionBox | null>(null)
const activeId = ref('')
let start = { x: 0, y: 0 }

const boxes = computed(() => props.modelValue || [])
const atLimit = computed(() => boxes.value.length >= props.max)

const posOf = (e: PointerEvent) => {
  const rect = stage.value!.getBoundingClientRect()
  return {
    x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
    y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height))
  }
}

const onDown = (e: PointerEvent) => {
  if (props.readonly || atLimit.value || !stage.value) return
  // 点在已有框上时交给框自己的点击事件处理
  if ((e.target as HTMLElement).closest('.la__rect')) return
  stage.value.setPointerCapture?.(e.pointerId)
  start = posOf(e)
  draft.value = { id: '', x: start.x, y: start.y, w: 0, h: 0 }
}
const onMove = (e: PointerEvent) => {
  if (!draft.value || !stage.value) return
  const p = posOf(e)
  draft.value = {
    id: '',
    x: Math.min(start.x, p.x),
    y: Math.min(start.y, p.y),
    w: Math.abs(p.x - start.x),
    h: Math.abs(p.y - start.y)
  }
}
const onUp = () => {
  const d = draft.value
  draft.value = null
  if (!d || d.w < 0.02 || d.h < 0.02) return
  const id = `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`
  emit('update:modelValue', [...boxes.value, { id, x: +d.x.toFixed(4), y: +d.y.toFixed(4), w: +d.w.toFixed(4), h: +d.h.toFixed(4) }])
}

const remove = (id: string) => {
  emit('update:modelValue', boxes.value.filter((b) => b.id !== id))
  if (activeId.value === id) activeId.value = ''
}
const clearAll = () => {
  emit('update:modelValue', [])
  activeId.value = ''
}

const styleOf = (b: LesionBox) => ({
  left: `${b.x * 100}%`,
  top: `${b.y * 100}%`,
  width: `${b.w * 100}%`,
  height: `${b.h * 100}%`
})
</script>

<template>
  <div class="la" :class="{ 'is-readonly': readonly }">
    <div
      v-if="src"
      ref="stage"
      class="la__stage"
      :class="{ 'can-draw': !readonly && !atLimit }"
      @pointerdown="onDown"
      @pointermove="onMove"
      @pointerup="onUp"
      @pointercancel="onUp"
    >
      <img :src="src" alt="农户上报照片（专家标注病斑）" class="la__img" draggable="false" />
      <div
        v-for="(b, i) in boxes"
        :key="b.id"
        class="la__rect"
        :class="{ 'is-active': activeId === b.id }"
        :style="styleOf(b)"
        @click.stop="activeId = b.id"
      >
        <span class="la__no">{{ i + 1 }}</span>
        <button v-if="!readonly" class="la__del" aria-label="删除这个病斑框" @click.stop="remove(b.id)">×</button>
      </div>
      <div v-if="draft" class="la__rect is-draft" :style="styleOf(draft)"></div>
    </div>
    <div v-else class="la__empty">该工单没有可标注的原图</div>

    <div class="la__bar">
      <span v-if="readonly" class="la__tip">
        专家已在原图标注 {{ boxes.length }} 处病斑（编号对应复核意见）
      </span>
      <span v-else class="la__tip">
        {{ atLimit ? `最多标注 ${max} 处` : '在照片上拖拽圈出病斑，可多次标注' }}
        <template v-if="boxes.length"> · 已标注 {{ boxes.length }} 处</template>
      </span>
      <button v-if="!readonly && boxes.length" class="la__clear" @click="clearAll">清空标注</button>
    </div>
  </div>
</template>

<style scoped>
.la { width: 100%; }
.la__stage {
  position: relative;
  display: inline-block;
  width: 100%;
  line-height: 0;
  border-radius: 10px;
  overflow: hidden;
  border: 1px solid var(--c-line-soft);
  background: var(--c-bg-muted);
  touch-action: none;
}
.la__stage.can-draw { cursor: crosshair; }
.la__img { display: block; width: 100%; height: auto; user-select: none; }
.la__rect {
  position: absolute;
  border: 2px solid #f59e0b;
  background: rgba(245, 158, 11, 0.13);
  border-radius: 4px;
  box-sizing: border-box;
  line-height: 1;
}
.la__rect.is-active { border-color: #d97706; background: rgba(217, 119, 6, 0.18); }
.la__rect.is-draft { border-style: dashed; pointer-events: none; }
.la__no {
  position: absolute;
  top: -2px;
  left: -2px;
  min-width: 17px;
  height: 17px;
  border-radius: 4px 0 4px 0;
  background: #d97706;
  color: #fff;
  font-size: 11px;
  font-weight: 700;
  display: grid;
  place-items: center;
}
.la__del {
  position: absolute;
  top: -10px;
  right: -10px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  border: none;
  background: rgba(20, 34, 27, 0.82);
  color: #fff;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}
.la__bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 7px; }
.la__tip { font-size: 12px; line-height: 1.5; color: var(--c-text-3); }
.la__clear {
  flex: none;
  min-height: 30px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--c-line);
  background: var(--c-bg-card);
  color: var(--c-text-2);
  font-size: 12px;
  cursor: pointer;
}
.la__empty {
  padding: 26px 10px;
  text-align: center;
  border: 1px dashed var(--c-line);
  border-radius: 10px;
  font-size: 12.5px;
  color: var(--c-text-3);
}
</style>
