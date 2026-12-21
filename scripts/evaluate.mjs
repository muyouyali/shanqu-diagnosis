/**
 * 云岭农诊 · 小型可复现评估脚本
 *
 * 用法：
 *   node scripts/evaluate.mjs --dataset /path/to/dataset --base http://127.0.0.1:3000
 *
 * 数据集目录结构（需由指导老师/团队自行标注，仓库不附带、不编造）：
 *   annotations.json  [{ "file": "images/xxx.jpg", "cropId": "sanqi", "label": "三七黑斑病", "expectReject": false }, ...]
 *   images/           对应图片
 * 建议包含健康叶、模糊图、非作物图、错选作物等负样本；expectReject=true 表示期望被拒识。
 *
 * 输出：Top-1 / Top-3、拒识率、人工复核率、P50/P95 延迟，全部来自真实接口调用结果。
 * 边界：不附带标注集时只打印方法与模板，不输出任何准确率数字；
 *       「开启/关闭 RAG 或安全闸门」的消融对比需要服务端开关与两组实测，脚本不会用推测值填充。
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

const METHOD = `
评估方法（答辩口径，可复现）
────────────────────────────
1. 标注集：60–100 张云南主推作物病叶（请指导老师协助收集/标注），另配健康叶、模糊图、
   非作物图、错选作物等负样本；文件名与标签写入 annotations.json。
2. 指标：Top-1 / Top-3 命中率、拒识率、人工复核率、P50/P95 端到端延迟。
3. 流程：逐张调用真实 /api/diagnose/submit + 轮询，记录返回候选、置信度、闸门决策与耗时，
   由脚本汇总，人工不改动单条结果。
4. 消融：分别在「开启/关闭 RAG」「开启/关闭安全闸门」两组配置下各跑一遍，对比指标与错误案例。
   该开关需要服务端支持，本脚本不模拟、不推测消融数字。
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
        gate: st.gate?.decision || '',
        needReview: Boolean(st.gate?.needHumanReview),
        latencyMs: Date.now() - started,
        totalMs: st.meta?.totalMs || null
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
  ablation: '未执行：需服务端开关与两组实测，本脚本不填充推测值',
  errors: results.filter((r) => r.error),
  details: results
}
const out = path.join(process.cwd(), 'evaluation-report.json')
fs.writeFileSync(out, JSON.stringify(report, null, 2))
console.log(`\n已写出 ${out}`)
console.log(JSON.stringify({ top1: report.top1, top3: report.top3, rejectRate: report.rejectRate, p50Ms: report.p50Ms, p95Ms: report.p95Ms }, null, 2))
