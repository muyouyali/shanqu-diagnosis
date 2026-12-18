/**
 * 时间展示统一入口：后端一律存 ISO(UTC)，前端固定按北京时间 Asia/Shanghai 格式化。
 * 避免出现「结果页 14:42 / 个人中心 06:42」这类 UTC 与本地时间混用。
 */
const TZ = 'Asia/Shanghai'

const parse = (iso?: string | number | Date): Date | null => {
  if (iso == null || iso === '') return null
  const d = iso instanceof Date ? iso : new Date(iso)
  return Number.isNaN(d.getTime()) ? null : d
}

/** 12月18日 14:42 */
export const fmtDateTime = (iso?: string | number | Date): string => {
  const d = parse(iso)
  if (!d) return '—'
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: TZ, month: 'numeric', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false
  }).format(d)
}

/** 2026-12-18（按北京日期，用于按天去重/统计） */
export const fmtDateOnly = (iso?: string | number | Date): string => {
  const d = parse(iso)
  if (!d) return ''
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(d)
}

/** 14:42 */
export const fmtTime = (iso?: string | number | Date): string => {
  const d = parse(iso)
  if (!d) return ''
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false
  }).format(d)
}
