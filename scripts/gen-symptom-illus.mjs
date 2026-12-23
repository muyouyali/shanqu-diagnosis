/**
 * 症状示意图生成器（npm run illus:gen）
 *
 * 背景：病害图谱从 74 条扩充到 301 条后，只有最初 73 条收录了症状实拍图。
 * 其余条目此前统一回退到同一张作物实拍照片，整列卡片看起来重复、不真实。
 *
 * 本脚本为每条「无实拍图」的病害生成一张**各不相同的症状示意图**：
 * - 素材完全由 SVG 图元绘制，不拼贴、不复制、不把作物照片冒充症状照片；
 * - 按病害类型（真菌/细菌/病毒/生理性/卵菌/线虫/虫害/螨类）绘制对应的
 *   病斑形态，按症状关键词选择受害器官（叶片/果实/根），按 id 哈希决定
 *   病斑数量、位置、角度、色调与标注线，保证同 id 稳定、不同 id 明显不同；
 * - 图中不写病害中文名（避免字体依赖），只保留图版编号与标注引线；
 * - 前端一律标注「症状示意 · 非实拍」，详情页与素材说明同步声明，不作为实拍对照图。
 *
 * 产物：public/diseases/illus/{id}.svg + src/data/diseaseIllustrationIds.ts（存在性清单）
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DISEASES } from '../server/kb/diseases.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'public/diseases/illus')
const MANIFEST = path.join(ROOT, 'src/data/diseaseIllustrationIds.ts')

/* ---------- 实拍图 id 集合（与 diseaseImages.ts 保持同源） ---------- */
const src = fs.readFileSync(path.join(ROOT, 'src/data/diseaseImages.ts'), 'utf8')
const setBody = src.slice(src.indexOf('new Set(['), src.indexOf('])', src.indexOf('new Set([')))
const PHOTO_IDS = new Set([...setBody.matchAll(/'([a-z0-9-]+)'/g)].map((m) => m[1]))

/* ---------- 确定性随机 ---------- */
const hash = (s) => {
  let h = 2166136261 >>> 0
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  return h
}
const rngOf = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const pick = (r, a, b) => a + (b - a) * r()
const n2 = (v) => Number(v.toFixed(1))
const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c])

/* ---------- 类型 → 配色 / 病斑风格 ---------- */
const THEMES = {
  fungal: { bg1: '#f5f8ee', bg2: '#e2edd6', leaf: '#a7c785', leaf2: '#77a35f', vein: '#486f38', lesion: '#7d4626', accent: '#c8954c', halo: '#f0d67c' },
  oomycete: { bg1: '#f0f7f0', bg2: '#dcebe0', leaf: '#a2c794', leaf2: '#6fa178', vein: '#3d6b48', lesion: '#4e6f3c', accent: '#7fae5d', halo: '#e4f0c6' },
  bacterial: { bg1: '#f2f8f4', bg2: '#dceee5', leaf: '#a3cba1', leaf2: '#6fa884', vein: '#3e7657', lesion: '#4b7551', accent: '#d0ae3c', halo: '#f2df80' },
  virus: { bg1: '#f9f8ec', bg2: '#ebedce', leaf: '#bccb76', leaf2: '#8baa55', vein: '#5a7d34', lesion: '#e0c832', accent: '#9dad3e', halo: '#f6ec9e' },
  physiological: { bg1: '#fbf5e9', bg2: '#f0e3cb', leaf: '#c6c483', leaf2: '#9ba65e', vein: '#6f753b', lesion: '#a45f27', accent: '#d8a851', halo: '#f3d99c' },
  nematode: { bg1: '#f9f3e6', bg2: '#ecdec3', leaf: '#cbbd82', leaf2: '#a3955c', vein: '#79663a', lesion: '#8a5830', accent: '#c39a5a', halo: '#ecd6a5' },
  insect: { bg1: '#f3f8ec', bg2: '#e3edcf', leaf: '#aac882', leaf2: '#79a85c', vein: '#476e33', lesion: '#587c39', accent: '#7f9b4d', halo: '#e5edba' },
  mite: { bg1: '#faf7e8', bg2: '#eee7c7', leaf: '#c1c77c', leaf2: '#94a95a', vein: '#6b7a3f', lesion: '#c19b37', accent: '#c99c4e', halo: '#f4e7a6' }
}
const themeOf = (type) => {
  if (type.includes('卵菌')) return 'oomycete'
  if (type.includes('真菌')) return 'fungal'
  if (type.includes('病毒')) return 'virus'
  if (type.includes('细菌')) return 'bacterial'
  if (type.includes('生理性')) return 'physiological'
  if (type.includes('线虫')) return 'nematode'
  if (type.includes('螨')) return 'mite'
  if (type.includes('虫')) return 'insect'
  return 'fungal'
}
const organOf = (kw) => {
  if (/果|穗|荚|籽|粒|铃|花|蕾|苞|芽|块|球茎/.test(kw)) return 'fruit'
  if (/根|茎基|基部|菌材|地下|块根/.test(kw)) return 'root'
  return 'leaf'
}

/* ---------- 器官轮廓 ---------- */
const LEAF = 'M 32 188 C 26 118, 80 40, 198 42 C 208 122, 160 200, 32 188 Z'
const FRUIT = 'M 120 36 C 172 36, 200 78, 198 128 C 196 178, 162 204, 120 204 C 78 204, 44 178, 42 128 C 40 78, 68 36, 120 36 Z'
const ROOT_SHAPE = 'M 106 40 C 96 88, 102 140, 114 198 L 134 198 C 144 140, 142 88, 132 40 Z'

function organSvg(organ, t, r) {
  const veins = []
  if (organ === 'leaf') {
    veins.push(`<path d="M 32 188 Q 116 126 198 42" fill="none" stroke="${t.vein}" stroke-width="2.4" opacity=".65"/>`)
    for (let i = 1; i <= 5; i++) {
      const p = i / 6
      const x = n2(32 + (198 - 32) * p + pick(r, -6, 6))
      const y = n2(188 - (188 - 42) * p + pick(r, -7, 7))
      veins.push(`<path d="M ${x} ${y} q ${n2(pick(r, -18, -6))} ${n2(pick(r, -20, -8))} ${n2(pick(r, -34, -18))} ${n2(pick(r, -26, -12))}" fill="none" stroke="${t.vein}" stroke-width="1.2" opacity=".42"/>`)
      veins.push(`<path d="M ${x} ${y} q ${n2(pick(r, 6, 18))} ${n2(pick(r, 6, 18))} ${n2(pick(r, 16, 30))} ${n2(pick(r, 10, 24))}" fill="none" stroke="${t.vein}" stroke-width="1.2" opacity=".42"/>`)
    }
  } else if (organ === 'fruit') {
    veins.push(`<path d="M 120 40 Q 132 26 148 24" fill="none" stroke="${t.vein}" stroke-width="4" stroke-linecap="round"/>`)
    veins.push(`<path d="M 142 26 q 16 -10 26 -4 q -8 14 -26 10 Z" fill="${t.leaf}" opacity=".85"/>`)
    veins.push(`<path d="M 120 44 Q 122 120 120 200" fill="none" stroke="${t.vein}" stroke-width="1.2" opacity=".3"/>`)
  } else {
    for (let i = 0; i < 6; i++) {
      const y = n2(66 + i * 24)
      const dir = i % 2 ? 1 : -1
      veins.push(`<path d="M ${dir > 0 ? 132 : 106} ${y} q ${n2(dir * pick(r, 20, 34))} ${n2(pick(r, 4, 16))} ${n2(dir * pick(r, 42, 62))} ${n2(pick(r, 14, 30))}" fill="none" stroke="${t.vein}" stroke-width="2" opacity=".6"/>`)
    }
  }
  return `<g clip-path="url(#organClip)">
    <path d="${organ === 'leaf' ? LEAF : organ === 'fruit' ? FRUIT : ROOT_SHAPE}" fill="url(#organFill)"/>
    ${veins.join('\n    ')}
    {LESIONS}
  </g>
  <path d="${organ === 'leaf' ? LEAF : organ === 'fruit' ? FRUIT : ROOT_SHAPE}" fill="none" stroke="${t.vein}" stroke-width="2" opacity=".8"/>`
}

/* ---------- 病斑（按类型分风格，按 rng 决定数量与位置） ---------- */
function spots(organ, r) {
  const box = organ === 'leaf'
    ? { x: 58, y: 62, w: 120, h: 112 }
    : organ === 'fruit' ? { x: 62, y: 58, w: 116, h: 128 }
      : { x: 100, y: 62, w: 40, h: 126 }
  const out = []
  for (let i = 0; i < 60; i++) {
    out.push({ x: n2(pick(r, box.x, box.x + box.w)), y: n2(pick(r, box.y, box.y + box.h)), a: n2(pick(r, -40, 40)), s: n2(pick(r, 0.7, 1.35)) })
  }
  return out
}
const dot = (x, y, r, fill, o = 1) => `<circle cx="${n2(x)}" cy="${n2(y)}" r="${n2(r)}" fill="${fill}" opacity="${o}"/>`

function lesions(style, organ, t, r, spotsList) {
  const s = spotsList
  const parts = []
  const ring = (x, y, rad, col, w, o = 1) =>
    `<ellipse cx="${n2(x)}" cy="${n2(y)}" rx="${n2(rad)}" ry="${n2(rad * 0.86)}" fill="none" stroke="${col}" stroke-width="${w}" opacity="${o}"/>`

  if (style === 'fungal' || style === 'oomycete') {
    const n = style === 'fungal' ? 5 : 3
    for (let i = 0; i < n; i++) {
      const p = s[i]
      const rad = n2((style === 'fungal' ? pick(r, 10, 19) : pick(r, 22, 34)) * p.s)
      parts.push(`<g transform="translate(${p.x} ${p.y}) rotate(${p.a})">
        <ellipse rx="${n2(rad * 1.3)}" ry="${n2(rad * 1.12)}" fill="${t.halo}" opacity=".45"/>
        <ellipse rx="${rad}" ry="${n2(rad * 0.86)}" fill="${t.lesion}" opacity=".88"/>
        <ellipse rx="${n2(rad * 0.62)}" ry="${n2(rad * 0.53)}" fill="${t.bg1}" opacity=".72"/>
        ${ring(0, 0, rad * 0.78, t.lesion, 1.4, 0.7)}
        ${ring(0, 0, rad * 0.5, t.lesion, 1, 0.5)}
        ${Array.from({ length: 5 }, () => dot(pick(r, -rad * 0.6, rad * 0.6), pick(r, -rad * 0.5, rad * 0.5), pick(r, 0.8, 1.7), '#3b2b1c', 0.85)).join('')}
      </g>`)
      if (style === 'oomycete') {
        parts.push(`<g opacity=".8">${Array.from({ length: 8 }, () => dot(p.x + pick(r, -rad, rad), p.y + pick(r, -rad, rad), pick(r, 0.8, 1.8), '#f4f8e8', 0.9)).join('')}</g>`)
      }
    }
  } else if (style === 'bacterial') {
    for (let i = 0; i < 14; i++) {
      const p = s[i]
      const rad = n2(pick(r, 3, 7) * p.s)
      parts.push(`${ring(p.x, p.y, rad * 1.7, t.halo, 2, 0.85)}
        <ellipse cx="${p.x}" cy="${p.y}" rx="${rad}" ry="${n2(rad * 0.78)}" fill="${t.lesion}" opacity=".72"/>
        ${dot(p.x - rad * 0.3, p.y - rad * 0.2, rad * 0.35, '#f2f7e6', 0.55)}`)
    }
  } else if (style === 'virus') {
    for (let i = 0; i < 11; i++) {
      const p = s[i]
      const w = n2(pick(r, 14, 30)), h = n2(pick(r, 9, 22))
      const pts = `${n2(p.x - w / 2)},${n2(p.y - h / 2)} ${n2(p.x + w / 3)},${n2(p.y - h / 2 - 3)} ${n2(p.x + w / 2)},${n2(p.y + h / 3)} ${n2(p.x - w / 4)},${n2(p.y + h / 2)}`
      parts.push(`<polygon points="${pts}" fill="${i % 3 === 0 ? t.halo : t.lesion}" opacity="${n2(pick(r, 0.5, 0.85))}"/>`)
    }
    parts.push(`<path d="M ${n2(pick(r, 60, 90))} ${n2(pick(r, 70, 100))} q 30 -12 60 6" fill="none" stroke="${t.vein}" stroke-width="1.6" opacity=".5"/>`)
  } else if (style === 'physiological') {
    for (let i = 0; i < 6; i++) {
      const p = s[i]
      parts.push(`<path d="M ${n2(p.x - 18)} ${p.y} q 18 ${n2(pick(r, -12, 12))} ${n2(pick(r, 30, 48))} ${n2(pick(r, -8, 8))}" fill="none" stroke="${i % 2 ? t.halo : t.lesion}" stroke-width="${n2(pick(r, 5, 10))}" stroke-linecap="round" opacity=".6"/>`)
    }
    for (let i = 0; i < 4; i++) {
      const p = s[10 + i]
      parts.push(`<ellipse cx="${p.x}" cy="${p.y}" rx="${n2(pick(r, 8, 15))}" ry="${n2(pick(r, 6, 11))}" fill="${t.lesion}" opacity=".45"/>`)
    }
  } else if (style === 'nematode') {
    for (let i = 0; i < 7; i++) {
      const p = s[i]
      const rad = n2(pick(r, 7, 13))
      parts.push(`${ring(p.x, p.y, rad * 1.3, t.lesion, 2.2, 0.75)}
        <circle cx="${p.x}" cy="${p.y}" r="${rad}" fill="${t.lesion}" opacity=".72"/>
        ${dot(p.x - rad * 0.3, p.y - rad * 0.3, rad * 0.4, '#f5ead0', 0.8)}`)
    }
  } else if (style === 'mite') {
    for (let i = 0; i < 34; i++) {
      const p = s[i % s.length]
      parts.push(dot(p.x + pick(r, -10, 10), p.y + pick(r, -10, 10), pick(r, 1.1, 2.6), i % 4 ? '#f4ebc4' : t.halo, 0.95))
    }
    for (let i = 0; i < 4; i++) {
      parts.push(`<path d="M ${n2(pick(r, 50, 90))} ${n2(pick(r, 70, 120))} Q 120 ${n2(pick(r, 50, 160))} ${n2(pick(r, 150, 190))} ${n2(pick(r, 70, 160))}" fill="none" stroke="#f6f2df" stroke-width="1" opacity=".8"/>`)
    }
  } else if (style === 'insect') {
    // 取食缺刻（用背景色挖出）
    for (let i = 0; i < 4; i++) {
      const p = s[i]
      parts.push(`<circle cx="${p.x}" cy="${p.y}" r="${n2(pick(r, 9, 17))}" fill="${t.bg1}" opacity=".95"/>`)
    }
    // 虫体：分节椭圆 + 触角 + 足
    const p = s[6]
    parts.push(`<g transform="translate(${p.x} ${p.y}) rotate(${p.a})">
      <ellipse rx="22" ry="9" fill="${t.vein}" opacity=".9"/>
      ${[-14, -7, 0, 7, 14].map((v) => `<path d="M ${v} -8 q 3 8 0 16" fill="none" stroke="${t.bg1}" stroke-width="1.3" opacity=".65"/>`).join('')}
      <path d="M 20 -4 q 12 -8 16 -14 M 20 4 q 12 8 16 14" fill="none" stroke="${t.vein}" stroke-width="1.6"/>
      ${[-12, 0, 12].map((v) => `<path d="M ${v} 8 l -3 7 M ${v} -8 l -3 -7" stroke="${t.vein}" stroke-width="1.6"/>`).join('')}
      ${dot(-18, -2, 1.8, '#2f3a22')}
    </g>`)
    for (let i = 0; i < 5; i++) {
      const q = s[12 + i]
      parts.push(dot(q.x, q.y, pick(r, 1.6, 3), '#5c4a2f', 0.7))
    }
  }
  return parts.join('\n      ')
}

/* ---------- 单张 SVG ---------- */
function buildSvg(d, idx) {
  const seed = hash(d.id)
  const r = rngOf(seed)
  const style = themeOf(d.type || '')
  const t = THEMES[style]
  const organ = organOf((d.symptomKeywords || []).join('') + (d.name || ''))
  const sp = spots(organ, r)
  const hue = n2(pick(r, -8, 8))
  const figNo = String((seed % 89) + 10).padStart(2, '0')
  const calloutX = n2(pick(r, 150, 190))
  const calloutY = n2(pick(r, 150, 190))
  const lightX = n2(pick(r, 20, 220))
  const lightY = n2(pick(r, 20, 220))

  const body = organSvg(organ, t, r).replace('{LESIONS}', lesions(style, organ, t, r, sp))

  return `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240" role="img" aria-label="症状示意图 ${figNo}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${t.bg1}"/><stop offset="1" stop-color="${t.bg2}"/>
    </linearGradient>
    <linearGradient id="organFill" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${t.leaf}"/><stop offset="1" stop-color="${t.leaf2}"/>
    </linearGradient>
    <radialGradient id="soft" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="#ffffff" stop-opacity=".45"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
    </radialGradient>
    <pattern id="grid" width="20" height="20" patternUnits="userSpaceOnUse" patternTransform="rotate(${hue})">
      <path d="M 20 0 L 0 0 0 20" fill="none" stroke="${t.vein}" stroke-width=".5" opacity=".13"/>
    </pattern>
    <clipPath id="organClip"><path d="${organ === 'leaf' ? LEAF : organ === 'fruit' ? FRUIT : ROOT_SHAPE}"/></clipPath>
  </defs>
  <rect width="240" height="240" fill="url(#bg)"/>
  <rect width="240" height="240" fill="url(#grid)"/>
  <circle cx="${lightX}" cy="${lightY}" r="110" fill="url(#soft)"/>
  <rect x="6" y="6" width="228" height="228" rx="12" fill="none" stroke="${t.vein}" stroke-width="1" opacity=".28"/>
  ${body}
  <!-- 图版编号与标注引线：示意性质，不冒充实拍照片 -->
  <rect x="16" y="16" width="58" height="17" rx="4" fill="${t.accent}" opacity=".9"/>
  <text x="22" y="28" font-family="Arial, Helvetica, sans-serif" font-size="9" font-weight="bold" letter-spacing="1" fill="#ffffff">FIG.${figNo}</text>
  <circle cx="${calloutX}" cy="${calloutY}" r="3.4" fill="#ffffff" stroke="${t.accent}" stroke-width="1.6"/>
  <path d="M ${calloutX} ${calloutY} L ${n2(calloutX + 10)} ${n2(calloutY - 16)} L ${n2(calloutX + 34)} ${n2(calloutY - 16)}" fill="none" stroke="${t.accent}" stroke-width="1.2" opacity=".8"/>
  <text x="${n2(calloutX - 2)}" y="228" font-family="Arial, Helvetica, sans-serif" font-size="8" letter-spacing="1.4" fill="${t.vein}" opacity=".75">SYMPTOM SKETCH · NOT A PHOTO</text>
</svg>
`
}

/* ---------- 生成 ---------- */
const targets = DISEASES.filter((d) => !PHOTO_IDS.has(d.id))
fs.mkdirSync(OUT_DIR, { recursive: true })
for (const f of fs.readdirSync(OUT_DIR)) if (f.endsWith('.svg')) fs.rmSync(path.join(OUT_DIR, f))
targets.forEach((d, i) => {
  fs.writeFileSync(path.join(OUT_DIR, `${d.id}.svg`), buildSvg(d, i), 'utf8')
})
const ids = targets.map((d) => d.id)
fs.writeFileSync(
  MANIFEST,
  `/* 由 scripts/gen-symptom-illus.mjs 自动生成，请勿手工编辑：存在症状示意图的病害 id */
export const ILLUSTRATION_IDS = new Set<string>([
${ids.map((id) => `  '${id}'`).join(',\n')}
])
`,
  'utf8'
)
console.log(`症状示意图 ${ids.length} 张 → public/diseases/illus/；实拍图 ${PHOTO_IDS.size} 张；合计 ${DISEASES.length} 条病害配图全部唯一`)
