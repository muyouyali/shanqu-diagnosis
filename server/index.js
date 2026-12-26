/**
 * API 服务入口
 * 单进程 Express 服务，同时承担 API 与生产环境下前端静态托管
 */

import 'dotenv/config'
import crypto from 'node:crypto'
import express from 'express'
import cors from 'cors'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

import { CROPS, DISEASES, VERIFIED_DISEASES, PESTICIDE_SAFETY, getDiseasesByCrop } from './kb/diseases.js'
import { ATLAS, ATLAS_CITY } from './kb/crops-atlas.js'
import { CITY_CROPS, CITY_CROPS_PROVINCE } from './kb/city-crops.js'
import { provinceOf } from './kb/regions.js'
import { retrieve, buildContext, getDocCount, getAgronomyDocCount, registerCommunityDiseases, registerAgronomyDocs, searchAgronomyDocs } from './kb/retriever.js'
import { getRegionalProfile, buildAgronomyDocs, AGRONOMY_VERSION, normAgronomyRegion } from './kb/regional-agronomy.js'
import { MIN_VALID_SCORE, MIN_RELEVANCE } from './kb/thresholds.js'
import { isConfigured, getConfigSummary, metrics, chatText, chatStream, chatRaw, extractJSON, recordBusinessCall } from './ai/adapter.js'
import { getWeatherForecast, executeTool, runWithTools, TOOL_DEFINITIONS } from './ai/tools.js'
import { buildQAPrompt, buildReviewPrompt, buildAlertPrompt, CROP_NAME } from './ai/prompts.js'
import { runDiagnosisWorkflow, EVAL_ABLATION } from './agents/workflow.js'
import { buildCarePlan, VALID_CARE_STATUS, CARE_RULE_VERSION } from './care-plan.js'
import { buildPreventionAdvice, pickCropForRegion } from './prevention.js'
import { buildOutcomeEntry, OUTCOME_NOTE, OUTCOME_STATUS_TEXT } from './outcome-feedback.js'
import { maybeAutoReview } from './auto-review.js'
import * as store from './store.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = express()
const PORT = process.env.PORT || 3001

/**
 * 检索纠偏：若限定了作物但检索结果与问题明显不符（如问"茶饼病"却选了三七），
 * 自动去掉作物过滤重新检索，取更优结果
 */
/** 常见问题的检索结果缓存：命中时 RAG 环节近乎 0 ms，且明确标记为缓存命中（不伪造"实时检索"） */
const kbCache = new Map()
const KB_CACHE_TTL = 10 * 60 * 1000
const KB_CACHE_MAX = 200
const rememberKb = (key, kb) => {
  if (kbCache.size >= KB_CACHE_MAX) kbCache.delete(kbCache.keys().next().value)
  kbCache.set(key, { at: Date.now(), kb })
  return kb
}

const resolveKbContext = (question, cropId, topK = 4) => {
  const key = `${question}|${cropId || ''}|${topK}`
  const cached = kbCache.get(key)
  if (cached && Date.now() - cached.at < KB_CACHE_TTL) return { ...cached.kb, __cacheHit: true }
  // 问题文本中明确提到其他作物名/别名时，忽略当前作物过滤
  const otherMentioned = CROPS.some((c) => {
    if (c.id === cropId) return false
    const names = [c.name, ...(c.alias || '').split('、')]
    return names.some((n) => n.length > 1 && question.includes(n))
  })
  if (otherMentioned) cropId = null

  // 第三轮复评 P0-2：公开检索面板、问答（含 SSE 流式）、Function Calling 咨询一律
  // 只用经核验的病害图谱条目，verifiedOnly 作为显式契约保留
  const kb = buildContext(question, { cropId, topK, verifiedOnly: true })
  if (cropId) {
    // 与全库检索对比：若全库最优结果绝对分更高，说明问题指向别的作物
    const alt = buildContext(question, { cropId: null, topK })
    const a = kb.hits[0]?.score ?? 0
    const b = alt.hits[0]?.score ?? 0
    if (b > a * 1.5) return rememberKb(key, alt)
  }
  return rememberKb(key, kb)
}

/** 检索命中 → 前端溯源结构（含资料出处与知识库原文片段） */
const toCiteSources = (kb) =>
  kb.hits.map((h) => {
    const d = h.disease
    return {
      id: h.id,
      name: d.name,
      cropId: h.cropId,
      cropName: CROP_NAME[h.cropId] || '',
      score: h.scoreNormalized,
      type: d.type,
      symptoms: d.symptoms.slice(0, 2),
      // 溯源引用：植保手册/文献出处
      references: d.references || [],
      // 知识库原始文本片段（展开引用区块时展示，防模型幻觉可对照原文）
      excerpt: [
        `【${d.name} · ${d.type}】`,
        `典型症状：${d.symptoms.slice(0, 3).join('；')}`,
        d.causes?.length ? `发病原因：${d.causes.slice(0, 2).join('；')}` : '',
        `防治措施：${(d.treatment || []).slice(0, 3).join('；')}`,
        `安全提示：${d.safetyNote}`
      ]
        .filter(Boolean)
        .join('\n')
    }
  })

/** 空召回固定兜底文案（防止模型在无知识库依据时自由发挥编造植保知识） */
const NO_HIT_ANSWER = '当前本地知识库暂无该问题相关资料，你可以前往提交病害样本或者申请专家复核咨询。'

/**
 * 有效召回过滤：BM25 绝对分 < 10 的命中属于弱相关噪声
 * （实测分布：真实植保问题顶部命中 ≥14，无关问题 ≤8.4），
 * 不清除会把"榴莲什么时候熟"这类问题当成"有依据"，触发模型自由发挥。
 */
const MAX_CITE = 4
/**
 * 有效召回过滤 + 作物元数据纠偏 + 重排：
 * 只保留真正支撑回答的片段，低分召回不进引用区，也不进入模型上下文。
 */
const filterValidHits = (kb, cropId = null) => {
  let hits = kb.hits.filter(
    (h) => h.score >= MIN_VALID_SCORE && (h.scoreNormalized ?? 0) >= MIN_RELEVANCE
  )
  if (cropId) {
    const inCrop = hits.filter((h) => h.cropId === cropId)
    if (inCrop.length) hits = inCrop
  }
  hits = hits.slice(0, MAX_CITE)
  const context = hits
    .map((h, i) => {
      const d = h.disease
      return [
        `【资料${i + 1}】${d.name}（${d.type}）`,
        `典型症状：${d.symptoms.slice(0, 3).join('；')}`,
        `发病原因：${d.causes?.slice(0, 2).join('；') || ''}`,
        `防治措施：${d.treatment.slice(0, 3).join('；')}`,
        `安全提示：${d.safetyNote}`,
        `资料来源：${(d.references || []).join('、')}`
      ].filter(Boolean).join('\n')
    })
    .join('\n\n')
  return { ...kb, hits, context, hasEvidence: hits.length > 0 }
}

app.use(cors())
app.use(express.json({ limit: '20mb' }))

// ==================== 安全响应头 ====================
// 只声明不影响演示功能的策略：外部图片/字体/API 仍需放行，避免误伤真实调用
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
  // microphone 必须放行同源：Web Speech API 的语音提问/说症状依赖麦克风权限
  res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(self), microphone=(self)')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob: https:; style-src 'self' 'unsafe-inline'; " +
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' https:; connect-src 'self' https:; " +
    "font-src 'self' data:; frame-ancestors 'self' https:"
  )
  next()
})

/** 有效角色：user / expert / admin；管理员由服务端配置，不接受客户端声明 */
const effectiveRole = (user) => {
  if (!user) return 'guest'
  if (user.role === 'admin') return 'admin'
  const admins = String(process.env.ADMIN_ACCOUNTS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (admins.includes(user.account)) return 'admin'
  return user.role === 'expert' ? 'expert' : 'user'
}

/**
 * 记录来源的服务端裁决：评审专用账号的诊断归入 demo 口径，
 * 评委可以完整体验 AI 主链路，但不会把演示操作计入真实样本与区域预警。
 */
const resolveRecordSource = (req, raw) => {
  const u = store.getUserByToken(extractToken(req))
  return u?.isReviewer === true ? 'demo' : store.normalizeSource(raw)
}

/**
 * 服务端角色矩阵（默认拒绝）。
 * 前端路由守卫只是体验层，权限一律在服务端裁决；命中管理接口的访问写审计日志。
 * 破坏性运维（删除/清空/重置/公告发布）仅 admin；演示专家账号对这些接口只读。
 */
const ROLE_MATRIX = [
  { pattern: /^\/metrics$/, roles: ['expert', 'admin'] },
  { pattern: /^\/kb\/ai-expand$/, roles: ['expert', 'admin'] },
  { pattern: /^\/kb\/ai-entries$/, methods: ['GET'], roles: ['expert', 'admin'] },
  { pattern: /^\/crops\/submissions$/, methods: ['GET'], roles: ['expert', 'admin'] },
  { pattern: /^\/crops\/submissions\/\d+$/, methods: ['PATCH'], roles: ['expert', 'admin'] },
  { pattern: /^\/samples$/, methods: ['GET'], roles: ['expert', 'admin'] },
  { pattern: /^\/samples\/\d+$/, methods: ['PATCH'], roles: ['expert', 'admin'] },
  { pattern: /^\/review-requests$/, methods: ['GET'], roles: ['expert', 'admin'] },
  { pattern: /^\/review-requests\/\d+$/, methods: ['PATCH'], roles: ['expert', 'admin'] },
  { pattern: /^\/consults$/, methods: ['GET'], roles: ['expert', 'admin'] },
  { pattern: /^\/consults\/\d+$/, methods: ['PATCH'], roles: ['expert', 'admin'] },
  { pattern: /^\/messages\/sent$/, methods: ['GET'], roles: ['expert', 'admin'] },
  // 以下为破坏性运维：演示专家只读，仅管理员可执行
  { pattern: /^\/demo\/reset$/, roles: ['admin'] },
  { pattern: /^\/demo\/cleanup$/, roles: ['admin'] },
  { pattern: /^\/alerts\/publish$/, roles: ['admin'] },
  { pattern: /^\/records$/, methods: ['DELETE'], roles: ['admin'] },
  { pattern: /^\/records\/\d+$/, methods: ['DELETE'], roles: ['user', 'expert', 'admin'] },
  { pattern: /^\/review-requests\/\d+$/, methods: ['DELETE'], roles: ['admin'] },
  { pattern: /^\/consults\/\d+$/, methods: ['DELETE'], roles: ['admin'] },
  { pattern: /^\/crops\/submissions\/\d+$/, methods: ['DELETE'], roles: ['admin'] },
  { pattern: /^\/kb\/ai-entries\/\d+$/, methods: ['DELETE'], roles: ['admin'] },
  // 已发送的演示消息允许专家/评审自行清理（对象限制在 from=expert 的演示消息，见 deleteSentMessage）
  { pattern: /^\/messages$/, methods: ['POST'], roles: ['expert', 'admin'] },
  // 转归回流审核：候选列表与审核写入仅专家/管理员
  { pattern: /^\/outcome-feedback$/, methods: ['GET'], roles: ['expert', 'admin'] },
  { pattern: /^\/outcome-feedback\/\d+\/review$/, methods: ['POST'], roles: ['expert', 'admin'] }
]

/**
 * 评审专用账号只读边界（第二轮复评 P0-3）。
 * 保留农户端体验所需写入（诊断/问答/复诊/7 天计划/复核申请等），
 * 只对「专家端管理类写操作」统一拒绝，避免访客以评审身份改动真实数据。
 */
const REVIEWER_READONLY = [
  /^\/crops\/submit$/,
  /^\/crops\/submissions\/\d+$/,
  /^\/consults\/\d+$/,
  /^\/review-requests\/\d+$/,
  /^\/messages$/,
  // 例外：清理自己发出的演示消息，不改变真实样本与统计，开放给评审体验闭环
  /^\/samples$/,
  /^\/samples\/\d+$/,
  /^\/kb\/ai-expand$/,
  /^\/kb\/ai-entries\/\d+$/,
  /^\/outcome-feedback\/\d+\/review$/,
  /^\/alerts\/publish$/,
  /^\/demo\/(reset|cleanup)$/,
  /^\/records(\/\d+)?$/,
  /^\/auth\/(profile|account)$/,
  /^\/review\/(save|saved\/\d+)$/
]
app.use('/api', (req, res, next) => {
  const user = currentUser(req)
  if (user?.isReviewer !== true || req.method === 'GET') return next()
  const p = req.path
  const method = req.method.toUpperCase()
  // ROLE_MATRIX 内的写接口本就属于管理类，评审账号一律只读
  const inMatrix = ROLE_MATRIX.some((r) => r.pattern.test(p) && (!r.methods || r.methods.includes(method)))
  if (inMatrix || REVIEWER_READONLY.some((r) => r.test(p))) {
    console.info('[audit] 只读评审模式拒绝写操作', { account: user.account, path: p, method })
    return res.status(403).json({ error: '只读评审模式：该操作仅演示/专家/管理员可执行', readonly: true })
  }
  next()
})

app.use('/api', (req, res, next) => {
  const p = req.path
  const method = req.method.toUpperCase()
  const matched = ROLE_MATRIX.filter(
    (r) => r.pattern.test(p) && (!r.methods || r.methods.includes(method))
  )
  if (!matched.length) return next()
  const user = currentUser(req)
  if (!user) return res.status(401).json({ error: '请先登录' })
  const role = effectiveRole(user)
  if (!matched.some((r) => r.roles.includes(role))) {
    console.info('[audit] 拒绝越权访问', { role, account: user.account, path: p, method })
    return res.status(403).json({
      error: role === 'user' ? '该操作需要专家或管理员权限' : '演示专家账号为只读，该运维操作仅管理员可执行'
    })
  }
  req.authUser = user
  req.authRole = role
  if (method !== 'GET') {
    console.info('[audit] 管理操作', { role, account: user.account, path: p, method, at: new Date().toISOString() })
  }
  next()
})


// ==================== 基础信息 ====================

// 知识库检索演示（RAG 面板用）：返回 top-K 命中与匹配度
app.get('/api/kb/search', (req, res) => {
  const q = String(req.query.q || '').trim()
  const total = {
    docs: getDocCount(), diseases: DISEASES.length, crops: CROPS.length,
    verifiedDiseases: VERIFIED_DISEASES.length, pendingReviewDiseases: DISEASES.length - VERIFIED_DISEASES.length,
    regions: getAgronomyDocCount(), agronomyDocs: getAgronomyDocCount()
  }
  if (!q) return res.json({ hits: [], agronomy: [], total })
  const cropId = String(req.query.cropId || '').trim() || null
  const kb = resolveKbContext(q, cropId, 5)
  // 只在地区/栽培型提问时展示农情档案命中，避免普通病害问答里混入无关档案
  const wantsAgronomy = /物候|农时|栽培|气候带|产区|种植|海拔|州市|主栽|代表作物/.test(q)
    || /[\u4e00-\u9fa5]{2,5}(市|州|区|县)/.test(q)
  res.json({
    /** 地区型提问（如「遵义 12 月物候」）命中州市农情档案，与病害检索并列展示 */
    agronomy: wantsAgronomy ? searchAgronomyDocs(q, 3) : [],
    hits: kb.hits.map((h) => ({
      id: h.id,
      name: h.disease.name,
      cropId: h.cropId,
      cropName: CROP_NAME[h.cropId] || '',
      score: h.scoreNormalized,
      type: h.disease.type,
      symptoms: h.disease.symptoms.slice(0, 3),
      treatment: (h.disease.treatment || []).slice(0, 2),
      alias: h.disease.alias || ''
    })),
    total
  })
})

// IP → 城市静默定位中转：浏览器只访问自家接口，避免直连外部服务产生 CORS/控制台报错
app.get('/api/geo/ip', async (req, res) => {
  try {
    const r = await fetch('https://api.bigdatacloud.net/data/client-info', {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(1200)
    })
    if (!r.ok) return res.json({ ok: false, names: [] })
    const j = await r.json()
    res.json({ ok: true, names: [j.city, j.principalSubdivision, j.countryName].filter(Boolean) })
  } catch {
    // 定位是增强能力，失败时返回 200 空结果，保持浏览器控制台干净
    res.json({ ok: false, names: [] })
  }
})

// 县区级行政区边界按需代理：前端下钻时不必依赖浏览器直连第三方
const cityGeoCache = new Map()
app.get('/api/geo/city/:adcode', async (req, res) => {
  const code = String(req.params.adcode || '')
  if (!/^\d{6}$/.test(code)) return res.status(400).json({ error: '无效的行政区划代码' })
  const hit = cityGeoCache.get(code)
  if (hit && Date.now() - hit.at < 24 * 60 * 60 * 1000) return res.json(hit.data)
  try {
    const r = await fetch(`https://geo.datav.aliyun.com/areas_v3/bound/${code}_full.json`, {
      signal: AbortSignal.timeout(8000)
    })
    if (!r.ok) return res.status(502).json({ error: '该行政区暂无边界数据' })
    const data = await r.json()
    if (!data?.features?.length) return res.status(502).json({ error: '该行政区暂无下辖边界数据' })
    cityGeoCache.set(code, { at: Date.now(), data })
    res.json(data)
  } catch {
    res.status(502).json({ error: '行政区边界数据暂时不可用，请稍后重试' })
  }
})

// 坐标 → 地名反查中转：服务端直连免费服务，绕过浏览器网络限制
app.get('/api/geo/reverse', async (req, res) => {
  const lat = Number(req.query.lat)
  const lon = Number(req.query.lon)
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return res.status(400).json({ error: '缺少经纬度' })
  }
  const providers = [
    {
      name: 'bigdatacloud',
      url: `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=zh`,
      parse: (j) => [j.city, j.locality, j.principalSubdivision].filter(Boolean)
    },
    {
      name: 'nominatim',
      url: `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lon}&accept-language=zh-CN`,
      parse: (j) => {
        const a = j.address || {}
        return [a.county, a.city, a.district, a.state].filter(Boolean)
      }
    }
  ]
  for (const p of providers) {
    try {
      const r = await Promise.race([
        fetch(p.url, { headers: { Accept: 'application/json', 'User-Agent': 'yunling-nongzhen/1.0' }, signal: AbortSignal.timeout(5000) }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 5500))
      ])
      if (!r.ok) continue
      const j = await r.json()
      const names = p.parse(j)
      if (names.length) return res.json({ ok: true, provider: p.name, names })
    } catch { /* 尝试下一个服务 */ }
  }
  res.status(502).json({ error: '反查服务均不可用' })
})

app.get('/api/health', (req, res) => {
  // 服务地址/真实型号仅管理员可见；其他角色用「已接入（受保护）」代替空字段，
  // 但运行时长、知识库规模、AI 接入状态这些聚合健康度是真实值，不能显示为 0 或空。
  const role = effectiveRole(currentUser(req))
  const cfg = getConfigSummary()
  const configured = isConfigured()
  const base = {
    ok: true,
    version: '1.0.0',
    status: 'healthy',
    ai: {
      configured,
      supportsVision: Boolean(cfg.supportsVision),
      protected: role !== 'admin',
      baseUrl: configured ? (role === 'admin' ? cfg.baseUrl : '已接入（配置受保护）') : '',
      visionModel: cfg.supportsVision
        ? (role === 'admin' ? cfg.visionModel : '已接入（受保护）')
        : '(未配置)',
      textModel: cfg.textModel !== '(未配置)'
        ? (role === 'admin' ? cfg.textModel : '已接入（受保护）')
        : '(未配置)',
      keyStatus: cfg.keyStatus
    },
    kb: {
      crops: CROPS.length, diseases: DISEASES.length, docs: getDocCount(),
      pesticides: PESTICIDE_SAFETY.length, regions: getAgronomyDocCount(),
      agronomyDocs: getAgronomyDocCount(), agronomyVersion: AGRONOMY_VERSION
    },
    /** 评估消融开关如实暴露：none 为线上默认，no-rag/no-gate 仅本地评估用 */
    ablation: EVAL_ABLATION,
    uptime: Math.round(process.uptime()),
    timestamp: new Date().toISOString()
  }
  res.json(base)
})

app.get('/api/crops', (req, res) => {
  const region = req.query.region || ''
  const province = provinceOf(region) || ''
  const keyword = String(req.query.keyword || '').trim()

  // 本地知识库作物：带完整病害知识，可走诊断流程
  // 州市级白名单优先（确保当地真实种植），未配置州市回退省级 + 省级兜底过滤
  const isYunnan = province === '云南'
  const cityWhitelist = CITY_CROPS[region]
  const provinceFilter = CITY_CROPS_PROVINCE[province]
  const isInLocal = (c) => {
    if (cityWhitelist) return cityWhitelist.includes(c.id)
    if (provinceFilter == null) return true
    return provinceFilter.includes(c.id)
  }
  const kbCrops = CROPS.map((c) => ({
    id: c.id,
    name: c.name,
    alias: c.alias || '',
    emoji: c.emoji || '🌱',
    tagline: (isYunnan ? c.tagline : c.taglineGeneral || c.tagline) || '',
    desc: (isYunnan ? c.tagline : c.taglineGeneral || c.tagline) || '',
    season: c.season || '',
    altitude: c.altitude || '',
    regions: c.regions || [],
    diseaseCount: getDiseasesByCrop(c.id).length,
    diagnosable: true,
    local: false,
    source: 'kb'
  }))

  const localKb = province
    ? kbCrops.filter((c) => c.regions.includes(province) && isInLocal(c))
    : []
  localKb.forEach((c) => { c.local = true })
  const otherKb = kbCrops.filter((c) => !localKb.includes(c))

  // 地区百科作物：知识库未收录，仅作资料展示与问答参考（州市级条目优先于省级）
  // 具体州市只匹配本市条目，不回退省级——避免「文山市出现昭通苹果」类跨区串显；
  // 仅当未选具体地区（全省视图）时才使用省级百科
  const isProvinceView = !region || region === province
  const atlasRaw = [
    ...((ATLAS_CITY[region] || (isProvinceView ? ATLAS[province] : null)) || []).map((a) => ({ ...a, source: 'atlas' })),
    ...store.listApprovedCrops(province, region).map((s) => ({
      name: s.name,
      alias: s.alias || '',
      emoji: s.emoji || '🌱',
      desc: s.desc || '',
      season: s.season || '',
      altitude: s.altitude || '',
      pests: s.pests || '',
      source: 'community'
    }))
  ]
  const atlasCrops = atlasRaw
    .filter((a) => !kbCrops.some((c) => c.name === a.name || (c.alias || '').includes(a.name)))
    .map((a, i) => ({
      id: `atlas-${province}-${i}`,
      name: a.name,
      alias: a.alias || '',
      emoji: a.emoji,
      tagline: a.desc,
      desc: a.desc,
      season: a.season,
      altitude: a.altitude,
      pests: a.pests || '',
      regions: province ? [province] : [],
      diseaseCount: 0,
      diagnosable: false,
      local: true,
      source: a.source
    }))

  let items = [...localKb, ...atlasCrops, ...otherKb]
  // 州市级特色优先：所选州市的主导作物排到最前（id = 知识库作物；名称子串 = 地区百科作物）
  const CITY_SPECIALTY = {
    文山州: ['sanqi', 'pepper'],
    文山市: ['sanqi'],
    昭通市: ['tianma', 'walnut', '苹果'],
    普洱市: ['tea', 'coffee'],
    红河州: ['shiliu', '芒果'],
    曲靖市: ['moyu', '马铃薯'],
    昆明市: ['blueberry', 'citrus', '玫瑰'],
    丽江市: ['walnut', 'blueberry', '苹果'],
    大理白族自治州: ['walnut', '柑橘'],
    大理市: ['walnut', '柑橘'],
    保山市: ['coffee', 'tea', '柑橘'],
    临沧市: ['tea', '甘蔗'],
    西双版纳州: ['tea', 'coffee', '香蕉'],
    德宏州: ['coffee', 'tea', '甘蔗'],
    怒江州: ['walnut', '草果'],
    迪庆州: ['walnut', '葡萄'],
    楚雄州: ['walnut', 'moyu', '核桃'],
    玉溪市: ['citrus', 'blueberry', '柑橘'],
    // 四川
    成都市: ['citrus', '猕猴桃', 'moyu'],
    乐山市: ['tea', 'citrus', '柠檬'],
    凉山州: ['苹果', 'potato', '马铃薯', 'walnut'],
    宜宾市: ['tea', 'citrus', '竹'],
    泸州市: ['荔枝', '桂圆', 'citrus'],
    攀枝花市: ['芒果', '石榴', 'walnut'],
    雅安市: ['tea', '猕猴桃'],
    绵阳市: ['citrus', 'moyu'],
    达州市: ['citrus', '茶'],
    南充市: ['citrus', '蚕桑'],
    // 贵州
    贵阳市: ['猕猴桃', 'tea'],
    遵义市: ['tea', '辣椒', 'pepper'],
    毕节市: ['potato', '马铃薯', '荞麦', 'moyu'],
    六盘水市: ['猕猴桃', '茶', '马铃薯'],
    黔南州: ['tea', '柑橘'],
    黔东南州: ['tea', '杨梅'],
    兴义市: ['芒果', '香蕉'],
    安顺市: ['citrus', '山药'],
    // 重庆
    万州区: ['citrus', '柑橘'],
    重庆市: ['citrus', '柑橘'],
    涪陵区: ['青菜头', 'citrus'],
    奉节区: ['脐橙', 'citrus'],
    巫山县: ['脆李', 'citrus'],
    // 广西
    桂林市: ['砂糖橘', '柿子', 'citrus'],
    百色市: ['芒果', '香蕉'],
    河池市: ['核桃', 'citrus'],
    南宁市: ['茉莉花', '香蕉', '芒果'],
    // 其他省主要市
    赤峰市: ['maize', '玉米', 'potato', '马铃薯', 'tomato', '番茄'],
    延边州: ['rice', 'potato', 'tobacco', 'shiitake', 'maize', '玉米'],
    哈尔滨市: ['rice', 'maize', 'potato', 'tomato', 'cucumber', 'shiitake'],
    吉林市: ['maize', 'rice', 'potato', 'tomato', 'cucumber', 'shiitake'],
    丹东市: ['strawberry', 'rice', 'peach', 'grape'],
    盘锦市: ['rice', 'grape', 'strawberry'],
    昌都市: ['walnut', '核桃', 'maize', '玉米', 'potato', '马铃薯'],
    拉萨市: ['potato', '马铃薯'],
    日喀则市: ['potato', '马铃薯'],
    林芝市: ['tea', '茶树', 'walnut', '核桃'],
    山南市: ['walnut', '核桃'],
    攀枝花: ['芒果', '石榴'],
    安岳: ['柠檬'],
    林芝市: ['苹果', '松茸', 'peach'],
    恩施州: ['tea', '黑木耳', '马铃薯'],
    秭归县: ['脐橙', 'citrus']
  }
  const specialty = CITY_SPECIALTY[region] || []
  if (specialty.length) {
    const score = (c) => {
      let s = 0
      if (specialty.includes(c.id)) s += 100
      for (const k of specialty) {
        if (k.startsWith('atlas-')) continue
        if (c.name.includes(k) || (c.alias || '').includes(k) || (c.desc || c.tagline || '').includes(k)) s += 80
      }
      if (c.source === 'kb' || c.diagnosable) s += 10
      return s
    }
    items = [...items].sort((a, b) => score(b) - score(a))
    // 主栽（特色命中）作物的「本地」语义保持：不打乱 local/other 分组之外再无操作
  }
  // 传了 keyword 视为跨区搜索：本地结果置顶，其余保持知识库优先
  if (keyword) {
    const k = keyword
    const hit = items.filter(
      (c) => c.name.includes(k) || (c.alias || '').includes(k) || (c.desc || '').includes(k)
    )
    const isLocal = (c) => localKb.includes(c) || atlasCrops.includes(c)
    items = [...hit.filter(isLocal), ...hit.filter((c) => !isLocal(c))]
  }
  res.json({
    province,
    region,
    // localCount 是「当前地区特色主栽作物数」（含社区共建图谱作物），非 items 全量长度
    localCount: localKb.length + atlasCrops.length,
    items
  })
})

// 用户提交新作物
app.post('/api/crops/submit', (req, res) => {
  const { name, alias, province, city, altitude, season, emoji, desc, pests, submitter, contact } =
    req.body || {}

  if (!name || String(name).trim().length < 2) {
    return res.status(400).json({ error: '请填写作物名称（至少 2 个字）' })
  }
  if (!province) return res.status(400).json({ error: '请选择所属省份' })
  if (!desc || String(desc).trim().length < 8) {
    return res.status(400).json({ error: '请补充至少 8 个字的作物简介' })
  }

  const dup =
    CROPS.some((c) => c.name === name) ||
    (ATLAS[province] || []).some((c) => c.name === name) ||
    store.listCropSubmissions().items.some((s) => s.name === name && s.status !== 'rejected')
  if (dup) return res.status(409).json({ error: '该作物已在库中或正在审核中' })

  const item = store.createCropSubmission({
    name: String(name).trim(),
    alias: String(alias || '').trim(),
    province,
    city: String(city || '').trim(),
    altitude: String(altitude || '').trim() || '待补充',
    season: String(season || '').trim() || '待补充',
    emoji: emoji || '🌱',
    desc: String(desc).trim(),
    pests: String(pests || '').trim(),
    submitter: String(submitter || '匿名用户').trim(),
    contact: String(contact || '').trim()
  })
  res.json({ ok: true, item })
})

// 提交列表（供后台审核）
app.get('/api/crops/submissions', (req, res) => {
  const { status, province } = req.query
  res.json(store.listCropSubmissions({ status, province }))
})

// 审核通过 / 驳回（专家权限）
/** 我的作物共建：农户只看自己提交的条目，不再请求专家审核列表（第二轮复评 P1-6） */
app.get('/api/crops/submissions/mine', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  const all = store.listCropSubmissions({ limit: 100 }).items
  const items = all.filter(
    (x) => x.submitter === user.nickname || x.submitter === user.account
  )
  res.json({ total: items.length, items })
})

app.patch('/api/crops/submissions/:id', (req, res) => {
  if (!requireExpert(req, res)) return
  const { status, note } = req.body || {}
  if (!['approved', 'rejected', 'pending'].includes(status)) {
    return res.status(400).json({ error: '审核状态不合法' })
  }
  const item = store.reviewCropSubmission(req.params.id, { status, note })
  if (!item) return res.status(404).json({ error: '提交记录不存在' })
  res.json({ ok: true, item })
})

app.delete('/api/crops/submissions/:id', (req, res) => {
  const ok = store.deleteCropSubmission(req.params.id)
  if (!ok) return res.status(404).json({ error: '提交记录不存在' })
  res.json({ ok: true })
})

app.get('/api/crops/:cropId/diseases', (req, res) => {
  const list = getDiseasesByCrop(req.params.cropId)
  if (!list.length) return res.status(404).json({ error: '作物不存在' })
  // 并入已审核通过的社区共建条目（农户提交样本 → 专家审核 → 自动进病害图谱）
  const community = store
    .listApprovedDiseaseSamples()
    .map((s) => s.entry)
    .filter((e) => e && e.cropId === req.params.cropId)
  res.json({ items: [...list, ...community] })
})

// ==================== 核心：多 Agent 诊断 ====================

// ==================== 异步诊断任务（应对网关 60s 超时） ====================
/**
 * 托管网关对长请求 60s 即 504，而多 Agent 链路常超 60s。
 * 改为：POST /api/diagnose/submit 立即返回 taskId，后台继续执行，
 * 前端轮询 GET /api/diagnose/task/:id 取结果。
 */
/** 业务拒识错误码（非作物图 / 无病斑），与「服务故障」严格区分 */
const errCodeIsImageRejection = (code) => code === 'IMAGE_NOT_PLANT' || code === 'IMAGE_NO_LESION'

// 安全闸门自动升级工单：实现见 server/auto-review.js（判定为纯函数，已纳入单测）

const diagTasks = new Map() // id -> { status, result, error, stages, createdAt }
/**
 * 异步诊断任务级硬超时。
 * AI 视觉单次 90s、重试 2 次（共 270s+），若上游连续抖动，任务会一直 running，
 * 前端轮询与金标准脚本（180s 上限）都会挂住。超时后收敛为可读错误，且不落库。
 */
const DIAG_TASK_TIMEOUT_MS = Number(process.env.DIAG_TASK_TIMEOUT_MS || 150000)
const diagRecentMs = []     // 最近完成任务的真实耗时，用于 ETA P50/P95 区间
// 进程重启后从持久化的「新链路」真实诊断记录恢复样本，避免看板空窗。
// 只认带 decisions 的记录：整改前旧链路的耗时不混入当前优化后的 P50 口径。
try {
  for (const r of store.listRecords({ scope: 'live', limit: 20 }).items) {
    const ms = Number(r.meta?.totalMs)
    if (Array.isArray(r.decisions) && r.decisions.length && Number.isFinite(ms) && ms > 0) diagRecentMs.push(ms)
  }
} catch { /* 数据文件尚未初始化时忽略 */ }
const percentile = (arr, p) => {
  if (!arr.length) return 0
  const sorted = [...arr].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))]
}
const diagEta = () => {
  if (diagRecentMs.length < 2) return null
  return {
    p50Sec: Math.round(percentile(diagRecentMs, 0.5) / 1000),
    p95Sec: Math.round(percentile(diagRecentMs, 0.95) / 1000),
    basedOn: diagRecentMs.length
  }
}
setInterval(() => {
  const cutoff = Date.now() - 10 * 60 * 1000
  for (const [k, v] of diagTasks) if (v.createdAt < cutoff) diagTasks.delete(k)
}, 60 * 1000).unref()

app.post('/api/diagnose/submit', (req, res) => {
  const { cropId, image, symptomsText, region, userId, customCrop } = req.body || {}
  if (cropId !== 'auto' && !customCrop && (!cropId || !CROP_NAME[cropId])) {
    return res.status(400).json({ error: '请选择作物' })
  }
  if (!image && !symptomsText) {
    return res.status(400).json({ error: '请上传照片或描述症状' })
  }
  const id = 'dt_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
  diagTasks.set(id, {
    status: 'running', result: null, error: null, createdAt: Date.now(),
    stage: 'triage', publicMessage: '任务已提交，等待视觉识别…', stages: [], cancelled: false, timedOut: false
  })
  const taskTimer = setTimeout(() => {
    const t = diagTasks.get(id)
    if (t && t.status === 'running') {
      t.timedOut = true
      t.status = 'error'
      t.error = '诊断超时，请重试或稍后再试'
      t.errorCode = 'TASK_TIMEOUT'
      console.warn('[diagTask] 任务级超时收敛', { taskId: id, elapsedMs: Date.now() - t.createdAt })
    }
  }, DIAG_TASK_TIMEOUT_MS)
  taskTimer.unref?.()

  // 后台异步执行，响应不被网关超时打断
  ;(async () => {
    try {
      const body = req.body || {}
      const result = await runDiagnosisWorkflow({
        cropId: body.cropId,
        imageBase64: body.image,
        symptomsText: body.symptomsText,
        altitude: body.altitude,
        weather: body.weather,
        stage: body.stage,
        area: body.area,
        region: body.region,
        customCrop: body.customCrop,
        // 真实阶段事件：由工作流在各阶段开始/完成时上报，前端只做增量展示
        onStage: (ev) => {
          const task = diagTasks.get(id)
          if (!task || task.cancelled) return
          task.stages.push({ ...ev, at: Date.now() })
          task.stage = ev.stage
          task.publicMessage = ev.publicMessage
        }
      })
      const task = diagTasks.get(id)
      // 已取消或已超时收敛：不落库、不占用演示数据、不覆盖任务终态
      if (task?.cancelled || task?.timedOut) return
      const record = store.createRecord({
        // 来源定稿：站内示例/演示数据单独标记，不污染真实统计与预警
        source: resolveRecordSource(req, body.source),
        userId: body.userId || 'guest',
        cropId: body.cropId,
        cropName: result.cropName,
        region: body.region || '未标注',
        altitude: body.altitude,
        weather: body.weather,
        stage: body.stage,
        area: body.area,
        symptomsText: body.symptomsText || '',
        hasImage: Boolean(body.image),
        // 存档缩略图：仅接受合规 data:image，限制体积，供结果页刷新/档案回看原图
        imageThumb: typeof body.imageThumb === 'string' && /^data:image\//.test(body.imageThumb) && body.imageThumb.length <= 120000 ? body.imageThumb : '',
        diagnosis: result.diagnosis,
        gate: result.gate,
        treatment: result.treatment,
        trace: result.trace,
        // 检索来源随记录持久化：刷新/从档案再打开，引用区与首次结果一致
        kbSources: result.kbSources || [],
        validationViolations: result.validationViolations || [],
        // 决策链路与环境反馈随记录持久化：AI 过程页刷新后仍可核对
        decisions: result.decisions || [],
        weatherWindow: result.weatherWindow || null,
        ablation: result.ablation || 'none',
        meta: result.meta
      })
      const autoReviewRequestId = maybeAutoReview(record, result)
      if (task) {
        task.status = 'done'
        task.result = { ...result, recordId: record.id, autoReviewRequestId }
      }
      // 异步链路同样计入业务指标；示例/评审调用单列，不冒充真实农户业务
      recordBusinessCall({
        kind: 'diagnose',
        ok: true,
        latencyMs: Number(result.meta?.totalMs) || (Date.now() - (task?.createdAt || Date.now())),
        model: metrics.lastModel || getConfigSummary().visionModel,
        degraded: Boolean(result.meta?.usedFallback),
        note: '多模态诊断链路（异步任务）',
        demo: resolveRecordSource(req, body.source) !== 'live' || currentUser(req)?.isReviewer === true
      })
      const ms = Number(result.meta?.totalMs)
      if (resolveRecordSource(req, body.source) === 'live' && Number.isFinite(ms) && ms > 0) {
        diagRecentMs.push(ms)
        if (diagRecentMs.length > 20) diagRecentMs.shift()
      }
    } catch (err) {
      console.error('[diagTask]', err)
      const task = diagTasks.get(id)
      // 任务级超时已给出终态，不被迟到的 AI 异常覆盖
      if (task && !task.timedOut) {
        task.status = 'error'
        task.error = err.message || '诊断服务异常'
        task.errorCode = err.code || 'INTERNAL_ERROR'
      }
      recordBusinessCall({
        kind: 'diagnose', ok: false, latencyMs: Date.now() - (diagTasks.get(id)?.createdAt || Date.now()),
        model: metrics.lastModel || '', note: err.code || 'INTERNAL_ERROR', demo: true
      })
    } finally {
      clearTimeout(taskTimer)
    }
  })()

  res.json({ taskId: id })
})

/** 真实阶段进度：返回工作流上报的事件序列、已耗时与基于真实 P50/P95 的 ETA 区间 */
app.get('/api/diagnose/task/:id', (req, res) => {
  const task = diagTasks.get(req.params.id)
  if (!task) return res.status(404).json({ error: '任务不存在或已过期' })
  if (task.status === 'running') {
    return res.json({
      status: 'running',
      stage: task.stage,
      publicMessage: task.publicMessage,
      stages: task.stages,
      startedAt: new Date(task.createdAt).toISOString(),
      elapsedMs: Date.now() - task.createdAt,
      eta: diagEta()
    })
  }
  if (task.status === 'error') {
    // 业务拒识（非作物图/无病斑）不是服务故障：用 200 业务结构表达，
    // 否则轮询会被 axios 拦截器当成 5xx 错误，前端误触发一次重复诊断，监控也会误报。
    const isRejection = errCodeIsImageRejection(task.errorCode)
    return res.status(isRejection ? 200 : 503).json({
      status: 'error',
      error: task.error,
      code: task.errorCode,
      rejection: isRejection
    })
  }
  if (task.status === 'cancelled') return res.json({ status: 'cancelled', stages: task.stages })
  res.json({ status: 'done', ...task.result })
})

/** 取消诊断：标记任务、停止落库；已在途的模型调用不可强制中断，但结果不会写入档案 */
app.post('/api/diagnose/cancel/:id', (req, res) => {
  const task = diagTasks.get(req.params.id)
  if (!task) return res.status(404).json({ error: '任务不存在或已过期' })
  task.cancelled = true
  task.status = 'cancelled'
  res.json({ ok: true })
})

app.post('/api/diagnose', async (req, res) => {
  const { cropId, image, imageThumb, symptomsText, altitude, weather, stage, area, region, userId, customCrop, source } = req.body || {}

  // cropId 可为 'auto'（AI 自由识别）或自定义作物（customCrop，知识库未必收录）
  if (cropId !== 'auto' && !customCrop && (!cropId || !CROP_NAME[cropId])) {
    return res.status(400).json({ error: '请选择作物' })
  }
  if (!image && !symptomsText) {
    return res.status(400).json({ error: '请上传照片或描述症状' })
  }

  const startedAt = Date.now()
  try {
    const result = await runDiagnosisWorkflow({
      cropId,
      imageBase64: image,
      symptomsText,
      altitude,
      weather,
      stage,
      area,
      region,
      customCrop
    })

    // 落库：原图仅存会话，记录里保留小缩略图供刷新/档案回看
    const record = store.createRecord({
      source: resolveRecordSource(req, source),
      userId: userId || 'guest',
      cropId,
      cropName: result.cropName,
      region: region || '未标注',
      altitude,
      weather,
      stage,
      area,
      symptomsText: symptomsText || '',
      hasImage: Boolean(image),
      imageThumb: typeof imageThumb === 'string' && /^data:image\//.test(imageThumb) && imageThumb.length <= 120000 ? imageThumb : '',
      diagnosis: result.diagnosis,
      gate: result.gate,
      treatment: result.treatment,
      trace: result.trace,
      kbSources: result.kbSources || [],
      validationViolations: result.validationViolations || [],
      decisions: result.decisions || [],
      weatherWindow: result.weatherWindow || null,
      ablation: result.ablation || 'none',
      meta: result.meta
    })

    const autoReviewRequestId = maybeAutoReview(record, result)

    recordBusinessCall({
      kind: 'diagnose',
      ok: true,
      latencyMs: Date.now() - startedAt,
      model: metrics.lastModel || getConfigSummary().visionModel,
      degraded: Boolean(result.meta?.usedFallback),
      note: '多模态诊断链路',
      demo: resolveRecordSource(req, req.body?.source) !== 'live' || currentUser(req)?.isReviewer === true
    })
    res.json({ ...result, recordId: record.id, autoReviewRequestId })
  } catch (err) {
    console.error('[POST /api/diagnose]', err)
    recordBusinessCall({
      kind: 'diagnose',
      ok: false,
      latencyMs: Date.now() - startedAt,
      model: metrics.lastModel || '',
      note: err.code || 'INTERNAL_ERROR',
      demo: currentUser(req)?.isReviewer === true
    })
    const isImageRejection = errCodeIsImageRejection(err.code)
    const status = err.code === 'DIAGNOSIS_UNAVAILABLE' ? 503 : isImageRejection ? 422 : 500
    res.status(status).json({
      error: err.message || '诊断服务异常',
      code: err.code || 'INTERNAL_ERROR',
      hint:
        err.code === 'DIAGNOSIS_UNAVAILABLE'
          ? '请检查 .env 中的 AI 配置，或补充更详细的症状描述'
          : undefined
    })
  }
})

// ==================== AI 工具集成：气象 + Function Calling ====================

// 天气工具直查（前端天气卡片使用）
const weatherCache = new Map()
app.get('/api/weather', async (req, res) => {
  const { region, cropId } = req.query
  if (!region) return res.status(400).json({ error: '缺少 region 参数' })
  const key = `${region}|${cropId || ''}`
  const hit = weatherCache.get(key)
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return res.json(hit.data)
  try {
    const data = await getWeatherForecast(String(region), cropId || null)
    weatherCache.set(key, { at: Date.now(), data })
    res.json(data)
  } catch (e) {
    res.status(500).json({ error: '天气查询失败' })
  }
})

/**
 * 个性化预防建议（报告 6.2 尾段）
 * 因子：海拔 / 季节物候 / 连续降雨 / 湿度温度 + 真实气象 + 本地知识库预防措施。
 * 全部为确定性规则，每条建议带触发因子与来源，不做区域疫情评级、不生成药剂剂量。
 */
app.get('/api/prevention', async (req, res) => {
  const region = String(req.query.region || '文山市')
  const cropId = req.query.cropId ? String(req.query.cropId) : ''
  const province = provinceOf(region) || ''
  const cityIds = CITY_CROPS[region] || []
  const provIds = CITY_CROPS_PROVINCE[province] || []
  const crop = pickCropForRegion(cropId, cityIds, provIds)
  const key = `${region}|${crop?.id || ''}`
  try {
    let weather = weatherCache.get(key)
    if (!weather || Date.now() - weather.at >= 10 * 60 * 1000) {
      weather = { at: Date.now(), data: await getWeatherForecast(region, crop?.id || null) }
      weatherCache.set(key, weather)
    }
    const data = buildPreventionAdvice({
      crop,
      region,
      altitude: req.query.altitude ? String(req.query.altitude) : '',
      weather: weather.data
    })
    res.json(data)
  } catch (e) {
    console.warn('[prevention] 生成失败:', e.message)
    res.status(500).json({ error: '预防建议生成失败，请稍后重试' })
  }
})

// Function Calling 咨询：模型自主决定调用天气/农药工具后作答
app.post('/api/advisory', async (req, res) => {
  const { question, cropId, region } = req.body || {}
  if (!question || !String(question).trim()) return res.status(400).json({ error: '请输入问题' })

  const kb = resolveKbContext(String(question), cropId || null, 3)

  if (!isConfigured()) {
    // 降级：本地直接执行工具 + 知识库组装
    const weather = await getWeatherForecast(region || '文山', cropId)
    const d0 = weather.days[0]
    const answer = [
      `**${weather.region}天气与农事参考**`,
      ``,
      `今天${d0.cond}，${d0.tempLow}~${d0.tempHigh}℃，空气湿度 ${d0.humidity}%，降水概率 ${d0.rainProb}%。`,
      ``,
      `**病害风险**：${weather.riskLevel === 'high' ? '高风险' : weather.riskLevel === 'medium' ? '中风险' : '低风险'}（峰值指数 ${weather.riskPeak}）。`,
      `${weather.cropNote}`,
      ``,
      kb.hits.length
        ? `**知识库建议**：${kb.hits[0].disease.treatment.slice(0, 2).join('；')}`
        : `如需具体病害防治方案，请补充作物与症状描述。`,
        ``,
        `⚠️ 本回答由本地工具 + 知识库生成（AI 未配置时的降级模式）。`
    ].join('\n')
    return res.json({
      answer,
      toolTraces: [{ tool: 'get_weather_forecast', args: { region, cropId }, summary: `${weather.region}：${d0.cond} 风险${weather.riskLevel}` }],
      sources: kb.hits.slice(0, 3).map((h) => ({ name: h.disease.name, score: h.scoreNormalized })),
      usedFallback: true
    })
  }

  try {
    const system = [
      '你是云南山地农作物的农事咨询助手。你可以调用以下工具获取实时信息：',
      '- get_weather_forecast(region, cropId)：查询未来 7 天天气与病害风险',
      '- lookup_pesticide_safety(cropId, chemical)：查询农药安全间隔期与禁忌',
      '回答规则：涉及天气/打药时机的问题必须先调用工具获取数据，再结合数据回答；',
      '回答简洁实用，面向农户，使用 Markdown；结尾加一行免责提示。'
    ].join('\n')
    const { content, toolTraces, rounds } = await runWithTools({
      chatFn: ({ messages, tools }) =>
        chatRaw({ messages, tools }).then((data) => ({
          raw: data,
          content: data?.choices?.[0]?.message?.content || ''
        })),
      system,
      user: `作物：${cropId ? CROP_NAME[cropId] || cropId : '未指定'}；区域：${region || '云南文山'}\n问题：${question}\n\n相关知识库参考：\n${kb.context.slice(0, 1200)}`
    })
    res.json({ answer: content || '未能生成回答，请稍后重试', toolTraces, rounds, usedFallback: false })
  } catch (err) {
    console.warn('[POST /api/advisory]', err.message)
    res.status(503).json({ error: 'AI 服务暂不可用', code: err.code || 'AI_ERROR' })
  }
})

// ==================== 流式问答（SSE，打字机效果） ====================

app.post('/api/qa/stream', async (req, res) => {
  const { question, cropId, region, customCrop } = req.body || {}
  if (!question || !String(question).trim()) {
    return res.status(400).json({ error: '请输入问题' })
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  })

  const send = (event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }

  // 业务链路记账：一次问答对应一条真实增量，供系统状态页核对
  const startedAt = Date.now()
  const finishQa = (ok, degraded, note = '') =>
    recordBusinessCall({
      kind: 'qa',
      ok,
      latencyMs: Date.now() - startedAt,
      model: metrics.lastModel || getConfigSummary().textModel,
      degraded,
      note,
      demo: currentUser(req)?.isReviewer === true
    })

  const kb = filterValidHits(resolveKbContext(String(question), cropId || null), cropId || null)
  const sources = toCiteSources(kb)

  // 先推送检索来源，让用户在等待时就能看到"系统在做什么"
  send('sources', { sources })

  let answer = ''
  let usedFallback = false
  let noHit = false

  // 空召回兜底：知识库无有效片段时禁止交给大模型自由生成（防幻觉编造植保知识）
  if (!kb.hits.length) {
    noHit = true
    answer = NO_HIT_ANSWER
    for (let i = 0; i < answer.length; i += 3) {
      send('delta', { delta: answer.slice(i, i + 3) })
      await new Promise((r) => setTimeout(r, 18))
    }
    // 兜底问答同样归档（我的种植档案 - 历史问答记录可追溯）
    const askerNoHit = store.getUserByToken(extractToken(req))
    const savedNoHit = store.saveConsultation({
      question: String(question),
      answer,
      cropId: cropId || null,
      usedFallback: true,
      noHit: true,
      userId: askerNoHit?.id ?? null,
      userName: askerNoHit ? askerNoHit.nickname || askerNoHit.account : '游客',
      sources: []
    })
    send('done', { usedFallback: true, noHit: true, consultationId: savedNoHit.id, length: answer.length })
    finishQa(true, true, '知识库无有效命中，已拦截幻觉')
    res.end()
    return
  }

  if (isConfigured()) {
    try {
      // 支持自定义作物名：知识库未收录的作物也能咨询
      const cropName = customCrop || (cropId ? CROP_NAME[cropId] : '')
      const { system, user } = buildQAPrompt({
        question: String(question),
        context: kb.context,
        cropName,
        history: []
      })
      // 短语帧合并：模型逐字小包先缓冲到 8 字或标点再发一帧，减少无意义的 SSE 帧数，节奏更自然
      let frame = ''
      const flushFrame = () => {
        if (!frame) return
        send('delta', { delta: frame })
        frame = ''
      }
      await chatStream({
        system,
        user,
        temperature: 0.4,
        maxTokens: 900,
        onDelta: (delta) => {
          answer += delta
          frame += delta
          if (frame.length >= 8 || /[，。！？；、：\n]/.test(delta)) flushFrame()
        }
      })
      flushFrame()
    } catch (err) {
      console.warn('[POST /api/qa/stream] 流式调用失败，降级知识库直出:', err.message)
    }
  }

  // 降级：模拟打字机输出知识库直出答案
  if (!answer) {
    usedFallback = true
    if (kb.hits.length) {
      const d = kb.hits[0].disease
      answer = [
        `根据知识库资料，最相近的是「${d.name}」。`,
        ``,
        `**典型症状**：${d.symptoms.slice(0, 2).join('；')}`,
        ``,
        `**防治建议**：${d.treatment.slice(0, 3).join('；')}`,
        ``,
        `⚠️ ${d.safetyNote}`
      ].join('\n')
    } else {
      answer =
        '抱歉，知识库中暂未检索到与您问题匹配的内容。建议补充作物名称与具体症状描述，或咨询当地农技站获取现场指导。'
    }
    // 以 30ms/段 的节奏模拟流式，保证降级时前端体验一致
    for (let i = 0; i < answer.length; i += 3) {
      send('delta', { delta: answer.slice(i, i + 3) })
      await new Promise((r) => setTimeout(r, 18))
    }
  }

  // 提问人（登录用户则问答记录归档到个人名下，供"历史问答记录"查询）
  const asker = store.getUserByToken(extractToken(req))

  const saved = store.saveConsultation({
    question: String(question),
    answer,
    cropId: cropId || null,
    usedFallback,
    noHit,
    userId: asker?.id ?? null,
    userName: asker ? asker.nickname || asker.account : '游客',
    sources: kb.hits.map((h) => ({ name: h.disease.name, score: h.scoreNormalized }))
  })

  // 农户登录状态下提问 → 实时推送到专家端消息中心
  try {
    if (asker) {
      store.notifyExpertsAsk({
        user: asker,
        question,
        cropName: cropId ? CROP_NAME[cropId] || '' : '',
        region: region || ''
      })
    }
  } catch (err) {
    console.warn('[qa/stream] 专家通知失败:', err.message)
  }

  send('done', { usedFallback, noHit, consultationId: saved.id, length: answer.length })
  finishQa(true, usedFallback, usedFallback ? '知识库直出（降级）' : 'RAG + 流式生成')
  res.end()
})

// ==================== RAG 知识库问答（非流式，兼容保留） ====================

app.post('/api/qa', async (req, res) => {
  const { question, cropId, history, customCrop } = req.body || {}
  if (!question || !String(question).trim()) {
    return res.status(400).json({ error: '请输入问题' })
  }

  const startedAt = Date.now()
  const finishQa = (ok, degraded, note = '') =>
    recordBusinessCall({
      kind: 'qa',
      ok,
      latencyMs: Date.now() - startedAt,
      model: metrics.lastModel || getConfigSummary().textModel,
      degraded,
      note,
      demo: currentUser(req)?.isReviewer === true
    })

  const kb = filterValidHits(resolveKbContext(question, cropId || null), cropId || null)

  // 空召回兜底：不调用大模型，直接返回固定文案（防幻觉）
  if (!kb.hits.length) {
    const askerNoHit = store.getUserByToken(extractToken(req))
    const savedNoHit = store.saveConsultation({
      question,
      answer: NO_HIT_ANSWER,
      cropId: cropId || null,
      usedFallback: true,
      noHit: true,
      userId: askerNoHit?.id ?? null,
      userName: askerNoHit ? askerNoHit.nickname || askerNoHit.account : '游客',
      sources: []
    })
    finishQa(true, true, '知识库无有效命中，已拦截幻觉')
    return res.json({ answer: NO_HIT_ANSWER, sources: [], usedFallback: true, noHit: true, consultationId: savedNoHit.id })
  }

  // 支持自定义作物名（知识库未收录的作物也能咨询，AI 结合通用植保知识作答）
  const cropName = customCrop || (cropId ? CROP_NAME[cropId] : '')
  const { system, user } = buildQAPrompt({
    question,
    context: kb.context,
    cropName,
    history
  })

  let answer = ''
  let usedFallback = false

  if (isConfigured()) {
    try {
      const r = await chatText({ system, user, temperature: 0.4, maxTokens: 900 })
      answer = r.content.trim()
    } catch (err) {
      console.warn('[POST /api/qa] 模型调用失败，使用知识库直出:', err.message)
    }
  }

  // 降级：直接返回最相关知识库条目摘要
  if (!answer) {
    usedFallback = true
    if (kb.hits.length) {
      const d = kb.hits[0].disease
      answer = [
        `根据知识库资料，最相近的是「${d.name}」。`,
        ``,
        `**典型症状**：${d.symptoms.slice(0, 2).join('；')}`,
        ``,
        `**防治建议**：${d.treatment.slice(0, 3).join('；')}`,
        ``,
        `⚠️ ${d.safetyNote}`
      ].join('\n')
    } else {
      answer =
        '抱歉，知识库中暂未检索到与您问题匹配的内容。建议补充作物名称与具体症状描述，或咨询当地农技站获取现场指导。'
    }
  }

  const askerQa = store.getUserByToken(extractToken(req))

  const saved = store.saveConsultation({
    question,
    answer,
    cropId: cropId || null,
    usedFallback,
    userId: askerQa?.id ?? null,
    userName: askerQa ? askerQa.nickname || askerQa.account : '游客',
    sources: kb.hits.map((h) => ({ name: h.disease.name, score: h.scoreNormalized }))
  })

  // 非流式提问同样推送到专家端
  try {
    if (askerQa) {
      store.notifyExpertsAsk({
        user: askerQa,
        question,
        cropName: cropId ? CROP_NAME[cropId] || '' : '',
        region: ''
      })
    }
  } catch (err) {
    console.warn('[qa] 专家通知失败:', err.message)
  }

  finishQa(true, usedFallback, usedFallback ? '知识库直出（降级）' : 'RAG + 文本生成')
  res.json({
    answer,
    sources: toCiteSources(kb),
    usedFallback,
    consultationId: saved.id
  })
})

app.get('/api/qa/history', (req, res) => {
  res.json({ items: store.listConsultations(Number(req.query.limit) || 20) })
})

/** 当前登录用户的历史问答记录（我的种植档案 - 📖历史问答记录） */
app.get('/api/qa/history/mine', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  res.json({ items: store.listConsultationsByUser(user.id, 50) })
})

// ==================== 向专家提问 / 人工复核 ====================

/**
 * 专家公开目录 DTO（响应白名单）：只返回展示字段，
 * 绝不把 account / phone / email / wechatId 下发给任何已登录农户。
 */
/** 内置演示专家 ID 集合：明确标注"演示专家"，不冒充真实机构/人员 */
const DEMO_EXPERT_IDS = new Set(store.EXPERT_SEEDS.map((e) => e.id))
const publicExpert = (e) => ({
  id: e.id,
  nickname: e.nickname,
  avatar: e.avatar || '',
  title: e.title || '农技专家',
  organization: e.organization || e.org || '云岭农诊专家服务团（演示）',
  specialty: e.specialty || [],
  region: e.region || '',
  verified: e.verified !== false,
  // 未完成认证与授权的账号一律标「演示专家」，与 organization 里的（演示）口径保持一致
  isDemoExpert: DEMO_EXPERT_IDS.has(e.id) || e.isDemo === true || e.isCertified !== true || /演示/.test(String(e.organization || e.org || '')),
  role: 'expert'
})

/** 测试/临时/评审体验账号不进入公开目录，避免评委被当成可咨询专家 */
const isTestExpert = (e) => {
  const name = String(e.nickname || e.account || '')
  return e.isTest === true || e.isDemo === true || e.isReviewer === true ||
    /测试|临时|边界|评审|test|demo|临时专家/i.test(name)
}

/** 专家团队列表：按作物与地区计算匹配度排序 */
app.get('/api/experts', (req, res) => {
  const { cropId, region } = req.query
  const experts = store.listExperts().filter((e) => !isTestExpert(e))
  const cropName = cropId ? CROPS.find((c) => c.id === cropId)?.name || CROP_NAME[cropId] || String(cropId) : ''
  const items = experts
    .map((e) => {
      let match = 0
      const hitCrop = cropName && (e.specialty || []).some((s) => cropName.includes(s) || s.includes(cropName))
      const hitRegion = region && e.region && (e.region.includes(region) || region.includes(e.region))
      if (hitCrop) match += 2
      if (hitRegion) match += 1
      return { ...publicExpert(e), match, hitCrop, hitRegion }
    })
    .sort((a, b) => b.match - a.match)
    .filter((e, i, arr) => arr.findIndex((x) => x.nickname === e.nickname) === i)
  res.json({ items })
})

/** 农户向指定专家发起咨询（写入咨询单并推送专家端消息） */
app.post('/api/consult', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  const { expertId, cropId, region, question } = req.body || {}
  if (!expertId || !question || !String(question).trim()) {
    return res.status(400).json({ error: '请选择专家并填写问题' })
  }
  const expert = store.findUserById(Number(expertId))
  if (!expert || expert.role !== 'expert') return res.status(404).json({ error: '专家不存在' })

  const c = store.saveConsult({
    userId: user.id,
    userName: user.nickname || user.account,
    expertId: expert.id,
    cropId: cropId || null,
    region: region || '',
    question: String(question).trim().slice(0, 500)
  })

  const cropName = cropId ? CROP_NAME[cropId] || '' : ''
  const prefix = [cropName, region].filter(Boolean).join(' · ')
  store.createMessage({
    userId: expert.id,
    from: 'user',
    fromId: user.id,
    fromName: user.nickname || user.account,
    title: `${user.nickname || user.account} 向您咨询`,
    content: `${prefix ? `【${prefix}】` : ''}${String(question).trim()}`
  })

  res.json({ ok: true, consultId: c.id, expert: publicExpert(expert) })
})

/** 专家：收到的咨询列表 */
app.get('/api/consults', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  if (user.role !== 'expert') return res.status(403).json({ error: '仅专家可查看' })
  res.json({ items: store.listConsults({ expertId: user.id }) })
})

/** 专家：回复完成咨询（状态置 done） */
// 删除一条农户咨询（管理端清理）
app.delete('/api/consults/:id', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  if (user.role !== 'expert') return res.status(403).json({ error: '仅专家可操作' })
  const ok = store.deleteConsult(req.params.id)
  if (!ok) return res.status(404).json({ error: '咨询不存在' })
  res.json({ ok: true })
})

app.patch('/api/consults/:id', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  if (user.role !== 'expert') return res.status(403).json({ error: '仅专家可操作' })
  const reply = String(req.body?.reply || '').trim().slice(0, 600)
  if (!reply) return res.status(400).json({ error: '请填写回复内容' })
  // 判断必须在 update 之前：listConsults 返回缓存对象引用，update 后会被同一对象改写
  const before = store.listConsults().find((x) => x.id === Number(req.params.id))
  const isNewReply = before?.status !== 'done' || before?.reply !== reply
  const c = store.updateConsult(req.params.id, {
    status: 'done',
    reply,
    expertId: user.id,
    expertName: user.nickname || user.account,
    completedAt: new Date().toISOString()
  })
  if (!c) return res.status(404).json({ error: '咨询单不存在' })
  // 回复同步推送到农户消息中心，并带上原问题，让农户能关联到当初的提问
  if (isNewReply) {
    store.createMessage({
      userId: c.userId,
      from: 'expert',
      fromId: user.id,
      fromName: user.nickname || user.account,
      title: `${user.nickname || user.account} 回复了您的咨询`,
      content: `您的问题「${String(c.question || '').slice(0, 60)}」已收到回复：${reply}`,
      consultId: c.id
    })
  }
  res.json({ ok: true, item: c })
})

/** 农户：对诊断记录发起人工复核（创建复核工单，推送给全部专家） */
app.post('/api/review-requests', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  const { recordId, cropId, region, question, image, aiDisease, aiConfidence, compareImage } = req.body || {}
  if (!recordId) return res.status(400).json({ error: '缺少诊断记录' })
  // 复诊对比路径：必须确实存在该用户的复诊照片，避免客户端伪造对比证据
  const followUps = store.listFollowUps({ recordId, userId: user.id })
  const validCompare = typeof compareImage === 'string' && compareImage.length <= 900000
    ? (followUps.find((f) => f.image === compareImage)?.image || '')
    : ''
  const r = store.saveReviewRequest({
    userId: user.id,
    userName: user.nickname || user.account,
    recordId: Number(recordId),
    cropId: cropId || null,
    region: region || '',
    question: String(question || '').trim().slice(0, 300),
    // 工单核心字段：上传图片（压缩 dataURL）、AI 初诊病害、AI 置信度
    image: typeof image === 'string' && image.length <= 900000 ? image : '',
    compareImage: validCompare,
    aiDisease: String(aiDisease || '').slice(0, 60),
    aiConfidence: Number.isFinite(Number(aiConfidence)) ? Number(aiConfidence) : null
  })

  const cropName = cropId ? CROP_NAME[cropId] || '作物' : '作物'
  store.listExpertIds().forEach((id) => {
    store.createMessage({
      userId: id,
      from: 'user',
      fromId: user.id,
      fromName: user.nickname || user.account,
      title: `人工复核请求：${cropName}诊断`,
      content: `农户 ${user.nickname || user.account} 对诊断记录 #${recordId} 申请人工复核。${r.question ? `补充说明：${r.question}` : ''}`
    })
  })
  res.json({ ok: true, requestId: r.id })
})

/** 农户：我的复核工单记录（种植档案-专家复核记录页使用） */
app.get('/api/review-requests/mine', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  res.json({ items: store.listReviewRequests({ userId: user.id }) })
})

/** 专家：复核请求队列（待复核的全部队列 + 本人已复核的记录） */
app.get('/api/review-requests', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  if (user.role !== 'expert') return res.status(403).json({ error: '仅专家可查看' })
  const items = store
    .listReviewRequests()
    .filter((r) => r.status === 'pending' || r.expertId === user.id)
  res.json({ items })
})

/**
 * 病斑圈选标注：坐标按图片宽高归一化到 0~1，服务端白名单裁剪，
 * 只保留有限数值与短 id，避免越界坐标、脚本注入与超大 payload。
 */
const sanitizeAnnotations = (input) => {
  if (!Array.isArray(input)) return []
  return input.slice(0, 8).map((b) => {
    const vals = [b?.x, b?.y, b?.w, b?.h].map((v) => (Number.isFinite(Number(v)) ? Number(v) : null))
    if (vals.some((v) => v === null)) return null
    const x = Math.min(1, Math.max(0, vals[0]))
    const y = Math.min(1, Math.max(0, vals[1]))
    const w = Math.min(1 - x, Math.max(0, vals[2]))
    const h = Math.min(1 - y, Math.max(0, vals[3]))
    if (w < 0.005 || h < 0.005) return null
    return {
      id: String(b?.id || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40),
      x: +x.toFixed(4), y: +y.toFixed(4), w: +w.toFixed(4), h: +h.toFixed(4)
    }
  }).filter(Boolean)
}

/** 专家：处理复核工单（确认诊断 / 驳回 + 纠正标签 + 圈选病斑）→ 沉淀带审核标记案例 */
app.patch('/api/review-requests/:id', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  if (user.role !== 'expert') return res.status(403).json({ error: '仅专家可操作' })
  const { opinion, decision, finalDisease, annotations } = req.body || {}
  if (!opinion || !String(opinion).trim()) return res.status(400).json({ error: '请填写复核意见' })
  const isReject = decision === 'reject'
  const finalText = isReject
    ? '样本质量差，建议重新拍照'
    : String(finalDisease || '').trim()
  if (!isReject && !finalText) return res.status(400).json({ error: '请选择最终确诊病害' })
  const boxes = isReject ? [] : sanitizeAnnotations(annotations)
  const before = store.listReviewRequests().find((x) => x.id === Number(req.params.id))
  const aiText = String(before?.aiDisease || '').trim()
  const labelCorrected = !isReject && !!aiText && aiText !== finalText
  const now = new Date().toISOString()
  const r = store.updateReviewRequest(req.params.id, {
    status: 'done',
    outcome: isReject ? 'rejected' : 'confirmed',
    opinion: String(opinion).trim().slice(0, 600),
    finalDisease: finalText.slice(0, 60),
    annotations: boxes,
    labelCorrected,
    reviewedAt: now,
    expertId: user.id,
    expertName: user.nickname || '专家',
    completedAt: now
  })
  if (!r) return res.status(404).json({ error: '复核请求不存在' })

  // 结构化纠错沉淀：只在「确认诊断」时生成带审核标记的案例；驳回不入库
  if (!isReject) {
    const verified = store.saveVerifiedCase({
      reviewRequestId: r.id,
      recordId: r.recordId,
      userId: r.userId,
      userName: r.userName,
      cropId: r.cropId || null,
      cropName: r.cropId ? (CROP_NAME[r.cropId] || '') : '',
      region: r.region || '',
      image: r.image || '',
      compareImage: r.compareImage || '',
      aiDisease: aiText,
      finalDisease: finalText,
      annotations: boxes,
      labelCorrected,
      opinion: String(opinion).trim().slice(0, 600),
      expertId: user.id,
      expertName: user.nickname || '专家'
    })
    r.verifiedCaseId = verified.id
    store.updateReviewRequest(r.id, { verifiedCaseId: verified.id })
  }

  const annotationText = boxes.length
    ? `\n专家已在您的原图上圈选 ${boxes.length} 处病斑（编号与复核意见对应）`
    : ''
  const correctText = labelCorrected ? `\n标签已由专家纠正：${aiText || '—'} → ${finalText}` : ''
  store.createMessage({
    userId: r.userId,
    from: 'expert',
    fromId: user.id,
    fromName: user.nickname || '专家',
    title: '您提交的病害复核工单已处理完成',
    content: `复核专家已处理您的工单（AI 初诊：${r.aiDisease || '—'}）。\n复核意见：${String(opinion).trim()}\n最终诊断结论：${finalText}${correctText}${annotationText}`
  })
  res.json({ ok: true, item: r })
})

/** 带审核标记的复核案例：专家看全部，农户只看自己的，响应走白名单 DTO */
app.get('/api/verified-cases', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  const role = effectiveRole(user)
  const scope = role === 'user' || role === 'guest' ? { userId: user.id } : {}
  const items = store.listVerifiedCases(scope).map((c) => ({
    id: c.id,
    reviewRequestId: c.reviewRequestId,
    recordId: c.recordId,
    cropName: c.cropName || '',
    region: c.region || '',
    aiDisease: c.aiDisease || '',
    finalDisease: c.finalDisease || '',
    labelCorrected: !!c.labelCorrected,
    annotations: c.annotations || [],
    image: c.image || '',
    compareImage: c.compareImage || '',
    expertName: c.expertName || '',
    opinion: c.opinion || '',
    reviewStatus: c.reviewStatus,
    source: c.source,
    createdAt: c.createdAt
  }))
  res.json({
    items,
    note: '审核标记仅表示经过人工复核，不代表模型评测金标准；案例不计入真实诊断统计。'
  })
})

// ==================== 复诊照片对比（7 天处置闭环的最后一环） ====================
const FOLLOWUP_CHANGE = { improved: '已好转', stable: '未见变化', worse: '加重了' }

/** 农户上传同一田块新照片，自评病斑变化；加重时可一键申请人工复核 */
app.post('/api/follow-ups', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  const { recordId, image, change, note } = req.body || {}
  const rec = store.getRecord(recordId)
  if (!rec) return res.status(404).json({ error: '诊断记录不存在' })
  if (String(rec.userId) !== String(user.id)) {
    return res.status(403).json({ error: '只能为自己的诊断记录添加复诊对比' })
  }
  if (!Object.prototype.hasOwnProperty.call(FOLLOWUP_CHANGE, String(change))) {
    return res.status(400).json({ error: '请选择病斑变化情况' })
  }
  if (typeof image !== 'string' || image.length > 900000 || !/^data:image\/(png|jpe?g|webp);base64,/.test(image)) {
    return res.status(400).json({ error: '请上传有效的复诊照片' })
  }
  const item = store.saveFollowUp({
    recordId: Number(recordId),
    userId: user.id,
    image,
    originalImage: rec.imageThumb || '',
    cropName: rec.cropName || '',
    diseaseName: rec.diagnosis?.results?.[0]?.name || '',
    change,
    changeText: FOLLOWUP_CHANGE[change],
    note: String(note || '').trim().slice(0, 200)
  })
  // 状态连续：复诊完成自动把 D7 标记完成，避免处置计划与实际农事脱节
  if (store.getCarePlan(recordId, user.id)) {
    store.updateCareDay(recordId, user.id, 7, {
      status: 'done',
      note: `复诊对比：${FOLLOWUP_CHANGE[change]}`
    })
  }
  res.json({ ok: true, item })
})

/** 农户：我的复诊对比记录（可按原诊断记录过滤） */
app.get('/api/follow-ups', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  const { recordId } = req.query
  const items = store
    .listFollowUps({ recordId: recordId ? String(recordId) : undefined, userId: user.id })
    .map((f) => ({
      id: f.id,
      recordId: f.recordId,
      image: f.image,
      originalImage: f.originalImage || '',
      cropName: f.cropName || '',
      diseaseName: f.diseaseName || '',
      change: f.change,
      changeText: f.changeText || '',
      note: f.note || '',
      createdAt: f.createdAt
    }))
  res.json({ items })
})

// ==================== 转归回流知识库（农户授权 → 专家审核 → 并入检索语料） ====================
/** 响应白名单 DTO：不下发图片 base64、账号等敏感字段 */
const publicOutcome = (x) => ({
  id: x.id,
  followUpId: x.followUpId,
  recordId: x.recordId,
  userId: x.userId,
  cropName: x.cropName || '',
  diseaseName: x.diseaseName || '',
  region: x.region || '',
  change: x.change,
  changeText: x.changeText || '',
  note: x.note || '',
  careStatus: x.careStatus || '',
  status: x.status,
  statusText: OUTCOME_STATUS_TEXT[x.status] || x.status,
  consentAt: x.consentAt || x.createdAt || '',
  reviewedAt: x.reviewedAt || '',
  reviewer: x.reviewer || '',
  reviewNote: x.reviewNote || '',
  entryId: x.entryId || '',
  createdAt: x.createdAt
})

/** 汇总 7 天处置计划执行状态，作为转归反馈的可核对事实 */
const careStatusText = (plan) => {
  if (!plan || !Array.isArray(plan.items)) return ''
  const c = { done: 0, delayed: 0, question: 0, pending: 0 }
  for (const d of plan.items) if (c[d.status] !== undefined) c[d.status]++
  return `7 天内已完成 ${c.done} 天、推迟 ${c.delayed} 天、有疑问 ${c.question} 天、未处理 ${c.pending} 天`
}

/** 农户显式授权：把一条复诊转归提交为候选，默认不入库 */
app.post('/api/outcome-feedback/consent', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  const { followUpId } = req.body || {}
  // 对象级归属校验：只能授权自己的复诊记录
  const f = store.listFollowUps({ userId: user.id }).find((x) => String(x.id) === String(followUpId))
  if (!f) return res.status(404).json({ error: '复诊记录不存在或不属于当前账号' })
  const rec = store.getRecord(f.recordId)
  const plan = store.getCarePlan(f.recordId, user.id)
  const { item, duplicated } = store.saveOutcomeFeedback({
    followUpId: f.id,
    recordId: f.recordId,
    userId: user.id,
    cropName: f.cropName || '',
    diseaseName: f.diseaseName || '',
    region: rec?.region || '',
    change: f.change,
    changeText: f.changeText || '',
    note: f.note || '',
    careStatus: careStatusText(plan),
    status: 'pending',
    consentAt: new Date().toISOString()
  })
  if (!duplicated) {
    // 通知专家审核（标题带 id 避免被系统公告去重规则合并）
    for (const id of store.listExpertIds().filter((x) => x !== store.REVIEWER_ID)) {
      store.createMessage({
        userId: id,
        from: 'system',
        fromName: '知识库回流',
        title: `转归反馈待审核 #${item.id}`,
        content: `${item.cropName} · ${item.diseaseName}：农户${item.changeText}，已授权用于知识库回流。请在「人工复核 - 转归回流」中审核；未审核前不进入知识库。`
      })
    }
  }
  res.json({ ok: true, item: publicOutcome(item), note: OUTCOME_NOTE })
})

/** 农户：我的授权回流记录 */
app.get('/api/outcome-feedback/mine', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  res.json({
    items: store.listOutcomeFeedback({ userId: user.id }).map(publicOutcome),
    note: OUTCOME_NOTE
  })
})

/** 专家/管理员：回流候选列表（ROLE_MATRIX 已做角色裁决） */
app.get('/api/outcome-feedback', (req, res) => {
  const status = ['pending', 'approved', 'rejected'].includes(String(req.query.status || ''))
    ? String(req.query.status)
    : 'pending'
  res.json({
    items: store.listOutcomeFeedback({ status }).map(publicOutcome),
    note: '审核标记只表示经过人工复核，不代表模型评测金标准；未审核候选不进入检索语料，也不计入真实诊断统计。'
  })
})

/** 专家/管理员：审核通过才并入检索语料并回填条目；驳回则不入库 */
app.post('/api/outcome-feedback/:id/review', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  const { decision, note } = req.body || {}
  if (!['approve', 'reject'].includes(String(decision))) {
    return res.status(400).json({ error: '请选择通过或驳回' })
  }
  const it = store.getOutcomeFeedback(req.params.id)
  if (!it) return res.status(404).json({ error: '回流候选不存在' })
  if (it.status !== 'pending') return res.status(409).json({ error: '该候选已审核，不能重复处理' })

  const reviewedAt = new Date().toISOString()
  const reviewer = user.nickname || user.account
  const reviewNote = String(note || '').trim().slice(0, 300)
  let registered = 0
  let patch = { reviewedAt, reviewer, reviewNote }

  if (decision === 'approve') {
    const approved = { ...it, ...patch, status: 'approved' }
    const entry = buildOutcomeEntry(approved)
    registered = registerCommunityDiseases([entry])
    patch = { ...patch, status: 'approved', entry, entryId: entry.id }
    console.info('[audit] 转归回流审核通过并入库', { id: it.id, by: reviewer, entryId: entry.id, registered })
  } else {
    patch = { ...patch, status: 'rejected' }
    console.info('[audit] 转归回流审核驳回', { id: it.id, by: reviewer })
  }

  const updated = store.updateOutcomeFeedback(it.id, patch)
  store.createMessage({
    userId: it.userId,
    from: 'system',
    fromName: '知识库回流',
    title: `转归反馈${decision === 'approve' ? '已通过审核' : '未通过审核'} #${it.id}`,
    content: decision === 'approve'
      ? `您授权的「${it.cropName}·${it.diseaseName}」处置转归已经 ${reviewer} 审核并并入检索语料，标注为经审核的处置转归反馈；不代表诊断准确率或评测金标准。${reviewNote ? '审核意见：' + reviewNote : ''}`
      : `您授权的处置转归未通过审核，未并入知识库。${reviewNote ? '原因：' + reviewNote : '可补充复诊照片与备注后重新授权。'}`
  })
  res.json({ ok: true, item: publicOutcome(updated), registered })
})

/** 专家：删除复核工单（仅本人已处理的工单可删，队列清理用） */
app.delete('/api/review-requests/:id', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  if (user.role !== 'expert') return res.status(403).json({ error: '仅专家可操作' })
  const target = store.listReviewRequests().find((x) => x.id === Number(req.params.id))
  if (!target) return res.status(404).json({ error: '复核请求不存在' })
  if (target.status !== 'pending' && target.expertId !== user.id) {
    return res.status(403).json({ error: '只能删除自己已复核的工单' })
  }
  store.deleteReviewRequest(req.params.id)
  res.json({ ok: true })
})

// ==================== 病害样本共建（农户提交 → 专家审核 → 并入知识库） ====================

/**
 * 审核通过 → 由样本生成知识库社区条目：
 * 作物为系统已知作物时挂到该作物名下（图谱按作物可见），
 * 手动输入的新作物挂在 community 名下（图谱"社区共建"区块展示）。
 */
const buildCommunityEntry = (s) => {
  // 从农户描述中粗提症状关键词：按标点切分，保留 2–8 字短语
  const keywords = String(s.description || '')
    .split(/[，。；、,.;\s]+/)
    .map((x) => x.trim())
    .filter((x) => x.length >= 2 && x.length <= 8)
    .slice(0, 4)
  return {
    id: `cm-${s.id}`,
    cropId: s.cropId || 'community',
    name: s.diseaseName || `${s.cropName}疑似新病害`,
    alias: '',
    type: s.diseaseType || '社区共建样本',
    severity: 'medium',
    pathogen: '待专业鉴定',
    symptomKeywords: keywords.length ? keywords : [s.cropName || '共建样本'],
    symptoms: [String(s.description || '').slice(0, 400)],
    causes: [],
    treatment: s.treatment
      ? [String(s.treatment).slice(0, 300)]
      : ['防治方案待专家补充，可参考相近病害或咨询当地农技站'],
    prevention: [],
    safetyNote: '本条目由农户共建样本经专家审核后收录，防治措施仅供参考。',
    references: [`农户共建样本 #${s.id}（${s.userName} 提交 · ${s.reviewer || '专家'} 审核）`],
    community: true,
    sampleImages: (s.images || []).slice(0, 3)
  }
}

/** 服务器启动时把历史已通过的社区条目重新注册进检索器（重启不丢共建数据） */
let communityRegistered = 0
try {
  communityRegistered = registerCommunityDiseases([
    ...store.listApprovedDiseaseSamples().map((s) => s.entry),
    ...store.listAiKbEntries().flatMap((e) => e.diseases || []),
    ...store.listApprovedOutcomeFeedback().map((x) => x.entry)
  ])
  if (communityRegistered) console.log(`[kb] 已并入 ${communityRegistered} 条社区共建/AI 补全病害条目`)
} catch (e) {
  console.warn('[kb] 社区条目注册失败:', e.message)
}

/** 州市农情档案并入检索语料（独立池，不改变病害诊断 RAG 的既有排序） */
let agronomyRegistered = 0
try {
  agronomyRegistered = registerAgronomyDocs(buildAgronomyDocs())
  console.log(`[kb] 已并入 ${agronomyRegistered} 份州市农情文档（${AGRONOMY_VERSION}）`)
} catch (e) {
  console.warn('[kb] 农情文档注册失败:', e.message)
}

/** 农户提交病害样本（1–3 张图片 + 描述）→ 生成待审核记录并通知全部专家 */
app.post('/api/samples', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  const { cropId, cropName, description, images, altitude, weather, region } = req.body || {}

  const crop = cropId ? CROPS.find((c) => c.id === cropId) : null
  const name = String(cropName || (crop ? crop.name : '')).trim()
  if (!name) return res.status(400).json({ error: '请选择或填写作物名称' })
  if (!description || String(description).trim().length < 8) {
    return res.status(400).json({ error: '请填写作物病害现象描述（至少 8 个字）' })
  }
  if (!Array.isArray(images) || images.length < 1 || images.length > 3) {
    return res.status(400).json({ error: '请上传 1–3 张病害样本图片' })
  }
  if (images.some((img) => typeof img !== 'string' || !img.startsWith('data:image/'))) {
    return res.status(400).json({ error: '图片格式不正确' })
  }
  if (images.some((img) => img.length > 1_200_000)) {
    return res.status(413).json({ error: '单张图片过大，请压缩后重新上传' })
  }

  const s = store.createDiseaseSample({
    userId: user.id,
    userName: user.nickname || user.account,
    cropId: crop ? crop.id : '',
    cropName: name,
    description: String(description).trim().slice(0, 500),
    images,
    altitude: String(altitude || '').trim().slice(0, 60),
    weather: String(weather || '').trim().slice(0, 60),
    region: String(region || '').trim().slice(0, 30)
  })

  // 通知全部专家进入审核待办
  try {
    store.listExpertIds().forEach((id) => {
      store.createMessage({
        userId: id,
        from: 'user',
        fromId: user.id,
        fromName: user.nickname || user.account,
        title: `共建样本待审核：${name}`,
        content: `农户 ${user.nickname || user.account} 提交了 ${name} 病害样本：${String(description).slice(0, 120)}。请前往【作物审核】进行核验。`
      })
    })
  } catch (e) {
    console.warn('[samples] 专家通知失败:', e.message)
  }

  res.json({ ok: true, sampleId: s.id })
})

/** 农户：我提交的共建样本（档案页状态展示） */
app.get('/api/samples/mine', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  res.json(store.listDiseaseSamples({ userId: user.id }))
})

/** 公开：已审核通过的社区共建条目（病害图谱"社区共建"区块） */
app.get('/api/samples/approved', (req, res) => {
  res.json({
    items: store
      .listApprovedDiseaseSamples()
      .map((s) => ({ ...s.entry, approvedAt: s.reviewedAt, submitter: s.userName }))
  })
})

/** 专家：样本审核队列 */
app.get('/api/samples', (req, res) => {
  const user = requireExpert(req, res)
  if (!user) return
  res.json(store.listDiseaseSamples({ status: req.query.status, limit: 200 }))
})

/** 专家审核：通过（必填确诊病害名 → 入库） / 驳回（必填理由 → 通知农户修改） */
app.patch('/api/samples/:id', (req, res) => {
  const user = requireExpert(req, res)
  if (!user) return
  const { status, note, diseaseName, diseaseType, treatment } = req.body || {}
  const s = store.getDiseaseSample(req.params.id)
  if (!s) return res.status(404).json({ error: '样本不存在' })
  if (s.status !== 'pending') return res.status(409).json({ error: '该样本已审核过' })

  if (status === 'approved') {
    const dName = String(diseaseName || '').trim()
    if (!dName) return res.status(400).json({ error: '请填写确诊病害名称' })
    const patch = {
      status: 'approved',
      note: String(note || '').trim().slice(0, 300),
      reviewer: user.nickname || '专家',
      reviewedAt: new Date().toISOString(),
      diseaseName: dName.slice(0, 40),
      diseaseType: String(diseaseType || '').trim().slice(0, 20) || '社区共建样本',
      treatment: String(treatment || '').trim().slice(0, 300)
    }
    patch.entry = buildCommunityEntry({ ...s, ...patch })
    const updated = store.updateDiseaseSample(s.id, patch)
    // 即时并入检索语料：RAG 问答与 /api/kb/search 立即可检索到
    registerCommunityDiseases([updated.entry])
    store.createMessage({
      userId: s.userId,
      from: 'expert',
      fromId: user.id,
      fromName: user.nickname || '专家',
      title: '共建样本审核通过 🎉',
      content: `您提交的「${s.cropName}」病害样本已通过审核，确诊为「${dName}」，已收录进本地病害图谱知识库。感谢共建！`
    })
    return res.json({ ok: true, item: updated, entryId: updated.entry.id })
  }

  if (status === 'rejected') {
    const reason = String(note || '').trim()
    if (!reason) return res.status(400).json({ error: '请填写驳回理由' })
    const updated = store.updateDiseaseSample(s.id, {
      status: 'rejected',
      note: reason.slice(0, 300),
      reviewer: user.nickname || '专家',
      reviewedAt: new Date().toISOString()
    })
    // 驳回 → 按固定模板推送消息通知农户
    store.createMessage({
      userId: s.userId,
      from: 'expert',
      fromId: user.id,
      fromName: user.nickname || '专家',
      title: '共建样本审核结果通知',
      content: `你提交的共建样本已被驳回，原因：${reason.slice(0, 200)}，请修改后重新提交`
    })
    return res.json({ ok: true, item: updated })
  }

  res.status(400).json({ error: '审核状态不合法' })
})

// ==================== 用户认证 ====================

/**
 * 从请求解析登录令牌：只接受请求头，令牌不再进入 URL。
 * 优先级：x-token 自定义头 > Authorization 头
 * 注意：托管平台网关会向 Authorization 注入平台自身的 JWT，
 * 因此必须优先使用自有通道，Authorization 仅作最后兼容。
 * 早期版本支持 ?token= 兜底，但 URL 令牌会进入网关日志/浏览器历史/排错截图，
 * 现已移除；如需令牌轮换，请在服务端 SESSION_SECRET 与会话层处理。
 */
const extractToken = (req) => {
  return (
    req.headers['x-token'] ||
    (req.headers.authorization || '').replace(/^Bearer\s+/i, '') ||
    ''
  )
}

const currentUser = (req) => store.getUserByToken(extractToken(req))

const requireUser = (req, res) => {
  const user = currentUser(req)
  if (!user) {
    res.status(401).json({ error: '请先登录' })
    return null
  }
  return user
}

/** 专家专属接口守卫 */
const requireExpert = (req, res) => {
  const user = requireUser(req, res)
  if (!user) return null
  if (effectiveRole(user) === 'user') {
    res.status(403).json({ error: '该操作需要专家权限' })
    return null
  }
  return user
}

// 注册（支持手机号 / 邮箱 / 微信号注册）
app.post('/api/auth/register', (req, res) => {
  const { account, password, nickname, method, role, title, specialty, region } = req.body || {}
  if (!account || String(account).trim().length < 5) {
    return res.status(400).json({ error: '账号格式不正确（至少 5 位）' })
  }
  if (!password || String(password).length < 6) {
    return res.status(400).json({ error: '密码至少 6 位' })
  }
  const a = String(account).trim().toLowerCase()
  const extra = {}
  if (method === 'email' || a.includes('@')) extra.email = a
  else if (method === 'wechat') extra.wechatId = a
  else extra.phone = a
  try {
    const isExpert = role === 'expert'
    const user = store.createUser({
      account: a,
      password,
      nickname,
      role: isExpert ? 'expert' : 'user',
      title: isExpert ? title : '',
      specialty: isExpert ? specialty : [],
      region: isExpert ? region : '',
      ...extra
    })
    const token = store.createSession(user.id)
    res.json({ ok: true, token, user: store.publicUser(user) })
  } catch (e) {
    res.status(409).json({ error: e.message })
  }
})

// 登录：统一账号（手机号 / 邮箱 / 微信号）+ 密码
app.post('/api/auth/login', (req, res) => {
  const { account, password, method } = req.body || {}
  if (!account || !password) return res.status(400).json({ error: '请输入账号与密码' })
  const user = store.findUserByAccount(account)
  if (!user || !store.verifyPassword(user, password)) {
    return res.status(401).json({ error: '账号或密码错误' })
  }
  const token = store.createSession(user.id)
  res.json({ ok: true, token, user: store.publicUser(user) })
})

// 知识库统计（登录页动态渲染用；请求失败时前端展示兜底文案）
app.get('/api/kb/stats', (req, res) => {
  res.json({
    ok: true,
    crops: CROPS.length,
    diseases: DISEASES.length,
    /** 全部为经核验条目；待审定数如实为 0（未审扩充包已整体移除） */
    verifiedDiseases: VERIFIED_DISEASES.length,
    pendingReviewDiseases: DISEASES.length - VERIFIED_DISEASES.length,
    docs: getDocCount(),
    pesticides: PESTICIDE_SAFETY.length,
    /** 州市级农情档案与可检索文档，覆盖全部白名单州市 */
    regions: getAgronomyDocCount(),
    agronomyDocs: getAgronomyDocCount(),
    agronomyVersion: AGRONOMY_VERSION
  })
})

// ==================== AI 动态补全：知识库没有的作物由大模型生成病害知识并入库 ====================

/** 专家：AI 生成指定作物的常见病害知识（2–3 条），生成后即时并入检索语料与图谱 */
app.post('/api/kb/ai-expand', async (req, res) => {
  const expert = requireExpert(req, res)
  if (!expert) return
  const { cropName } = req.body || {}
  const name = String(cropName || '').trim()
  if (!name || name.length < 2) return res.status(400).json({ error: '请填写作物名称' })
  if (!isConfigured()) return res.status(503).json({ error: 'AI 服务未配置' })
  // 已有同名知识库作物（含别名）时拒绝重复生成
  const exists = CROPS.some((c) => c.name === name || (c.alias || '').includes(name) || name.includes(c.name))
  if (exists) return res.status(409).json({ error: '该作物已在知识库中，无需补全' })

  const system =
    '你是资深植物病理学专家。为山地农业病虫害诊断知识库生成指定作物的常见病害条目。' +
    '只输出 JSON，不要任何解释。结构：{"crop":{"emoji":"(单个emoji)","tagline":"一句话定位(20字内)","altitude":"适宜海拔区间","season":"种植/采收期","regions":["适合的省名"],"intro":"作物简介(60字内)","keyPoints":["栽培要点3条"]},"diseases":[{"name":"病害名","alias":"别名","type":"真菌病害|细菌病害|病毒病害|生理性病害","severity":"high|medium|low","pathogen":"病原或成因","symptomKeywords":["检索关键词5个"],"symptoms":["症状4条"],"causes":["诱因3条"],"treatment":["防治3条"],"prevention":["预防3条"],"safetyNote":"一句话安全提示"}]}。' +
    '生成 2 条该作物最常见、最有诊断价值的病害，内容专业准确、可操作。'
  const user = `作物名称：${name}。请生成 JSON。`

  try {
    const r = await chatText({ system, user, temperature: 0.3, jsonMode: true, maxTokens: 2500 })
    const data = extractJSON(r.content)
    if (!data || !Array.isArray(data.diseases) || !data.diseases.length) {
      return res.status(502).json({ error: 'AI 返回内容无法解析，请重试' })
    }
    const ts = Date.now()
    const crop = data.crop || {}
    const diseases = data.diseases.slice(0, 4).map((d, i) => ({
      id: `ai-${ts}-${i + 1}`,
      cropId: 'community',
      cropNameAI: name,
      name: String(d.name || `${name}病害${i + 1}`).slice(0, 40),
      alias: String(d.alias || '').slice(0, 40),
      type: String(d.type || '真菌病害').slice(0, 20),
      severity: ['high', 'medium', 'low'].includes(d.severity) ? d.severity : 'medium',
      pathogen: String(d.pathogen || '待专业鉴定').slice(0, 80),
      symptomKeywords: (d.symptomKeywords || []).map((s) => String(s).slice(0, 20)).slice(0, 8),
      symptoms: (d.symptoms || []).map((s) => String(s).slice(0, 200)).slice(0, 6),
      causes: (d.causes || []).map((s) => String(s).slice(0, 200)).slice(0, 5),
      treatment: (d.treatment || []).map((s) => String(s).slice(0, 200)).slice(0, 5),
      prevention: (d.prevention || []).map((s) => String(s).slice(0, 200)).slice(0, 5),
      safetyNote: String(d.safetyNote || '').slice(0, 200),
      references: [`AI 大模型生成（${expert.nickname || '专家'} 发起）· 建议经专家复核后使用`],
      community: true,
      aiGenerated: true
    }))
    const saved = store.saveAiKbEntry({
      cropName: name,
      crop: {
        emoji: String(crop.emoji || '🌱').slice(0, 4),
        tagline: String(crop.tagline || '').slice(0, 40),
        altitude: String(crop.altitude || '').slice(0, 30),
        season: String(crop.season || '').slice(0, 40),
        regions: Array.isArray(crop.regions) ? crop.regions.slice(0, 10) : [],
        intro: String(crop.intro || '').slice(0, 120),
        keyPoints: (crop.keyPoints || []).map((s) => String(s).slice(0, 80)).slice(0, 4)
      },
      diseases
    })
    // 即时并入检索语料：图谱社区区块、RAG 问答与 /api/kb/search 立即可见
    registerCommunityDiseases(diseases)
    res.json({ ok: true, item: saved, count: diseases.length })
  } catch (e) {
    console.error('[kb/ai-expand] 生成失败:', e.message)
    res.status(502).json({ error: 'AI 生成失败：' + (e.message || '请稍后重试') })
  }
})

/** 专家：查看 AI 已补全条目 / 删除单条 */
app.get('/api/kb/ai-entries', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  if (user.role !== 'expert') return res.status(403).json({ error: '仅专家可查看' })
  res.json({ items: store.listAiKbEntries() })
})

app.delete('/api/kb/ai-entries/:id', (req, res) => {
  const expert = requireExpert(req, res)
  if (!expert) return
  const ok = store.deleteAiKbEntry(req.params.id)
  if (!ok) return res.status(404).json({ error: '条目不存在' })
  res.json({ ok: true })
})

// 演示账号一键登录：体验账号校验在服务端完成，前端不硬编码任何体验账号
app.post('/api/auth/demo', (req, res) => {
  const role = req.body?.role === 'expert' ? 'expert' : 'user'
  const account = role === 'expert' ? (process.env.DEMO_EXPERT_ACCOUNT || '13800000001') : (process.env.DEMO_USER_ACCOUNT || '13800000002')
  const password = process.env.DEMO_PASSWORD || 'demo123'
  const user = store.findUserByAccount(account)
  if (!user || !store.verifyPassword(user, password)) {
    return res.status(403).json({ error: '演示账号未初始化，请先运行数据初始化' })
  }
  const token = store.createSession(user.id)
  res.json({ ok: true, token, user: store.publicUser(user) })
})

/**
 * 评审专用账号一键登录（赛事材料清单 10）
 * - 无需手机号、无需注册、无需密码；口令可选，配置 REVIEW_ACCESS_CODE 后启用
 * - 账号与演示农户/专家分开，不污染演示档案；诊断记入 demo 口径，不影响真实统计
 * - role=expert 仅用于让评委打开农技站后台看闭环，破坏性运维仍由 admin 独占
 * - 不进入 /api/experts 公开目录，避免被当成可咨询的专家
 */
app.post('/api/auth/reviewer', (req, res) => {
  const expected = String(process.env.REVIEW_ACCESS_CODE || '').trim()
  if (expected && String(req.body?.code || '').trim() !== expected) {
    return res.status(401).json({ error: '评审口令不正确', codeRequired: true })
  }
  const reviewer = store.getReviewer()
  if (!reviewer) return res.status(503).json({ error: '评审账号未初始化，请重启服务或执行演示数据重置' })
  const token = store.createSession(reviewer.id)
  console.info('[auth] 评审专用账号登录', { at: new Date().toISOString() })
  res.json({
    ok: true,
    token,
    user: { ...store.publicUser(reviewer), canManage: false },
    note: '评审专用账号：可查看农户端主流程与专家后台；诊断记录归入演示口径，不计入真实样本统计。'
  })
})

// ==================== 多方式登录：验证码 / 快捷登录注册 / 模拟 OAuth ====================
const codeStore = new Map() // target -> { code, exp }

// ---- 邮件发送（SMTP）：配置 SMTP_HOST/USER/PASS 后自动启用真实发信 ----
let mailTransporter = null
;(async () => {
  try {
    if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
      const nodemailer = await import('nodemailer')
      mailTransporter = nodemailer.default.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT || 465),
        secure: String(process.env.SMTP_SECURE ?? 'true') === 'true',
        auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
        // 连接池 + 复用，缩短后续发信耗时
        pool: true,
        maxConnections: 2,
        maxMessages: 50,
        connectionTimeout: 15000,
        greetingTimeout: 12000,
        socketTimeout: 20000,
      })
      await mailTransporter.verify()
      console.log('[mail] SMTP 已配置并连接成功，验证码将通过邮件真实发送')
    } else {
      console.log('[mail] SMTP 未配置，验证码走演示回显模式')
    }
  } catch (e) {
    console.warn('[mail] SMTP 初始化失败，回退演示模式:', e.message)
    mailTransporter = null
  }
})()

async function sendMailCode(to, code) {
  const from = process.env.SMTP_FROM || process.env.SMTP_USER
  await mailTransporter.sendMail({
    from: `"云岭农诊" <${from}>`,
    to,
    subject: `【云岭农诊】登录验证码 ${code}`,
    text: `您的登录验证码为：${code}（5 分钟内有效）。如非本人操作，请忽略本邮件。—— 云岭农诊 · 山地特色经济作物病虫害多 Agent 诊断系统`,
    html: `<div style="max-width:520px;margin:0 auto;font-family:'PingFang SC','Microsoft YaHei',sans-serif;background:#f4f8f5;border-radius:12px;padding:28px 32px;">
      <h2 style="color:#1f7a4d;margin:0 0 6px;">🌱 云岭农诊</h2>
      <p style="color:#555;font-size:14px;margin:0 0 18px;">山地特色经济作物病虫害多 Agent 智能诊断系统</p>
      <p style="color:#333;font-size:15px;">您的登录验证码为：</p>
      <div style="font-size:32px;font-weight:700;letter-spacing:8px;color:#1f7a4d;background:#fff;border:1px dashed #9fd4b4;border-radius:10px;padding:14px 0;text-align:center;margin:0 0 14px;">${code}</div>
      <p style="color:#888;font-size:13px;">验证码 5 分钟内有效。如非本人操作，请忽略本邮件。</p>
    </div>`,
  })
}

// 发送验证码（邮箱走真实 SMTP；未配置 SMTP 或手机号短信时降级演示回显）
app.post('/api/auth/sms-code', async (req, res) => {
  const { target } = req.body || {}
  const t = String(target || '').trim().toLowerCase()
  const isPhone = /^1\d{10}$/.test(t)
  const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)
  if (!isPhone && !isEmail) {
    return res.status(400).json({ error: '请输入正确的手机号或邮箱' })
  }
  const code = String(Math.floor(100000 + Math.random() * 900000))
  codeStore.set(t, { code, exp: Date.now() + 5 * 60 * 1000 })

  // 邮箱 + 已配置 SMTP → 真实发送
  if (isEmail && mailTransporter) {
    try {
      await sendMailCode(t, code)
      return res.json({ ok: true, channel: 'email', sent: true, ttl: 300 })
    } catch (e) {
      console.error('[mail] 发送失败，降级演示回显:', e.message)
      return res.json({ ok: true, channel: 'email', sent: false, demoCode: code, ttl: 300 })
    }
  }

  // 手机号短信或未配置 SMTP：演示回显（接入短信服务商后替换）
  res.json({ ok: true, channel: isPhone ? 'sms' : 'email', sent: false, demoCode: code, ttl: 300 })
})

// 验证码快捷登录 / 注册（手机号 / 邮箱）
app.post('/api/auth/quick', (req, res) => {
  const { method, target, code, mode, nickname, role, title, specialty, region } = req.body || {}
  const t = String(target || '').trim().toLowerCase()
  const m = String(method || '')
  if (m !== 'phone' && m !== 'email') return res.status(400).json({ error: '登录方式不正确' })
  const rec = codeStore.get(t)
  if (!rec || rec.exp < Date.now()) return res.status(401).json({ error: '验证码已过期，请重新获取' })
  if (String(code || '').trim() !== rec.code) return res.status(401).json({ error: '验证码错误' })
  codeStore.delete(t)

  let user = store.findUserByAccount(t)
  const wantRegister = mode === 'register'
  // 邮箱验证码：未注册时自动建档（业界通行做法，降低注册门槛）
  const autoRegisterEmail = m === 'email'
  if (!user && wantRegister === false && !autoRegisterEmail) {
    return res.status(404).json({ error: '该账号尚未注册，请先注册' })
  }
  if (!user) {
    const isExpert = role === 'expert'
    try {
      user = store.createUser({
        account: t,
        password: `qc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        nickname:
          nickname ||
          (m === 'phone' ? `机友${t.slice(-4)}` : t.split('@')[0].slice(0, 12) || '新用户'),
        role: isExpert ? 'expert' : 'user',
        title: isExpert ? title : '',
        specialty: isExpert ? specialty : [],
        region: isExpert ? region : '',
        ...(m === 'email' ? { email: t } : { phone: t })
      })
    } catch (e) {
      return res.status(400).json({ error: e.message })
    }
  }
  const token = store.createSession(user.id)
  res.json({ ok: true, token, user: store.publicUser(user) })
})

// 忘记密码：验证码校验通过后重置密码（手机号 / 邮箱均可）
app.post('/api/auth/reset-password', (req, res) => {
  const { target, code, password } = req.body || {}
  const t = String(target || '').trim().toLowerCase()
  if (!t) return res.status(400).json({ error: '请输入注册时使用的手机号或邮箱' })
  const rec = codeStore.get(t)
  if (!rec || rec.exp < Date.now()) return res.status(401).json({ error: '验证码已过期，请重新获取' })
  if (String(code || '').trim() !== rec.code) return res.status(401).json({ error: '验证码错误' })
  const pwd = String(password || '')
  if (pwd.length < 6) return res.status(400).json({ error: '新密码至少 6 位' })
  const user = store.findUserByAccount(t)
  if (!user) return res.status(404).json({ error: '该账号尚未注册，请先注册' })
  codeStore.delete(t)
  store.updateUser(user.id, { password: pwd })
  res.json({ ok: true })
})

// 第三方授权登录（演示环境模拟扫码成功；接入真实开放平台后用 code 换 openid）
// ==================== 微信开放平台真实扫码登录（网站应用 snsapi_login） ====================
// 配置 .env：WECHAT_APP_ID / WECHAT_APP_SECRET / PUBLIC_BASE_URL 后自动启用；
// 未配置时 /api/auth/wechat/config 返回 enabled:false，前端降级为演示模拟。
// 每次请求时读取 process.env：支持运行时改 .env 后无需重启（也便于演示前临时填入）
const wxAppId = () => (process.env.WECHAT_APP_ID || '').trim()
const wxSecret = () => (process.env.WECHAT_APP_SECRET || '').trim()
const wxBase = () => (process.env.PUBLIC_BASE_URL || '').trim()
const wxReady = () => !!(wxAppId() && wxSecret() && wxBase())
const wechatStates = new Map() // state -> { exp }

app.get('/api/auth/wechat/config', (req, res) => {
  res.json({
    enabled: wxReady(),
    appId: wxAppId(),
    redirectUri: wxBase() ? `${wxBase().replace(/\/$/, '')}/api/auth/wechat/callback` : '',
    // 缺哪一项，前端提示里能精确告诉使用者
    missing: [
      !wxAppId() && 'WECHAT_APP_ID',
      !wxSecret() && 'WECHAT_APP_SECRET',
      !wxBase() && 'PUBLIC_BASE_URL'
    ].filter(Boolean)
  })
})

// 生成微信扫码地址（前端整页跳转或 iframe 嵌入均可）
app.get('/api/auth/wechat/qr', (req, res) => {
  const appId = wxAppId()
  const base = wxBase()
  if (!appId || !base) {
    return res.status(400).json({ error: '微信登录未配置（需 WECHAT_APP_ID / PUBLIC_BASE_URL）' })
  }
  const state = crypto.randomBytes(10).toString('hex')
  wechatStates.set(state, { exp: Date.now() + 5 * 60 * 1000 })
  const redirectUri = encodeURIComponent(`${base.replace(/\/$/, '')}/api/auth/wechat/callback`)
  const url =
    `https://open.weixin.qq.com/connect/qrconnect?appid=${appId}` +
    `&redirect_uri=${redirectUri}&response_type=code&scope=snsapi_login&state=${state}#wechat_redirect`
  res.json({ ok: true, url, state })
})

// 微信回调：code 换 access_token → 拉取用户信息 → 按openid绑定/建号 → 带token回前端
app.get('/api/auth/wechat/callback', async (req, res) => {
  const { code, state } = req.query
  const frontBase = (process.env.FRONT_BASE_URL || wxBase() || '').replace(/\/$/, '')
  const back = (err, token) => {
    if (!frontBase) return res.status(200).json({ err, token })
    const q = err ? `?oauth_error=${encodeURIComponent(err)}` : `?token=${token}`
    res.redirect(302, `${frontBase}/oauth/callback${q}`)
  }
  const appId = wxAppId()
  const secret = wxSecret()
  if (!appId || !secret) return back('未配置微信开放平台')
  if (!state || !wechatStates.has(state)) return back('state 已失效，请重新扫码')
  wechatStates.delete(state)
  if (!code) return back('微信授权未完成')
  try {
    // 1. code 换 token
    const tokRes = await fetch(
      `https://api.weixin.qq.com/sns/oauth2/access_token?appid=${appId}&secret=${secret}&code=${code}&grant_type=authorization_code`
    )
    const tok = await tokRes.json()
    if (tok.errcode) return back(`微信授权失败：${tok.errmsg || tok.errcode}`)
    // 2. 拉取用户信息（snsapi_login scope）
    const uiRes = await fetch(
      `https://api.weixin.qq.com/sns/userinfo?access_token=${tok.access_token}&openid=${tok.openid}`
    )
    const ui = await uiRes.json()
    if (ui.errcode) return back(`获取微信用户信息失败：${ui.errmsg || ui.errcode}`)
    // 3. 按 unionid/openid 绑定账号
    const openid = ui.unionid || ui.openid
    const account = `wx_${openid}`
    let user = store.findUserByAccount(account)
    if (!user) {
      user = store.createUser({
        account,
        password: `wechat_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        nickname: ui.nickname || '微信用户',
        role: 'user',
        wechatId: account
      })
    }
    const token = store.createSession(user.id)
    back(null, token)
  } catch (e) {
    back(`微信登录异常：${e.message}`)
  }
})

// ==================== 跨设备真实扫码登录（无需第三方平台，手机扫码确认即登录） ====================
import QRCode from 'qrcode'

const scanSessions = new Map() // ticket -> { status: pending|scanned|confirmed, token, exp, phone }

// 生成登录二维码（内容为站点 /scan-login?ticket=xxx，手机扫码打开确认页）
app.post('/api/auth/scan/qr', async (req, res) => {
  const ticket = crypto.randomBytes(12).toString('hex')
  scanSessions.set(ticket, { status: 'pending', token: null, exp: Date.now() + 5 * 60 * 1000, phone: '' })
  const base = (process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '')
  const url = `${base}/scan-login?ticket=${ticket}`
  try {
    const dataUrl = await QRCode.toDataURL(url, { width: 360, margin: 1, color: { dark: '#12331f' } })
    res.json({ ok: true, ticket, qrDataUrl: dataUrl, url, ttl: 300 })
  } catch (e) {
    res.status(500).json({ error: '二维码生成失败' })
  }
})

// 电脑端轮询扫码状态
app.get('/api/auth/scan/poll', (req, res) => {
  const s = scanSessions.get(String(req.query.ticket || ''))
  if (!s || s.exp < Date.now()) return res.json({ ok: true, status: 'expired' })
  res.json({ ok: true, status: s.status, token: s.token || undefined })
})

// 手机确认页：确认登录（绑定手机号，未注册自动建号）
app.post('/api/auth/scan/confirm', (req, res) => {
  const { ticket, phone, nickname } = req.body || {}
  const s = scanSessions.get(String(ticket || ''))
  if (!s || s.exp < Date.now()) return res.status(410).json({ error: '二维码已过期，请在电脑端刷新' })
  if (s.status === 'confirmed') return res.json({ ok: true, token: s.token })
  const p = String(phone || '').trim()
  if (!/^1\d{10}$/.test(p)) return res.status(400).json({ error: '请输入正确的手机号' })
  let user = store.findUserByAccount(p)
  if (!user) {
    try {
      user = store.createUser({
        account: p,
        password: `scan_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        nickname: String(nickname || '').trim() || `机友${p.slice(-4)}`,
        role: 'user',
        phone: p
      })
    } catch (e) {
      return res.status(400).json({ error: e.message })
    }
  }
  s.status = 'confirmed'
  s.token = store.createSession(user.id)
  s.phone = p
  res.json({ ok: true, token: s.token, user: store.publicUser(user) })
})

// 手机端打开确认页时标记「已扫码」
app.post('/api/auth/scan/touch', (req, res) => {
  const s = scanSessions.get(String(req.body?.ticket || ''))
  if (s && s.status === 'pending' && s.exp > Date.now()) s.status = 'scanned'
  res.json({ ok: true })
})

app.post('/api/auth/oauth', (req, res) => {
  const { provider, openid } = req.body || {}
  if (provider !== 'wechat' && provider !== 'alipay') {
    return res.status(400).json({ error: '不支持的登录方式' })
  }
  const oid = String(openid || '').trim() || `demo_${provider}_${Math.random().toString(36).slice(2, 10)}`
  const account = `${provider === 'wechat' ? 'wx' : 'ali'}_${oid}`
  let user = store.findUserByAccount(account)
  if (!user) {
    try {
      user = store.createUser({
        account,
        password: `oauth_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        nickname: provider === 'wechat' ? '微信用户' : '支付宝用户',
        role: 'user',
        ...(provider === 'wechat' ? { wechatId: account } : {})
      })
    } catch (e) {
      return res.status(400).json({ error: e.message })
    }
  }
  const token = store.createSession(user.id)
  res.json({ ok: true, token, user: store.publicUser(user) })
})

// 当前用户信息
app.get('/api/auth/me', (req, res) => {
  const user = currentUser(req)
  if (!user) return res.status(401).json({ error: '未登录' })
  // 权限标记由服务端裁决，前端只用来隐藏无权操作的入口
  res.json({ user: { ...store.publicUser(user), canManage: effectiveRole(user) === 'admin' } })
})

// 修改个人资料（含头像 base64 / 可选改密）
app.put('/api/auth/profile', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  const { nickname, avatar, region, phone, email, wechatId, password, title, specialty } = req.body || {}
  if (avatar && String(avatar).length > 1_600_000) {
    return res.status(413).json({ error: '头像过大，请更换图片后重试' })
  }
  const updated = store.updateUser(user.id, {
    ...(nickname !== undefined && { nickname: String(nickname).trim().slice(0, 20) || user.nickname }),
    ...(avatar !== undefined && { avatar }),
    ...(region !== undefined && { region }),
    ...(phone !== undefined && { phone: String(phone).trim() }),
    ...(email !== undefined && { email: String(email).trim() }),
    ...(title !== undefined && { title: String(title).trim().slice(0, 20) }),
    ...(specialty !== undefined && {
      specialty: Array.isArray(specialty)
        ? specialty.map((x) => String(x).trim().slice(0, 12)).filter(Boolean).slice(0, 8)
        : []
    }),
    ...(wechatId !== undefined && { wechatId: String(wechatId).trim() }),
    ...(password && { password: String(password) })
  })
  res.json({ ok: true, user: updated })
})

// 退出登录
app.post('/api/auth/logout', (req, res) => {
  store.destroySession(extractToken(req))
  res.json({ ok: true })
})

// 注销账号（危险操作：同步删除其消息与会话）
app.delete('/api/auth/account', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  const ok = store.deleteUser(user.id)
  res.json({ ok, message: '账号已注销，相关数据已删除' })
})

// ==================== 站内消息 ====================

// 我的消息（含全员公告）
app.get('/api/messages', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  res.json({
    ...store.listMessages({ userId: user.id }),
    unread: store.unreadCount(user.id)
  })
})

// 全部已读
app.post('/api/messages/read-all', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  const n = store.markAllRead(user.id)
  res.json({ ok: true, marked: n, unread: 0 })
})

// 清理消息：可带 { ids: [...] } 只删所选，不带则全部清空
app.delete('/api/messages', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  const n = store.clearMessages(user.id, req.body?.ids)
  res.json({ ok: true, removed: n, unread: store.unreadCount(user.id) })
})

app.post('/api/messages/:id/read', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  store.markMessageRead(req.params.id, user.id)
  res.json({ ok: true, unread: store.unreadCount(user.id) })
})

// 专家已发送消息列表（管理后台「消息通知」）
app.get('/api/messages/sent', (req, res) => {
  const expert = requireExpert(req, res)
  if (!expert) return
  res.json(store.listSentMessages())
})

// 删除一条已发送消息（演示消息清理：专家/评审可用，仍限于 from=expert 的消息）
app.delete('/api/messages/sent/:id', (req, res) => {
  const expert = requireExpert(req, res)
  if (!expert) return
  const ok = store.deleteSentMessage(req.params.id)
  if (!ok) return res.status(404).json({ error: '消息不存在' })
  console.info('[audit] 演示消息清理', {
    role: effectiveRole(expert), account: expert.account, id: req.params.id,
    reviewer: expert.isReviewer === true, at: new Date().toISOString()
  })
  res.json({ ok: true })
})

// 专家发送消息（可指定用户或全员公告）
app.post('/api/messages', (req, res) => {
  const expert = requireExpert(req, res)
  if (!expert) return
  const { userId, title, content } = req.body || {}
  if (!title || !content) return res.status(400).json({ error: '请填写标题与内容' })
  // 全员公告属于高影响操作：仅管理员可发布，演示专家只能回复单个农户
  if ((userId === 'all' || !userId) && effectiveRole(expert) !== 'admin') {
    return res.status(403).json({ error: '演示专家账号为只读，全员公告仅管理员可发布' })
  }
  const item = store.createMessage({
    userId: userId === 'all' || !userId ? 'all' : Number(userId),
    from: expert.role,
    fromName: expert.nickname,
    title: String(title).slice(0, 40),
    content: String(content).slice(0, 500)
  })
  res.json({ ok: true, item })
})

// ==================== 检索调试接口（体现 RAG 可观测性） ====================
app.get('/api/retrieve', (req, res) => {
  const { q, cropId, topK } = req.query
  if (!q) return res.status(400).json({ error: '缺少 q 参数' })
  const hits = retrieve(q, { cropId: cropId || null, topK: Number(topK) || 5 })
  res.json({
    query: q,
    hits: hits.map((h) => ({
      id: h.id,
      name: h.disease.name,
      crop: CROP_NAME[h.cropId],
      score: h.score,
      normalized: h.scoreNormalized,
      keywords: h.disease.symptomKeywords
    }))
  })
})

// ==================== 诊断记录 ====================

// 诊断记录一律做对象级归属校验：农户令牌只能读/改自己的记录，
// 专家/管理员查询走审计日志；游客仅能按本机生成的高熵 u_ 标识查询。
app.get('/api/records', (req, res) => {
  const { cropId, limit, offset, userId, days, region } = req.query
  const user = currentUser(req)
  const role = effectiveRole(user)
  let owner = userId || undefined
  if (user && (role === 'user' || role === 'guest')) {
    owner = String(user.id) // 强制归属，忽略客户端传入的 userId
  } else if (!user) {
    // 游客只能按本机生成的高熵游客 ID 查询
    if (!/^u_[a-z0-9]{6,24}$/.test(String(owner || ''))) {
      return res.status(403).json({ error: '请先登录或提供本机游客标识' })
    }
  } else {
    console.info('[audit] 专家/管理员查询诊断记录', { role, account: user.account, owner: owner || 'all' })
  }
  res.json(
    store.listRecords({
      cropId: cropId || undefined,
      limit: Number(limit) || 30,
      offset: Number(offset) || 0,
      userId: owner,
      days: Number(days) || undefined,
      region: region || undefined
    })
  )
})

app.get('/api/records/:id', (req, res) => {
  const r = store.getRecord(req.params.id)
  if (!r) return res.status(404).json({ error: '记录不存在' })
  const user = currentUser(req)
  const role = effectiveRole(user)
  if (role === 'user' || role === 'guest') {
    const own = user ? String(r.userId) === String(user.id) : /^u_[a-z0-9]{6,24}$/.test(String(r.userId || ''))
    if (!own) return res.status(403).json({ error: '无权查看他人诊断档案' })
  } else {
    console.info('[audit] 专家/管理员读取记录详情', { role, account: user?.account, recordId: r.id })
  }
  res.json(r)
})

app.patch('/api/records/:id', (req, res) => {
  const r = store.getRecord(req.params.id)
  if (!r) return res.status(404).json({ error: '记录不存在' })
  const user = currentUser(req)
  const role = effectiveRole(user)
  if (role === 'user' || role === 'guest') {
    const own = user ? String(r.userId) === String(user.id) : /^u_[a-z0-9]{6,24}$/.test(String(r.userId || ''))
    if (!own) return res.status(403).json({ error: '无权修改他人诊断档案' })
    // 随访反馈只允许改结果反馈相关字段，避免篡改诊断结论
    const allowed = ['recovery', 'followUp', 'feedback', 'note', 'status']
    const patch = Object.fromEntries(Object.entries(req.body || {}).filter(([k]) => allowed.includes(k)))
    const updated = store.updateRecord(req.params.id, patch)
    return res.json(updated)
  }
  const updated = store.updateRecord(req.params.id, req.body || {})
  res.json(updated)
})

app.delete('/api/records/:id', (req, res) => {
  const r = store.getRecord(req.params.id)
  if (!r) return res.status(404).json({ error: '记录不存在' })
  const user = currentUser(req)
  const role = effectiveRole(user)
  if (role === 'user' || role === 'guest') {
    const own = user ? String(r.userId) === String(user.id) : /^u_[a-z0-9]{6,24}$/.test(String(r.userId || ''))
    if (!own) return res.status(403).json({ error: '无权删除他人诊断档案' })
  } else {
    console.info('[audit] 专家/管理员删除记录', { role, account: user?.account, recordId: r.id })
  }
  const ok = store.deleteRecord(req.params.id)
  res.json({ ok: true, removed: ok })
})

// 一键清空全部诊断记录（管理后台）
app.delete('/api/records', (req, res) => {
  const user = requireExpert(req, res)
  if (!user) return
  const removed = store.clearRecords()
  res.json({ ok: true, removed })
})

// ==================== 统计与预警 ====================

/**
 * 时间窗参数统一钳制：非有限值、非正数、超上限一律回退默认值。
 * getStats 会按 days 逐日构造 trend，若不设上界，days=1e309 / 999999999999 会撑爆内存并返回 500。
 */
const parseDays = (raw, fallback = 30, max = 365) => {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return fallback
  return Math.min(max, Math.floor(n))
}

app.get('/api/stats', (req, res) => {
  const days = parseDays(req.query.days, 30)
  const cropId = req.query.cropId || undefined
  const region = req.query.region || undefined
  // 统计口径白名单：默认真实口径（live），all 才把演示/示例数据一并计入，
  // simulation 为服务端预警/复盘使用的模拟演练口径。未知值不再静默降级为 live，避免契约含糊。
  const scopeRaw = String(req.query.scope || 'live')
  const scope = ['live', 'all', 'simulation'].includes(scopeRaw) ? scopeRaw : ''
  if (!scope) return res.status(400).json({ error: 'scope 仅支持 live / all / simulation' })
  // 第三轮复评 P1-3：breakdown 由 store 在最终记录集上分组得到，保证与 KPI 合计严格可加
  const stats = store.getStats({ days, cropId, region, scope })
  res.json({ ...stats, cropNames: CROP_NAME })
})

// ==================== 云南农情地图 ====================
/**
 * 16 州市分层注记数据。诊断量只取 live 口径的真实记录；
 * 颜色只表示诊断量，不表示风险等级；样本不足时前端统一显示「监测中」。
 */
const YUNNAN_CITIES = [
  { geoName: '昆明市', short: '昆明市', center: [102.712251, 25.040609], aliases: ['昆明'] },
  { geoName: '曲靖市', short: '曲靖市', center: [103.797851, 25.501557], aliases: ['曲靖'] },
  { geoName: '玉溪市', short: '玉溪市', center: [102.543907, 24.350461], aliases: ['玉溪'] },
  { geoName: '保山市', short: '保山市', center: [99.167133, 25.111802], aliases: ['保山'] },
  { geoName: '昭通市', short: '昭通市', center: [103.717216, 27.336999], aliases: ['昭通'] },
  { geoName: '丽江市', short: '丽江市', center: [100.233026, 26.872108], aliases: ['丽江'] },
  { geoName: '普洱市', short: '普洱市', center: [100.972344, 22.777321], aliases: ['普洱'] },
  { geoName: '临沧市', short: '临沧市', center: [100.08697, 23.886567], aliases: ['临沧'] },
  { geoName: '楚雄彝族自治州', short: '楚雄州', center: [101.546046, 25.041988], aliases: ['楚雄'] },
  { geoName: '红河哈尼族彝族自治州', short: '红河州', center: [103.384182, 23.366775], aliases: ['红河'] },
  { geoName: '文山壮族苗族自治州', short: '文山州', center: [104.24401, 23.36951], aliases: ['文山', '文山市'] },
  { geoName: '西双版纳傣族自治州', short: '西双版纳州', center: [100.797941, 22.001724], aliases: ['西双版纳', '景洪市'] },
  { geoName: '大理白族自治州', short: '大理白族自治州', center: [100.225668, 25.589449], aliases: ['大理', '大理市'] },
  { geoName: '德宏傣族景颇族自治州', short: '德宏州', center: [98.578363, 24.436694], aliases: ['德宏'] },
  { geoName: '怒江傈僳族自治州', short: '怒江州', center: [98.854304, 25.850949], aliases: ['怒江'] },
  { geoName: '迪庆藏族自治州', short: '迪庆州', center: [99.706463, 27.826853], aliases: ['迪庆'] }
]

app.get('/api/farm-map', (req, res) => {
  const stats = store.getStats({ days: 30, scope: 'live' })
  const regions = Array.isArray(stats.regions) ? stats.regions : []
  const countOf = (city) =>
    regions.reduce((sum, r) => {
      const name = String(r.name || '')
      const hit = city.aliases.some((a) => name.includes(a)) || name.includes(city.short)
      return hit ? sum + Number(r.count || 0) : sum
    }, 0)
  // 主推产区做分层注记；当前物候按「北京时间月份 + 知识库栽培季节」确定性给出，
// 只作栽培参考，不冒充实时田间观测，也不参与风险评级。
const KEY_REGION_NAMES = ['文山壮族苗族自治州', '红河哈尼族彝族自治州', '普洱市', '昭通市']
const PHENO_TEXT = [
  '越冬清园与整地', '早春备耕', '春播育苗', '春管旺长',
  '夏管与雨前防控', '雨季病害高发', '秋前田管', '采收与晾晒',
  '秋收入仓', '秋冬管理', '越冬防护', '冬藏与来年备耕'
]
const bjMonth = new Date(Date.now() + 8 * 3600 * 1000).getUTCMonth() + 1
const cities = YUNNAN_CITIES.map((c) => {
    const ids = CITY_CROPS[c.short] || CITY_CROPS[c.aliases.find((a) => CITY_CROPS[a])] || []
    const crops = ids.map((id) => CROP_NAME[id]).filter(Boolean)
    const top = CROPS.find((x) => x.id === ids[0])
    return {
      geoName: c.geoName,
      short: c.short,
      center: c.center,
      cropIds: ids.slice(0, 5),
      crops: crops.slice(0, 4),
      season: top?.season || '',
      phenology: `${bjMonth} 月 · ${PHENO_TEXT[bjMonth - 1]}`,
      keyRegion: KEY_REGION_NAMES.includes(c.geoName),
      diagnosisCount: countOf(c)
    }
  })
  res.json({
    cities,
    /** 全平台地区诊断量分布：跨省行政区划图按同名地区着色，不再只用于定位 */
    regions,
    /** 有诊断量地区的农情摘要：跨省地图 tooltip 展示代表作物与知识库条目 */
    regionCards: regions.map((r) => {
      const p = getRegionalProfile(r.name)
      return p ? {
        name: r.name, count: r.count, crops: p.crops.slice(0, 3),
        bandLabel: p.bandLabel, kbEntries: p.kbEntries, phenology: p.phenology
      } : { name: r.name, count: r.count, crops: [], bandLabel: '', kbEntries: 0, phenology: '' }
    }),
    total: stats.total,
    days: 30,
    updatedAt: new Date().toISOString(),
    agronomyVersion: AGRONOMY_VERSION,
    source: '诊断量来自真实诊断记录（live 口径）；主栽作物来自本地州市作物白名单与知识库',
    note: '颜色仅表示诊断量，不表示风险等级；样本不足的产区显示「监测中」'
  })
})

/**
 * 地区农情档案：把知识库（作物/病害/农药安全/物候/农时）与真实诊断量组装成一份详情数据。
 * 云南 16 州市与跨省行政区划图共用同一接口，消除「知识库未收录」空态；
 * 诊断量实时取 live 口径统计，口径分层回退情况如实写进 scopeNote，不伪造当地疫情。
 */
app.get('/api/regional-profile', (req, res) => {
  const region = String(req.query.region || '').trim()
  const profile = getRegionalProfile(region)
  if (!profile) return res.status(404).json({ error: '该地区暂无农情档案' })
  const globalStats = store.getStats({ days: 30, scope: 'live' })
  const exactCount = (globalStats.regions || [])
    .filter((r) => normAgronomyRegion(r.name) === normAgronomyRegion(region))
    .reduce((sum, r) => sum + Number(r.count || 0), 0)
  const stats = store.getStats({ days: 30, scope: 'live', region })
  const sameProvinceCount = (stats.regions || [])
    .filter((r) => provinceOf(r.name) === profile.province)
    .reduce((sum, r) => sum + Number(r.count || 0), 0)
  const scopeNote = exactCount >= store.REGION_MIN_SAMPLES
    ? `近 30 天精确统计 ${region} 的 live 口径诊断`
    : exactCount > 0
      ? `该州市样本不足 ${store.REGION_MIN_SAMPLES} 条，按${profile.province || '同省'}产区合并统计（其中 ${region} 自身 ${exactCount} 条）`
      : `该州市近 30 天暂无诊断记录，按${profile.province || '同省'}产区回退统计`

  res.json({
    ...profile,
    diagnosisCount: stats.total,
    exactCount,
    sameProvinceCount,
    scopeNote,
    topDiseases: (stats.topDiseases || []).slice(0, 5),
    days: 30,
    updatedAt: new Date().toISOString(),
    source: '诊断量来自演示库内置业务模拟病例（模拟演练口径，非田间实时上报），知识库字段来自本地作物/病害/农药安全资料',
    demoNotice: '诊断量为演示环境内置样例，不代表当地真实疫情；物候与农时为分气候带的通用栽培参考，不是实时田间观测'
  })
})

// ==================== 区域预警：确定性规则引擎 ====================
/**
 * 等级完全由后端固定版本规则引擎计算，LLM 不决定等级、也不随机润色。
 * 同一份证据快照 → 同一结论；首页与专家后台调用同一接口，天然一致。
 * 示例病叶 / 演示种子 / 游客数据一律排除，避免把演示数据当真实疫情信号。
 */
const ALERT_RULE_VERSION = '2026.12-r1'
const ALERT_MIN_TOTAL = 20   // 允许评级的最低总诊断量
const ALERT_MIN_CASES = 5    // 单一病害最低病例数
const ALERT_COOLDOWN_MS = 24 * 3600 * 1000
const ALERT_CACHE_MS = 60 * 1000
let alertCache = { at: 0, key: '', data: null }

const computeAlert = (stats, days, region) => {
  // 第三轮复评 P0-3：模拟演练样本与真实上报严格分层，措辞由口径驱动，绝不混称
  const simulated = Boolean(stats.simulated)
  const sampleLabel = simulated ? '模拟演练样本' : '真实上报诊断'
  const sourceLabel = simulated
    ? '演示库内置业务模拟病例（模拟演练模式，非田间实时上报）'
    : '真实诊断记录（已排除示例/演示数据）'
  const sampleNote = simulated
    ? '模拟演练模式：样本来自演示库内置业务模拟病例（批次 2026.12-realcase-r1），非田间实时上报、不计入真实业务统计；预警规则与正式运行一致，结论仅用于演示规则触发，不代表真实疫情。'
    : '样本来自经授权的真实上报诊断，示例病叶与演示数据已按口径排除。'
  const total = Number(stats.total) || 0
  const escalatedRate = Number(stats.escalatedRate) || 0
  const top = stats.topDiseases[0] || null
  const cases = top ? top.count : 0
  const share = total ? cases / total : 0
  const scope = region || '全平台'
  const rated = total >= ALERT_MIN_TOTAL && cases >= ALERT_MIN_CASES
  // 样本不足时不计算占比：避免「1 例 = 100%」制造虚假紧迫感
  const sharePct = rated ? Number((share * 100).toFixed(1)) : 0

  const evidence = {
    total,
    days,
    cases,
    sharePct,
    escalatedRate,
    topDisease: top?.name || '无',
    region: scope,
    demoExcluded: stats.demoCount || 0,
    ruleVersion: ALERT_RULE_VERSION,
    source: sourceLabel,
    simulated,
    /** 口径透明：说明样本来源，不把演示库样例说成田间实时上报 */
    sampleNote,
    updatedAt: new Date().toISOString()
  }

  const baseStats = {
    total, days, escalatedRate, region: scope,
    rated, cases, sharePct, demoExcluded: stats.demoCount || 0,
    ruleVersion: ALERT_RULE_VERSION, source: evidence.source, simulated, sampleNote, updatedAt: evidence.updatedAt
  }

  if (!rated) {
    return {
      level: 'green',
      rated: false,
      headline: '持续监测中 · 样本积累阶段',
      analysis: `近 ${days} 天「${scope}」累计${sampleLabel} ${total} 次，单一病害最多 ${cases} 例。当前处于数据积累阶段，暂不发布分级预警；当总诊断达到 ${ALERT_MIN_TOTAL} 次且单一病害达到 ${ALERT_MIN_CASES} 例后，系统将自动评级并给出判定依据。示例病叶与演示数据不计入统计，避免 1 条样本被解读为「占比 100%」，模拟演练结论不代表真实疫情，仅用于验证规则触发。`,
      actions: [
        '继续保持田间巡查，发现异常可拍照诊断',
        '诊断样本积累到阈值后，系统会自动给出分级结论',
        '低把握度或疑难病例可申请专家人工复核'
      ],
      stats: baseStats,
      evidence
    }
  }

  // 确定性阈值：病例占比 + 转人工率 + 绝对病例数，不依赖任何生成式输出
  let level = 'green'
  if (share >= 0.5 && cases >= 10 && escalatedRate >= 30) level = 'red'
  else if (share >= 0.35 && cases >= 8) level = 'orange'
  else if (share >= 0.2 && cases >= 5) level = 'yellow'

  const levelLabel = { red: '红色预警', orange: '橙色预警', yellow: '黄色关注', green: '状态平稳' }[level]
  const headline = level === 'green'
    ? '当前区域病虫害发生平稳'
    : `${top.name}样本中占比 ${sharePct}%，${level === 'red' ? '需重点关注' : '建议加强监测'}`

  return {
    level,
    rated: true,
    headline,
    analysis: `近 ${days} 天「${scope}」共 ${total} 次${sampleLabel}，其中「${top.name}」${cases} 例，样本中占比 ${sharePct}%（注：这是病例构成比，不是诊断置信度或检索相关度）；转人工复核率 ${escalatedRate}%。判定规则 ${ALERT_RULE_VERSION}，同区域同病害同等级合并更新并设 24 小时冷却期。`,
    actions: [
      `针对「${top.name}」开展田间核查，重点覆盖${stats.regions[0]?.name || '高发区域'}`,
      '雨季前完成排水沟疏通，降低根腐类病害风险',
      '对已转人工的病例回访，验证诊断与处置效果'
    ],
    stats: baseStats,
    evidence
  }
}

app.get('/api/alerts', (req, res) => {
  const days = parseDays(req.query.days, 14)
  const region = String(req.query.region || '')
  const key = `${days}:${region}`
  if (alertCache.data && alertCache.key === key && Date.now() - alertCache.at < ALERT_CACHE_MS) {
    return res.json(alertCache.data)
  }
  // 演示环境显式使用模拟演练口径：真实上报不足阈值时仍可演示规则，但不会把模拟样本说成真实诊断
  const stats = store.getStats({ days, region, scope: 'simulation' })
  const payload = { ...computeAlert(stats, days, region), scope: region, mode: stats.simulated ? 'simulation' : 'live' }
  alertCache = { at: Date.now(), key, data: payload }
  res.json(payload)
})

// 一键推送预警公告：仅管理员、带人工确认前的冷却去重与依据记录
app.post('/api/alerts/publish', (req, res) => {
  const user = currentUser(req)
  if (!user || effectiveRole(user) !== 'admin') {
    return res.status(403).json({ error: '预警公告仅管理员可发布，演示专家账号为只读' })
  }
  const { title, content } = req.body || {}
  if (!title || !String(title).trim()) return res.status(400).json({ error: '请填写预警标题' })
  const finalTitle = `区域预警：${String(title).trim().slice(0, 60)}`

  // 同区域同病害同等级去重：冷却期内相同标题不再重复推送，合并为一次
  const recent = store.findRecentSystemMessage(finalTitle, ALERT_COOLDOWN_MS)
  if (recent) {
    return res.json({
      ok: true,
      deduped: true,
      messageId: recent.id,
      message: '同一预警已在 24 小时冷却期内发布，本次未重复推送'
    })
  }

  const msg = store.broadcastAlert({
    title: finalTitle,
    content: `【依据】规则 ${ALERT_RULE_VERSION} · 真实诊断统计（已排除示例数据）\n${String(content || '').slice(0, 500)}`
  })
  console.info('[audit] 预警发布', { account: user.account, title: finalTitle, at: new Date().toISOString() })
  res.json({ ok: true, deduped: false, messageId: msg.id })
})

// ==================== 种植档案复盘 ====================
/** 输出风险/趋势判断所需的最小真实样本量；低于此值只陈述统计事实 */
const REVIEW_MIN_SAMPLES = 10

/** 具体药剂名 / 剂量写法：复盘不提供用药，命中即替换为安全兜底 */
const REVIEW_PESTICIDE_RE = /(多菌灵|百菌清|腐霉利|苯醚甲环唑|代森锰锌|咪鲜胺|阿维菌素|吡唑醚菌酯|甲基托布津|戊唑醇|嘧菌酯|霜脲氰|甲霜灵|福美双|石硫合剂|波尔多液|\d+\s*倍液|\d+\s*(毫升|ml|克|g)\s*\/\s*(亩|升|L)|安全间隔期?\s*\d+|登记证号)/i
/** 过度结论措辞：样本不足或缺乏依据时不得出现 */
const REVIEW_OVERCLAIM_RE = /(已稳定扩散|稳定扩散|大规模发生|大面积暴发|必然|确定会|100%|全面爆发)/

/**
 * 复盘结果服务端护栏：AI 只能把确定性统计改写成通俗文字，
 * 不得输出具体用药、不得把统计构成比说成病害扩散、不得给出越界的等级。
 */
const sanitizeReviewResult = (raw, { factPattern, main, items }) => {
  const out = {
    pattern: typeof raw.pattern === 'string' ? raw.pattern.slice(0, 160) : factPattern,
    riskLevel: ['high', 'medium', 'low'].includes(raw.riskLevel) ? raw.riskLevel : 'low',
    suggestions: Array.isArray(raw.suggestions) ? raw.suggestions.slice(0, 4) : [],
    nextSeasonFocus: typeof raw.nextSeasonFocus === 'string' ? raw.nextSeasonFocus.slice(0, 160) : ''
  }
  // 无重复病害或样本偏少时，不允许 high；high 必须有"首位病害占比过半"的统计支撑
  if (out.riskLevel === 'high' && !(main && main.ratio >= 0.5 && items.length >= REVIEW_MIN_SAMPLES)) {
    out.riskLevel = 'medium'
  }
  if (REVIEW_OVERCLAIM_RE.test(out.pattern)) out.pattern = factPattern
  if (REVIEW_OVERCLAIM_RE.test(out.nextSeasonFocus)) out.nextSeasonFocus = ''
  const clean = (s) => {
    const title = String(s?.title || '建议').slice(0, 40)
    const detail = String(s?.detail || '').slice(0, 200)
    if (REVIEW_PESTICIDE_RE.test(title) || REVIEW_PESTICIDE_RE.test(detail)) {
      return { title: '用药请咨询当地植保站', detail: '涉及具体药剂、剂量与安全间隔，请以当地植保部门的登记用药指导为准，本复盘不提供用药方案。' }
    }
    if (REVIEW_OVERCLAIM_RE.test(detail)) return { title, detail: '建议结合田间实际持续观察并记录，必要时申请专家人工复核。' }
    return { title, detail }
  }
  out.suggestions = out.suggestions.map(clean)
  if (REVIEW_PESTICIDE_RE.test(out.nextSeasonFocus) || !out.nextSeasonFocus) {
    out.nextSeasonFocus = '下一季重点做好田间排水与病残体清理，并持续记录诊断结果'
  }
  return out
}

// ==================== 7 天农事处置闭环 ====================
/** 计划只读生成：确定性规则 + 真实天气 + 本次诊断方案，对象级归属校验 */
app.get('/api/care-plans/:recordId', async (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  const record = store.getRecord(req.params.recordId)
  if (!record) return res.status(404).json({ error: '诊断记录不存在' })
  // 只读评审账号需完整体验「7 天处置计划」农户端主流程，允许查看演示记录的既有计划；
  // 严格只读：按记录归属者读取，不新建、不迁移、不落库。PATCH 打卡仍要求归属。
  const reviewerReadonly = user.isReviewer === true
  const sameOwner = String(record.userId) === String(user.id)
  if (!sameOwner && effectiveRole(user) !== 'admin' && !reviewerReadonly) {
    return res.status(403).json({ error: '只能查看自己的处置计划' })
  }
  const planUserId = (!sameOwner && reviewerReadonly) ? record.userId : user.id
  let plan = store.getCarePlan(record.id, planUserId)
  if (reviewerReadonly && !sameOwner && !plan) {
    return res.status(404).json({ error: '该诊断记录暂无处置计划' })
  }
  // 规则升级后按新契约重建（第二轮复评 P0-1：旧版把窗口标签挂在摘叶任务、施药排在 D3）
  const stale = plan && plan.ruleVersion !== CARE_RULE_VERSION
  if ((!plan || stale) && !(reviewerReadonly && !sameOwner)) {
    let forecast = null
    try {
      forecast = await getWeatherForecast(record.region || '文山市', record.cropId)
    } catch (e) {
      console.warn('[carePlan] 天气不可用，按无气象窗口生成', e?.message)
    }
    const fresh = buildCarePlan({ record, forecast })
    if (stale) {
      // 只迁移用户已登记的完成状态与备注，不把旧任务文案/标签带进新计划
      for (const it of fresh.items) {
        const old = (plan.items || []).find((x) => Number(x.day) === Number(it.day))
        if (old && old.status && old.status !== 'pending') {
          it.status = old.status
          it.note = old.note || ''
        }
      }
    }
    plan = store.saveCarePlan(fresh, planUserId)
  }
  // 第三轮复评 P1-2：按北京时间派生「已逾期 / 窗口已过」，不改写持久化状态枚举
  const todayBj = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
  const view = {
    ...plan,
    items: (plan.items || []).map((it) => ({ ...it, overdue: it.date < todayBj && it.status === 'pending' })),
    sprayWindow: plan.sprayWindow
      ? { ...plan.sprayWindow, expired: plan.sprayWindow.date < todayBj }
      : null,
    windowExpired: Boolean(plan.sprayWindow && plan.sprayWindow.date < todayBj)
  }
  res.json({ plan: view })
})

/** 每日状态：已完成 / 推迟 / 有疑问；有疑问可一键转问专家 */
app.patch('/api/care-plans/:recordId/day/:day', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  const { status, note } = req.body || {}
  if (!VALID_CARE_STATUS.includes(status)) return res.status(400).json({ error: '不支持的状态' })
  const plan = store.updateCareDay(req.params.recordId, user.id, req.params.day, {
    status,
    note: String(note || '').slice(0, 200)
  })
  if (!plan) return res.status(404).json({ error: '处置计划或日期不存在' })
  res.json({ ok: true, plan })
})

/** 今日待办：按北京时间日期算出计划中当天应执行的农事，供首页提醒 */
app.get('/api/care-plans/today/mine', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
  // 只认仍有关联诊断记录的计划：演示重置后残留的孤儿计划不能成为首页死链
  const plans = (store.loadAllCarePlans ? store.loadAllCarePlans() : []).filter((p) => {
    if (String(p.userId) !== String(user.id)) return false
    const rec = store.getRecord(p.recordId)
    // 记录存在且归属一致才生成待办，避免错配计划产生打不开的 /care/:id 链接
    return rec && String(rec.userId) === String(p.userId)
  })
  const items = []
  for (const p of plans) {
    const hit = (p.items || []).find((x) => x.date === today && x.status === 'pending')
    if (hit) items.push({ recordId: p.recordId, cropName: p.cropName, diseaseName: p.diseaseName, day: hit.day, title: hit.title })
  }
  res.json({ date: today, items })
})

app.post('/api/review', async (req, res) => {
  const { cropId, userId } = req.body || {}
  // 复盘只认真实口径：示例病叶与演示种子不参与，避免 6 条样本被解读为"病害扩散"
  const { items } = store.listRecords({ cropId, userId, limit: 30, scope: 'live' })
  const excluded = store.listRecords({ cropId, userId, limit: 500 }).total - items.length

  if (items.length < 2) {
    return res.json({
      pattern: '记录数量较少，暂无法分析规律',
      riskLevel: 'insufficient',
      suggestions: [{ title: '继续积累记录', detail: '累计 3 次以上真实诊断后即可生成针对性复盘建议' }],
      nextSeasonFocus: '建议每次发现异常都记录诊断结果，便于发现规律',
      recordCount: items.length,
      excludedDemoCount: Math.max(0, excluded),
      lowSample: true,
      stats: { diseaseCounts: [], monthly: [], avgConfidence: null, cropName: CROP_NAME[cropId] || '作物', spanDays: 0 }
    })
  }

  const cropName = CROP_NAME[cropId] || '作物'

  // ===== 1. 确定性统计先行：所有数字都由真实记录直接算出，不由模型生成 =====
  const countMap = new Map()
  for (const r of items) {
    const n = r.diagnosis?.results?.[0]?.name
    if (n) countMap.set(n, (countMap.get(n) || 0) + 1)
  }
  const diseaseCounts = [...countMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => ({ name, count, ratio: Number((count / items.length).toFixed(2)) }))

  const monthMap = new Map()
  for (const r of items) {
    const d = new Date(r.createdAt)
    if (Number.isNaN(d.getTime())) continue
    const key = `${d.getMonth() + 1} 月`
    monthMap.set(key, (monthMap.get(key) || 0) + 1)
  }
  const monthly = [...monthMap.entries()].map(([month, count]) => ({ month, count }))

  const confs = items
    .map((r) => r.diagnosis?.results?.[0]?.confidence)
    .filter((c) => typeof c === 'number')
  const avgConfidence = confs.length
    ? Number((confs.reduce((s, c) => s + c, 0) / confs.length).toFixed(2))
    : null
  const ts = items.map((r) => new Date(r.createdAt).getTime()).filter(Number.isFinite)
  const spanDays = ts.length < 2 ? 0 : Math.max(1, Math.round((Math.max(...ts) - Math.min(...ts)) / 86400000))
  const stats = { diseaseCounts, monthly, avgConfidence, cropName, spanDays }
  const main = diseaseCounts[0] || null
  const excludedDemoCount = Math.max(0, excluded)

  // 事实陈述（低样本与模型失败时的唯一输出，不含任何等级判断）
  const factPattern = main
    ? `近 ${spanDays || 1} 天内共 ${items.length} 条真实诊断，「${main.name}」出现 ${main.count} 次（占 ${Math.round(main.ratio * 100)}%），平均识别置信度 ${avgConfidence !== null ? Math.round(avgConfidence * 100) + '%' : '—'}。`
    : `近 ${spanDays || 1} 天内共 ${items.length} 条真实诊断，未见明显重复病害。`

  // 低于最小样本量：只陈述事实，不输出风险等级/扩散判断，也不调用模型
  const lowSample = items.length < REVIEW_MIN_SAMPLES
  let result = null
  let aiAssisted = false

  if (!lowSample && isConfigured()) {
    try {
      const { system, user } = buildReviewPrompt({
        cropName,
        stats: { recordCount: items.length, spanDays, diseaseCounts, monthly, avgConfidence },
        records: items.map((r) => ({
          date: new Date(r.createdAt).toLocaleDateString('zh-CN'),
          diseaseName: r.diagnosis?.results?.[0]?.name || '未知',
          confidence: r.diagnosis?.results?.[0]?.confidence || 0.5,
          area: r.area
        }))
      })
      const r = await chatText({ system, user, temperature: 0.4, jsonMode: true, maxTokens: 800 })
      result = extractJSON(r.content)
      aiAssisted = Boolean(result)
    } catch (err) {
      console.warn('[POST /api/review] 模型调用失败，回退确定性统计:', err.message)
    }
  }

  // ===== 2. 服务端护栏：AI 只负责把统计翻译成人话，不能新增事实、等级或用药 =====
  if (result) {
    result = sanitizeReviewResult(result, { factPattern, main, items })
  }
  if (!result) {
    result = {
      pattern: factPattern,
      riskLevel: lowSample ? 'insufficient' : (main && main.ratio >= 0.5 ? 'medium' : 'low'),
      suggestions: [
        { title: '做好田间记录', detail: '继续记录每次诊断的作物、症状与处置结果，积累到足够样本后再判断发病规律' },
        { title: '田间管理先行', detail: '保持排水通畅、合理密植与通风，及时清除病残叶，降低发病基础' },
        { title: '用药请咨询当地植保站', detail: '涉及具体药剂、剂量与安全间隔的方案，请以当地植保部门登记用药指导为准' }
      ],
      nextSeasonFocus: '下一季重点做好田间排水与病残体清理，并持续记录诊断结果'
    }
  }
  if (lowSample) result.riskLevel = 'insufficient'

  res.json({
    ...result,
    recordCount: items.length,
    lowSample,
    aiAssisted,
    excludedDemoCount,
    minSamples: REVIEW_MIN_SAMPLES,
    // 可追溯依据：任一结论都能与档案逐项对上
    evidence: {
      recordCount: items.length,
      spanDays,
      topDisease: main?.name || null,
      topCount: main?.count || 0,
      topRatio: main?.ratio || 0,
      avgConfidence,
      monthly,
      excludedDemoCount
    },
    sources: [
      { id: 1, type: 'records', label: '本人真实诊断记录', detail: `${items.length} 条 · 近 ${spanDays} 天 · 已排除 ${excludedDemoCount} 条示例/演示记录` }
    ],
    stats
  })
})

// ==================== AI 复盘报告：保存 / 列表 / 删除 ====================

app.post('/api/review/save', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  const { cropId, cropName, report } = req.body || {}
  if (!report || typeof report !== 'object') return res.status(400).json({ error: '复盘内容不能为空' })
  const item = store.saveReviewReport({
    userId: user.id,
    cropId: cropId || '',
    cropName: cropName || report?.stats?.cropName || '',
    report
  })
  res.json({ ok: true, item })
})

app.get('/api/review/saved', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  res.json({ items: store.listReviewReports(user.id) })
})

app.delete('/api/review/saved/:id', (req, res) => {
  const user = requireUser(req, res)
  if (!user) return
  const target = store.listReviewReports(user.id).find((x) => x.id === Number(req.params.id))
  if (!target) return res.status(404).json({ error: '复盘报告不存在' })
  store.deleteReviewReport(target.id)
  res.json({ ok: true })
})

// ==================== AI 运行指标（技术透明度） ====================

app.get('/api/metrics', (req, res) => {
  const role = effectiveRole(currentUser(req))
  res.json({
    ...metrics,
    avgLatencyMs: metrics.calls ? Math.round(metrics.totalLatencyMs / metrics.calls) : 0,
    /** 端到端诊断延迟：最近真实任务的 P50/P95 与 15 秒目标，供专家端「AI 性能」面板展示 */
    diagLatency: {
      p50Sec: diagEta()?.p50Sec ?? null,
      p95Sec: diagEta()?.p95Sec ?? null,
      samples: diagRecentMs.length,
      singleSec: diagRecentMs.length === 1 ? Math.round(diagRecentMs[0] / 1000) : null,
      targetSec: 15,
      note: '来自最近真实诊断任务的端到端耗时，重启后从已持久化的新链路记录恢复样本，非压测数据'
    },
    ablation: EVAL_ABLATION,
    // 服务地址/模型名/调用明细仅管理员可见；其他角色只拿聚合健康度
    config: role === 'admin'
      ? getConfigSummary()
      : { configured: isConfigured(), keyStatus: isConfigured() ? '已配置' : '未配置' }
  })
})

// ==================== 演示数据重置 ====================

app.post('/api/demo/reset', (req, res) => {
  store.resetDemoData()
  // 重置后立即清理脏数据，保证评委打开就是干净、可解释的演示集
  const removed = store.cleanupDemoData()
  res.json({ ok: true, message: '演示数据已重置并清理', removed })
})

/** 只清理脏数据、不动诊断记录：供上线前/答辩前一键收口 */
app.post('/api/demo/cleanup', (req, res) => {
  const removed = store.cleanupDemoData()
  res.json({ ok: true, message: '演示脏数据已清理', removed })
})

// ==================== 生产环境静态托管 ====================

const distDir = path.join(__dirname, '../dist')
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir))
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next()
    res.sendFile(path.join(distDir, 'index.html'))
  })
}

app.use((err, req, res, next) => {
  console.error('[Unhandled]', err)
  res.status(500).json({ error: '服务内部错误', detail: err.message })
})

app.listen(PORT, () => {
  const ai = isConfigured()
  console.log(`\n  🌿 云岭农诊 · 山地特色作物病虫害多Agent诊断系统`)
  console.log(`  ─────────────────────────────────────────────`)
  console.log(`  API:    http://localhost:${PORT}/api`)
  console.log(`  AI:     ${ai ? '✅ 已配置 ' + (getConfigSummary().visionModel || '') : '⚠️  未配置（将使用知识库降级模式）'}`)
  console.log(`  知识库: ${DISEASES.length} 种病害 / ${CROPS.length} 种作物`)
  console.log(`  ─────────────────────────────────────────────\n`)
})
