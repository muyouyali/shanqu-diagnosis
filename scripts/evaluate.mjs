/**
 * 云岭农诊 · 小型可复现评估脚本
 *
 * 用法：
 *   node scripts/evaluate.mjs --dataset /path/to/dataset --base http://127.0.0.1:3000 [--ablation no-rag|no-gate] [--out report.json]
 *   node scripts/evaluate.mjs --compare baseline.json no-rag.json   # 消融对比，只做差值，不推测
 *
 * 数据集目录结构（需由指导老师/团队自行标注，仓库不附带、不编造）：
 *   annotations.json  [{ "file": "images/xxx.jpg", "cropId": "sanqi", "label": "三七黑斑病", "expectReject": false }, ...]
 *   images/           对应图片
 * 建议包含健康叶、模糊图、非作物图、错选作物等负样本；expectReject=true 表示期望被拒识。
 *
 * 输出：Top-1 / Top-3、拒识率、人工复核率、P50/P95 延迟、混淆矩阵、错误案例分析，全部来自真实接口调用结果。
 * 边界：不附带标注集时只打印方法与模板，不输出任何准确率数字；
 *       消融对比需要以 EVAL_ABLATION 启动两组服务并各跑一遍，脚本只做真实报告的差值，不填充推测值。
 */
import fs from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const argOf = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const dataset = argOf('--dataset', '')
const base = argOf('--base', 'http://127.0.0.1:3000').replace(/\/$/, '')
const ablation = argOf('--ablation', '')
const outPath = argOf('--out', 'evaluation-report.json')
const compareArgs = args.indexOf('--compare') >= 0 ? args.slice(args.indexOf('--compare') + 1) : null

const METRICS = ['top1', 'top3', 'rejectRate', 'expectedRejectHit', 'humanReviewRate', 'p50Ms', 'p95Ms']

/** 消融对比：只输出两份真实报告已有的指标差值，缺数据就写 null */
if (compareArgs) {
  const [a, b] = compareArgs
  if (!a || !b) {
    console.error('用法：node scripts/evaluate.mjs --compare baseline.json ablation.json')
    process.exit(1)
  }
  const A = JSON.parse(fs.readFileSync(a, 'utf-8'))
  const B = JSON.parse(fs.readFileSync(b, 'utf-8'))
  const diff = Object.fromEntries(
    METRICS.map((k) => [
      k,
      Number.isFinite(A[k]) && Number.isFinite(B[k]) ? Number((B[k] - A[k]).toFixed(4)) : null
    ])
  )
  const table = {
    baseline: { file: a, ablation: A.ablation || 'none', samples: A.samples },
    compare: { file: b, ablation: B.ablation || 'none', samples: B.samples },
    diff,
    note: '差值 = 第二组 − 第一组；仅当两组都由真实接口调用产生时才有意义，未标注集不产出准确率'
  }
  console.log(JSON.stringify(table, null, 2))
  process.exit(0)
}

const METHOD = `
评估方法（答辩口径，可复现）
────────────────────────────
1. 标注集：60–100 张云南主推作物病叶（请指导老师协助收集/标注），另配健康叶、模糊图、
   非作物图、错选作物等负样本；文件名与标签写入 annotations.json。
2. 指标：Top-1 / Top-3 命中率、拒识率、人工复核率、P50/P95 端到端延迟，以及按真实标注 × 真实预测生成的混淆矩阵。
3. 流程：逐张调用真实 /api/diagnose/submit + 轮询，记录返回候选、置信度、闸门决策与耗时，
   由脚本汇总，人工不改动单条结果。
4. 消融：分别以 EVAL_ABLATION=none / no-rag / no-gate 启动服务，各跑一遍并写不同 --out 文件，
   再用 --compare 生成差值对比。脚本会先读 /api/health 校验服务端开关与 --ablation 一致，
   不一致即停止，绝不把普通一轮结果冒充消融组；也不模拟、不推测消融数字。
5. 误差分析：列出 Top-1 错误、误拒识、低置信案例及模型自评置信度分布，说明置信度非校准概率。
6. 边界：站内示例会自动填入症状文字，不能作为盲测；1 张示例正确不能推导整体准确率。
`

if (!dataset) {
  console.log(METHOD)
  console.log('⚠️  未提供 --dataset：本次没有标注集，因此不产出任何准确率数字（不伪造评估结果）。')
  console.log('    准备好标注集后重新运行本脚本，即可生成 evaluation-report.json。')
  process.exit(0)
}

const annPath = path.join(dataset, 'annotations.json')
if (!fs.existsSync(annPath)) {
  console.error(`缺少标注文件：${annPath}`)
  process.exit(1)
}
const annotations = JSON.parse(fs.readFileSync(annPath, 'utf-8'))

/** 消融组必须服务端确实以对应开关启动，否则报错退出，不冒充消融结果 */
let serverAblation = 'unknown'
try {
  const h = await fetch(`${base}/api/health`)
  const health = await h.json()
  serverAblation = health.ablation || 'none'
} catch (e) {
  console.error(`无法读取 ${base}/api/health：${e.message}`)
  process.exit(1)
}
const expectedAblation = ablation || 'none'
if (serverAblation !== expectedAblation) {
  console.error(`服务端消融开关为 ${serverAblation}，与 --ablation ${expectedAblation} 不一致。`)
  console.error(`请以 EVAL_ABLATION=${expectedAblation === 'none' ? '' : expectedAblation} 启动服务后再跑，或调整 --ablation。`)
  process.exit(1)
}
console.log(`服务端消融开关：${serverAblation}（与参数一致）`)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const percentile = (arr, p) => {
  if (!arr.length) return null
  const s = [...arr].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor((s.length - 1) * p))]
}

const runOne = async (item) => {
  const imgPath = path.join(dataset, item.file)
  const ext = path.extname(imgPath).slice(1).toLowerCase() || 'jpeg'
  const b64 = fs.readFileSync(imgPath).toString('base64')
  const started = Date.now()
  const sub = await fetch(`${base}/api/diagnose/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      cropId: item.cropId || 'auto',
      image: `data:image/${ext === 'jpg' ? 'jpeg' : ext};base64,${b64}`,
      region: item.region || '文山市',
      source: 'expert_verified'
    })
  })
  if (!sub.ok) return { item, error: `提交失败 ${sub.status}`, latencyMs: Date.now() - started }
  const { taskId } = await sub.json()
  for (let i = 0; i < 180; i++) {
    await sleep(1000)
    const r = await fetch(`${base}/api/diagnose/task/${taskId}`)
    const st = await r.json()
    if (st.status === 'done') {
      return {
        item,
        names: (st.diagnosis?.results || []).map((x) => x.name),
        confidence: st.diagnosis?.results?.[0]?.confidence ?? null,
        weakCandidates: st.diagnosis?.weakCandidates ?? 0,
        gate: st.gate?.decision || '',
        gateFlags: (st.gate?.flags || []).map((f) => f.type),
        needReview: Boolean(st.gate?.needHumanReview),
        autoReviewRequestId: st.autoReviewRequestId ?? null,
        latencyMs: Date.now() - started,
        totalMs: st.meta?.totalMs || null,
        templateCache: Boolean(st.meta?.templateCache),
        // 阶段耗时来自工作流真实 trace，用于延迟分解（不是估算）
        stages: (st.trace || []).map((t) => ({ stage: t.stage, durationMs: t.durationMs || 0 }))
      }
    }
    // 业务拒识用 200 业务结构表达，不会触发 5xx
    if (st.status === 'error' || st.status === 'cancelled') {
      return { item, rejected: true, code: st.code || '', latencyMs: Date.now() - started }
    }
  }
  return { item, error: '超时', latencyMs: Date.now() - started }
}

const results = []
for (const item of annotations) {
  const r = await runOne(item)
  results.push(r)
  console.log(`[${results.length}/${annotations.length}] ${item.file} → ${r.rejected ? '拒识' : (r.names || [])[0] || r.error}`)
}

const valid = results.filter((r) => !r.error)
const labeled = valid.filter((r) => !r.item.expectReject && r.item.label)
const rejectExpected = results.filter((r) => r.item.expectReject)
const latencies = valid.map((r) => r.latencyMs).filter(Number.isFinite)
const top1 = labeled.filter((r) => r.names?.[0] === r.item.label).length
const top3 = labeled.filter((r) => (r.names || []).slice(0, 3).includes(r.item.label)).length
const rejectedOk = rejectExpected.filter((r) => r.rejected).length

/** 错误分析：只列真实发生的案例，不做推测归因 */
const top1Errors = labeled
  .filter((r) => r.names?.[0] !== r.item.label)
  .map((r) => ({ file: r.item.file, label: r.item.label, predicted: r.names?.[0] || null, confidence: r.confidence, gate: r.gate }))
const falseRejections = labeled
  .filter((r) => r.rejected)
  .map((r) => ({ file: r.item.file, label: r.item.label, code: r.code }))
const missedRejections = rejectExpected
  .filter((r) => !r.rejected)
  .map((r) => ({ file: r.item.file, predicted: r.names?.[0] || null, confidence: r.confidence }))
const lowConfidenceCases = labeled
  .filter((r) => r.needReview || (r.confidence ?? 1) < 0.4)
  .map((r) => ({ file: r.item.file, label: r.item.label, confidence: r.confidence, gateFlags: r.gateFlags, autoReviewRequestId: r.autoReviewRequestId }))
const buckets = { '0–0.4': 0, '0.4–0.65': 0, '0.65–0.85': 0, '0.85–1': 0 }
for (const r of labeled) {
  const c = r.confidence
  if (!Number.isFinite(c)) continue
  if (c < 0.4) buckets['0–0.4']++
  else if (c < 0.65) buckets['0.4–0.65']++
  else if (c < 0.85) buckets['0.65–0.85']++
  else buckets['0.85–1']++
}
/** 阶段耗时分解：来自工作流真实 trace，不做估算 */
const stageNames = [...new Set(results.flatMap((r) => (r.stages || []).map((s) => s.stage)))].filter((s) => s !== 'complete')
const stageBreakdown = stageNames.map((stage) => {
  const ms = results.flatMap((r) => (r.stages || []).filter((s) => s.stage === stage).map((s) => s.durationMs))
  return { stage, samples: ms.length, p50Ms: percentile(ms, 0.5), p95Ms: percentile(ms, 0.95) }
})
const serverTotals = valid.map((r) => r.totalMs).filter((x) => Number.isFinite(x) && x > 0)

/**
 * 混淆矩阵：标签与计数全部来自本轮真实标注和真实接口返回，无标注集时为 null。
 * 「拒识」单列一栏，避免把业务拒识误记成某一类病害预测。
 */
const confusionLabels = labeled.length
  ? [...new Set([
      ...labeled.map((r) => r.item.label),
      ...labeled.map((r) => r.names?.[0]).filter(Boolean)
    ])].sort()
  : []
const confusionRows = confusionLabels.map((actual) => {
  const rows = labeled.filter((r) => r.item.label === actual)
  return {
    actual,
    predicted: confusionLabels.map((p) => rows.filter((r) => r.names?.[0] === p).length),
    rejected: rows.filter((r) => r.rejected).length,
    total: rows.length
  }
})
const confusionMatrix = labeled.length
  ? {
      labels: confusionLabels,
      rows: confusionRows,
      note: '行=标注集真实标签，列=接口 Top-1 真实预测；仅统计本轮实际跑过的样本，未跑的类别不出现、不推测、不补零填充之外的数字'
    }
  : null

const report = {
  generatedAt: new Date().toISOString(),
  base,
  dataset,
  method: '真实接口调用，未经人工修改单条结果；置信度为模型自评，非校准概率',
  samples: results.length,
  labeledSamples: labeled.length,
  top1: labeled.length ? Number((top1 / labeled.length).toFixed(4)) : null,
  top3: labeled.length ? Number((top3 / labeled.length).toFixed(4)) : null,
  rejectRate: results.length ? Number((results.filter((r) => r.rejected).length / results.length).toFixed(4)) : null,
  expectedRejectHit: rejectExpected.length ? Number((rejectedOk / rejectExpected.length).toFixed(4)) : null,
  humanReviewRate: labeled.length ? Number((labeled.filter((r) => r.needReview).length / labeled.length).toFixed(4)) : null,
  p50Ms: percentile(latencies, 0.5),
  p95Ms: percentile(latencies, 0.95),
  /** 服务端工作流自报的端到端耗时，与客户端计时并列，便于核对 */
  serverTotalMs: { p50: percentile(serverTotals, 0.5), p95: percentile(serverTotals, 0.95), samples: serverTotals.length },
  stageBreakdown,
  confusionMatrix,
  cacheHitRate: valid.length ? Number((valid.filter((r) => r.templateCache).length / valid.length).toFixed(4)) : null,
  ablation: serverAblation,
  ablationCompare: serverAblation === 'none'
    ? '本轮为基线组；若要消融对比，请另以 EVAL_ABLATION=no-rag / no-gate 启动并各跑一遍，再用 --compare 求差值'
    : `本轮为消融组 ${serverAblation}；与 none 基线组用 --compare baseline.json this.json 求差值`,
  errorAnalysis: {
    top1Errors,
    falseRejections,
    missedRejections,
    lowConfidenceCases,
    confidenceBuckets: buckets,
    note: '置信度为模型自评，非校准概率；误差归因需人工复核后给出，脚本不自动生成结论'
  },
  errors: results.filter((r) => r.error),
  details: results
}
const out = path.isAbsolute(outPath) ? outPath : path.join(process.cwd(), outPath)
fs.writeFileSync(out, JSON.stringify(report, null, 2))
console.log(`\n已写出 ${out}`)
if (confusionMatrix) {
  console.log(`混淆矩阵：${confusionMatrix.labels.length} 类标签 / ${confusionMatrix.rows.reduce((s, r) => s + r.total, 0)} 个已标注样本（详见报告 confusionMatrix 字段）`)
}
console.log(JSON.stringify({
  ablation: report.ablation, top1: report.top1, top3: report.top3,
  rejectRate: report.rejectRate, humanReviewRate: report.humanReviewRate,
  p50Ms: report.p50Ms, p95Ms: report.p95Ms,
  top1Errors: top1Errors.length, falseRejections: falseRejections.length
}, null, 2))
