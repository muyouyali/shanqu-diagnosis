/**
 * 站内金标准示例端到端验收（第三轮复评 P0-1 第 3 项与验收标准）
 *
 * 作用：让「示例预期答案与实际输出矛盾」被自动化发现，而不是靠评委人工点出来。
 * 每轮用评审只读账号，走与页面完全相同的 /api/diagnose/submit → /api/diagnose/task/:id
 * 真实链路，核对 Top-1 病名、处方药—诊断匹配、越证拦截与降级/缓存情况。
 *
 *   node scripts/verify-golden.mjs [--base http://127.0.0.1:3000] [--rounds 10]
 *                                 [--out docs/golden-verification.json]
 *                                 [--sharecode GLPAG2O5G2] [--code 评审口令]
 *
 * 口径边界（务必如实转述）：
 * - 只验证「站内三七黑斑病示例」这一条可复现契约，不等于模型整体准确率；
 * - 30 作物独立盲测、混淆矩阵全表、拒识率与 Top-1/Top-3 评估请用
 *   `node scripts/evaluate.mjs --dataset <标注集目录>`，仓库不附带标注集，也不会打印未实测的数字；
 * - 报告里的旧版/新版对照是复评报告文字，不是本脚本实测，单独放在 referenceFromReport 字段。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PESTICIDE_SAFETY } from '../server/kb/diseases.js'
import { pesticideTargetsDisease } from '../server/kb/pesticide-match.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const argOf = (name, fallback) => {
  const i = process.argv.indexOf(name)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const base = argOf('--base', 'http://127.0.0.1:3000').replace(/\/$/, '')
const sharecode = argOf('--sharecode', '')
const rounds = Math.max(1, Number(argOf('--rounds', '10')) || 10)
const outPath = argOf('--out', 'docs/golden-verification.json')
const code = argOf('--code', process.env.REVIEW_ACCESS_CODE || '')

const GOLDEN_LABEL = '三七黑斑病'
const EXAMPLE = {
  cropId: 'sanqi',
  region: '文山市',
  symptomsText: '叶片出现近圆形褐色病斑，边缘明显，病斑中心灰褐色具同心轮纹，潮湿时表面生黑色霉层'
}
const CONFUSION_LABELS = ['三七黑斑病', '三七炭疽病', '三七疫病', '其它']
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let token = ''
const request = async (method, apiPath, body, timeoutMs = 60000) => {
  const url = new URL(apiPath, base + '/')
  if (sharecode) url.searchParams.set('sharecode', sharecode)
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const resp = await fetch(url, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { 'x-token': token } : {})
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal
    })
    const text = await resp.text()
    let data
    try { data = JSON.parse(text) } catch { data = { raw: text.slice(0, 200) } }
    return { ok: resp.ok, status: resp.status, data }
  } finally {
    clearTimeout(timer)
  }
}

const imagePath = path.join(ROOT, 'public/diseases/img/sq-black-spot.jpg')
if (!fs.existsSync(imagePath)) {
  console.error('缺少站内示例图：public/diseases/img/sq-black-spot.jpg')
  process.exit(1)
}
const image = 'data:image/jpeg;base64,' + fs.readFileSync(imagePath).toString('base64')

const login = await request('POST', '/api/auth/reviewer', { code })
if (!login.ok || !login.data?.token) {
  console.error('评审账号登录失败：', login.status, login.data)
  process.exit(1)
}
token = login.data.token
console.log(`评审只读账号已登录（${base}），开始 ${rounds} 轮「${GOLDEN_LABEL}」示例契约验收`)

/** 单轮：提交 → 轮询 → 提取契约字段 */
const runRound = async (idx) => {
  const started = Date.now()
  const submitted = await request('POST', '/api/diagnose/submit', {
    ...EXAMPLE,
    image,
    source: 'example',
    userId: login.data.user?.id || undefined
  })
  if (!submitted.ok || !submitted.data?.taskId) {
    return { round: idx + 1, status: 'submit_error', error: submitted.data?.error || submitted.status, latencyMs: Date.now() - started }
  }
  for (let i = 0; i < 180; i++) {
    await sleep(1000)
    const st = await request('GET', `/api/diagnose/task/${submitted.data.taskId}`)
    if (st.status === 404) return { round: idx + 1, status: 'task_lost', error: st.data?.error, latencyMs: Date.now() - started }
    if (st.data?.status === 'running') continue
    const d = st.data || {}
    const rejected = d.status === 'error' || d.gate?.decision === 'rejected'
    const top = rejected ? 'REJECTED' : (d.diagnosis?.results?.[0]?.name || 'UNKNOWN')
    const confidence = d.diagnosis?.results?.[0]?.confidence ?? null
    const chemicals = Array.isArray(d.treatment?.chemicalPlan) ? d.treatment.chemicalPlan : []
    // 药—诊断匹配：既看返回结构里的 targetDisease，也回查本地农药表的登记对象
    const mismatches = chemicals.filter((c) => {
      const declared = String(c.targetDisease || '')
      const sameDisease = declared && pesticideTargetsDisease([declared], top)
      const pool = PESTICIDE_SAFETY.find((p) => p.chemical === c.chemical && (!p.cropId || p.cropId === EXAMPLE.cropId))
      const registered = pool ? pesticideTargetsDisease(pool.target, top) : false
      return !sameDisease || !registered
    }).map((c) => ({ chemical: c.chemical, targetDisease: c.targetDisease }))
    const violations = Array.isArray(d.validationViolations) ? d.validationViolations : []
    const violationText = violations.join('|') + '|' + (d.treatment?.targetMismatchBlocked || []).join('|')
    return {
      round: idx + 1,
      status: d.status || 'unknown',
      top,
      confidence,
      gate: d.gate?.decision || null,
      chemicals: chemicals.map((c) => ({ chemical: c.chemical, targetDisease: c.targetDisease, evidenceId: c.evidenceId || null })),
      mismatches,
      violations,
      targetMismatchBlocked: d.treatment?.targetMismatchBlocked || [],
      kbTopSource: (d.kbSources || [])[0]?.title || (d.kbSources || [])[0]?.id || null,
      usedFallback: Boolean(d.meta?.usedFallback),
      templateCache: Boolean(d.meta?.templateCache),
      degradedText: /降级|模拟|不可用/.test(violationText),
      latencyMs: Date.now() - started
    }
  }
  return { round: idx + 1, status: 'timeout', error: '轮询超过 180 秒', latencyMs: Date.now() - started }
}

const results = []
for (let i = 0; i < rounds; i++) {
  const r = await runRound(i)
  results.push(r)
  console.log(`[${r.round}/${rounds}] ${r.top} ${r.confidence ?? '-'} | 处方 ${(r.chemicals || []).map((c) => c.chemical).join('+') || '无'} | ${r.latencyMs}ms | ${r.status}`)
}

/** 混淆矩阵：本脚本只有单一金标准标签，因此是一行分布；全表需外部盲测标注集 */
const bucketOf = (name) => {
  if (name === '三七黑斑病') return 0
  if (name === '三七炭疽病') return 1
  if (name === '三七疫病' || name === '三七疫病（晚疫病）') return 2
  return 3
}
const confusionRow = [0, 0, 0, 0]
for (const r of results) confusionRow[bucketOf(r.top)]++

const contractOk = (r) =>
  r.status === 'done' &&
  r.top === GOLDEN_LABEL &&
  (r.mismatches || []).length === 0 &&
  !(r.violations || []).some((v) => String(v).includes('越证用药'))

const passed = results.filter(contractOk).length
const report = {
  generatedAt: new Date().toISOString(),
  base,
  rounds,
  goldenLabel: GOLDEN_LABEL,
  method: '评审只读账号 → /api/diagnose/submit → /api/diagnose/task/:id 真实链路逐轮实测',
  contract: '每轮 Top-1 必须为三七黑斑病；处方每条药剂的登记对象与 targetDisease 均须覆盖 Top-1；不得出现越证用药 violation',
  passed,
  failed: rounds - passed,
  stable: passed === rounds,
  top1MatchRate: Number((passed / rounds).toFixed(3)),
  confusionMatrix: { labels: CONFUSION_LABELS, rows: [{ actual: GOLDEN_LABEL, predicted: confusionRow }] },
  rejectRate: Number((results.filter((r) => r.top === 'REJECTED' || r.status === 'error').length / rounds).toFixed(3)),
  prescriptionViolationRate: Number((results.filter((r) => (r.mismatches || []).length || (r.violations || []).some((v) => String(v).includes('越证用药'))).length / rounds).toFixed(3)),
  degradedRounds: results.filter((r) => r.usedFallback).length,
  cacheHitRounds: results.filter((r) => r.templateCache).length,
  p50LatencyMs: (() => {
    const xs = results.map((r) => r.latencyMs).sort((a, b) => a - b)
    return xs[Math.floor((xs.length - 1) * 0.5)] || null
  })(),
  referenceFromReport: {
    source: '云岭农诊_第三轮复评报告.md · P0-1',
    note: '报告记述：旧版（12/21）两次同示例均为三七黑斑病 92%；KB 扩容版（构建 index-D2VfJvOp.js）两次均为三七炭疽病 92% 且误开只标黑斑病的代森锰锌。此处仅作整改前后对照，报告文字不是本脚本的实测数据。'
  },
  scopeNote: '仅针对站内单一金标准示例的可复现契约，不代表模型整体准确率；30 作物独立盲测与全量混淆矩阵请用 scripts/evaluate.mjs 加外部标注集，仓库不附带标注集，也不打印未经实测的准确率。',
  results
}

const out = path.isAbsolute(outPath) ? outPath : path.join(ROOT, outPath)
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n', 'utf8')
console.log(`\n验收报告：${out}`)
console.log(`契约通过 ${passed}/${rounds}；混淆分布 ${CONFUSION_LABELS.map((l, i) => `${l}:${confusionRow[i]}`).join('、')}`)
console.log(`拒识率 ${report.rejectRate}；处方越界率 ${report.prescriptionViolationRate}；降级 ${report.degradedRounds} 轮；P50 ${report.p50LatencyMs}ms`)
if (!report.stable) {
  console.error('金标准契约未全部通过：请检查诊断候选是否被待审条目污染，或处方 target 校验是否失效。')
  process.exitCode = 1
}
