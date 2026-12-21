#!/usr/bin/env node
/**
 * 演示数据重置脚本（评审现场/上线前一键收口）
 *
 * 用途：赛事材料清单 10「准备评审专用账号与重置脚本」。
 * 只调用既有服务端接口，不直接改 JSON 数据文件，避免绕过权限与审计日志。
 *
 * 用法：
 *   node scripts/reset-demo.mjs                       # 重置完整演示集 + 清理脏数据
 *   node scripts/reset-demo.mjs --cleanup-only        # 只清理脏数据，不动诊断记录
 *   node scripts/reset-demo.mjs --status              # 只看当前状态，不写入
 *   node scripts/reset-demo.mjs --base https://xxx --sharecode GLPAG2O5G2
 *
 * 账号：默认使用独立运维管理员 admin@ylnz.eval / demo123（ADMIN_PASSWORD 可覆盖）
 * 该账号 role=admin，与只读演示专家分离。可用 --account/--password 或环境变量覆盖：
 *   RESET_ADMIN_ACCOUNT / RESET_ADMIN_PASSWORD / RESET_BASE_URL / RESET_SHARECODE
 *
 * 边界：/api/demo/reset 会用 server/demo-seed.json 恢复演示集（业务库中的演示记录），
 * 再调用 cleanupDemoData 清理测试垃圾；不会生成或伪造真实诊断统计。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(__dirname, '..')

/** 读取项目 .env 作为默认值（不引入额外依赖，也不覆盖显式环境变量） */
const readEnv = () => {
  const out = {}
  const f = path.join(ROOT, '.env')
  if (!fs.existsSync(f)) return out
  for (const line of fs.readFileSync(f, 'utf-8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (m && !m[1].startsWith('#')) out[m[1]] = m[2].replace(/^["']|["']$/g, '').trim()
  }
  return out
}
const dotenv = readEnv()
const env = (k, fallback = '') => process.env[k] || dotenv[k] || fallback

const argOf = (name, fallback = '') => {
  const i = process.argv.indexOf(name)
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')
    ? process.argv[i + 1]
    : fallback
}
const flag = (name) => process.argv.includes(name)

const base = argOf('--base', env('RESET_BASE_URL', 'http://127.0.0.1:3000')).replace(/\/$/, '')
const sharecode = argOf('--sharecode', env('RESET_SHARECODE', ''))
const account = argOf('--account', env('RESET_ADMIN_ACCOUNT', 'admin@ylnz.eval'))
const password = argOf('--password', env('RESET_ADMIN_PASSWORD', 'demo123'))
const cleanupOnly = flag('--cleanup-only')
const statusOnly = flag('--status')

const url = (p) => {
  const u = new URL(p, base + '/')
  if (sharecode) u.searchParams.set('sharecode', sharecode)
  return u.toString()
}

const call = async (p, { method = 'GET', token = '', body } = {}) => {
  const resp = await fetch(url(p), {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { 'X-Token': token, Authorization: `Bearer ${token}` } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  })
  let data = null
  try { data = await resp.json() } catch { /* 非 JSON 响应 */ }
  if (!resp.ok) {
    const err = new Error(data?.error || `HTTP ${resp.status}`)
    err.status = resp.status
    throw err
  }
  return data
}

const briefStats = (s) => {
  if (!s) return '（统计接口不可用）'
  const total = s.total ?? s.stats?.total ?? '—'
  const demo = s.demoCount ?? s.stats?.demoCount ?? '—'
  return `真实口径诊断 ${total} 次 · 示例/演示 ${demo} 条`
}

const main = async () => {
  console.log(`目标服务：${base}${sharecode ? '（带 sharecode）' : ''}`)
  const health = await call('/api/health').catch(() => null)
  if (!health?.ok) {
    console.error('✗ 服务不可达：请确认服务已启动，或公网链接需要 --sharecode')
    process.exit(1)
  }
  console.log(`服务正常 · 知识库 ${health.kb?.crops ?? '—'} 作物 / ${health.kb?.diseases ?? '—'} 病害 / ${health.kb?.docs ?? '—'} 文档`)

  const before = await call('/api/stats?scope=live').catch(() => null)
  console.log(`重置前：${briefStats(before)}`)
  if (statusOnly) return

  let token = ''
  try {
    const r = await call('/api/auth/login', { method: 'POST', body: { account, password } })
    token = r.token
    console.log(`已登录管理账号：${r.user?.nickname || account}`)
  } catch (e) {
    console.error(`✗ 管理账号登录失败：${e.message}`)
    console.error('  请用 --account/--password 指定 role=admin 的账号，或检查 .env 的 ADMIN_PASSWORD')
    process.exit(1)
  }

  const endpoint = cleanupOnly ? '/api/demo/cleanup' : '/api/demo/reset'
  try {
    const r = await call(endpoint, { method: 'POST', token, body: {} })
    console.log(`✓ ${r.message || '操作完成'}${r.removed ? `（清理 ${JSON.stringify(r.removed)}）` : ''}`)
  } catch (e) {
    if (e.status === 403) {
      console.error('✗ 权限不足：重置/清理仅 admin 可执行。请使用 admin@ylnz.eval，或把账号加入 ADMIN_ACCOUNTS 后重启服务。')
    } else {
      console.error(`✗ 重置失败：${e.message}`)
    }
    process.exit(1)
  }

  const after = await call('/api/stats?scope=live', { token }).catch(() => null)
  console.log(`重置后：${briefStats(after)}`)
  console.log('提示：评审路线见 README「演示前重置」；评审专用账号从登录页「评审专用入口」进入。')
}

main().catch((e) => {
  console.error('✗ 脚本异常：', e.message)
  process.exit(1)
})
