/**
 * 轻量数据存储层
 *
 * 取舍说明：省赛演示场景下引入数据库会增加部署复杂度与故障面。
 * 采用 JSON 文件持久化 + 内存缓存，单文件即可运行，迁移到 SQLite/MySQL 时
 * 只需替换本文件实现，上层路由无需改动（仓储层抽象）。
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { seedRecords } from './seed.js'
import { provinceOf } from './kb/regions.js'
import { CROPS } from './kb/diseases.js'
import { buildCarePlan } from './care-plan.js'

/** 演示环境内置「真实链路样例」批次号：便于识别、时间对齐与一键替换 */
export const DEMO_SAMPLE_BATCH = '2026.12-realcase-r1'
const SAMPLE_SEED_KEYS = {
  demoVerifiedCases: 'verifiedCases',
  demoFollowUps: 'followUps',
  demoOutcomeFeedback: 'outcomeFeedback',
  demoReviewReports: 'reviewReports'
}

const cropDisplayName = (id) => CROPS.find((c) => c.id === id)?.name || ''

/**
 * 地区过滤（分层回退）：州市精确 → 同省（时段内）→ 同省（全量）→ 全局。
 * 数据充足时按所选州市单独成池，切换地区才会得到不同的预警与排行；
 * 冷门地区样本不足时逐级回退到同省，避免空列表。
 * fullList 可选：时间窗口内无同省数据时，回退到同省的全量记录（忽略时段）。
 */
export const REGION_MIN_SAMPLES = 8
export const inRegion = (list, region, fullList) => {
  if (!region) return list
  const key = String(region).replace(/(市|州|县|区|盟|地区)$/g, '')
  const prov = provinceOf(region) || ''
  const exact = (r) => Boolean(key && String(r.region || '').includes(key))
  const sameProvince = (r) => Boolean(prov && provinceOf(String(r.region || '')) === prov)
  const match = (r) => exact(r) || sameProvince(r)
  const scopedExact = list.filter(exact)
  if (scopedExact.length >= REGION_MIN_SAMPLES) return scopedExact
  const scoped = list.filter(match)
  if (scoped.length) return scoped
  if (Array.isArray(fullList)) {
    const scopedAll = fullList.filter(match)
    if (scopedAll.length) return scopedAll
  }
  return list
}

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = path.join(__dirname, '../../.data')
const FILE = path.join(DATA_DIR, 'records.json')

let cache = null
let writeTimer = null

const ensureDir = () => {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true })
}

const load = () => {
  if (cache) return cache
  ensureDir()
  if (fs.existsSync(FILE)) {
    try {
      cache = JSON.parse(fs.readFileSync(FILE, 'utf-8'))
    } catch {
      cache = { records: [], consultations: [], nextId: 1 }
    }
  } else {
    // 首次启动注入演示数据（保证答辩现场即使零使用记录也有看板内容）
    cache = seedRecords()
    persist(true)
  }
  // 兼容旧数据文件：补齐新增集合，避免升级后写入报错
  if (!Array.isArray(cache.cropSubmissions)) cache.cropSubmissions = seedCropSubmissions()
  if (!Array.isArray(cache.records)) cache.records = []
  if (!Array.isArray(cache.consultations)) cache.consultations = []
  if (!Array.isArray(cache.users)) cache.users = seedUsers()
  if (!Array.isArray(cache.messages)) cache.messages = seedMessages()
  if (!Array.isArray(cache.consults)) cache.consults = []
  if (!Array.isArray(cache.reviewRequests)) cache.reviewRequests = []
  if (!Array.isArray(cache.diseaseSamples)) cache.diseaseSamples = []
  if (!Array.isArray(cache.aiKbEntries)) cache.aiKbEntries = []
  if (!Array.isArray(cache.reviewReports)) cache.reviewReports = []
  if (!Array.isArray(cache.carePlans)) cache.carePlans = []
  if (!Array.isArray(cache.verifiedCases)) cache.verifiedCases = []
  if (!Array.isArray(cache.followUps)) cache.followUps = []
  if (!Array.isArray(cache.outcomeFeedback)) cache.outcomeFeedback = []
  if (!cache.sessions) cache.sessions = {}
  if (typeof cache.nextId !== 'number') cache.nextId = 1
  ensureExperts(cache)
  ensureReviewer(cache)
  ensureAdmin(cache)
  // 旧数据口径回填：历史上没有 source 的记录，按 isDemo 归入 demo / live，
  // 保证"示例与演示不计入真实统计"在既有数据文件上立即生效
  let backfilled = false
  for (const r of cache.records) {
    if (!r.source) {
      r.source = r.isDemo ? 'demo' : 'live'
      backfilled = true
    }
    // 早期跨省演示测试数据既无 source 也无 isDemo，曾被上面这条规则回填成 live，
    // 结果在放大时间窗时冒充"真实上报"。正常记录由 createRecord 统一派生 isDemo 布尔值，
    // 因此"标成 live 但缺 isDemo"只可能是历史演示数据，统一归入演示口径（幂等自愈）。
    if (r.source === 'live' && typeof r.isDemo !== 'boolean') {
      r.source = 'demo'
      r.isDemo = true
      backfilled = true
    }
  }
  if (backfilled) persist(true)
  // 演示环境内置真实链路样例：注入 + 时间轴对齐 + 闭环样本补齐（幂等）
  ensureDemoSamples(cache)
  return cache
}

/** 专家团队演示数据（含擅长领域，用于按作物/地区推荐） */
export const EXPERT_SEEDS = [
  { id: 9001, account: '13800000001', nickname: '张启铭', title: '高级农艺师', specialty: ['三七', '重楼', '黄精'], region: '文山市' },
  { id: 9003, account: '13800000003', nickname: '李春兰', title: '植保专家', specialty: ['蓝莓', '草莓', '树莓'], region: '曲靖市' },
  { id: 9004, account: '13800000004', nickname: '王建国', title: '果树专家', specialty: ['柑橘', '芒果', '柠檬'], region: '保山市' },
  { id: 9005, account: '13800000005', nickname: '杨茶花', title: '茶叶专家', specialty: ['茶树', '滇红', '白茶'], region: '普洱市' },
  { id: 9006, account: '13800000006', nickname: '赵天禄', title: '经济林专家', specialty: ['核桃', '花椒', '天麻'], region: '昭通市' }
]

/** 老数据文件缺专家团队时自动补齐（保留原有用户） */
const ensureExperts = (db) => {
  let dirty = false
  for (const e of EXPERT_SEEDS) {
    const exist = db.users.find((u) => u.id === e.id)
    if (!exist) {
      const salt = crypto.randomBytes(8).toString('hex')
      db.users.push({
        id: e.id,
        account: e.account,
        salt,
        passwordHash: hashPassword('demo123', salt),
        nickname: e.nickname,
        role: 'expert',
        phone: e.account,
        email: '',
        wechatId: '',
        avatar: '',
        title: e.title,
        specialty: e.specialty,
        region: e.region,
        createdAt: '2026-10-01T08:00:00.000Z'
      })
      dirty = true
    } else if (exist.role === 'expert' && !Array.isArray(exist.specialty)) {
      // 老数据专家补充擅长领域字段
      exist.title = e.title
      exist.specialty = e.specialty
      exist.region = e.region
      dirty = true
    }
  }
  if (dirty) persist(true)
}

/**
 * 评审专用账号（赛事材料清单 10）：无需手机号/注册，评审从登录页一键进入。
 * 与演示农户/专家账号分开，避免评委的操作污染演示账号的档案与消息。
 * role=expert 只为让评委能打开农技站后台看闭环；破坏性运维仍由 admin 独占。
 */
export const REVIEWER_ID = 9099
export const REVIEWER_ACCOUNT = 'reviewer@ylnz.eval'

/** 懒创建：老数据文件升级后自动补齐，不改动既有用户 */
const ensureReviewer = (db) => {
  const exist = db.users.find((u) => u.id === REVIEWER_ID)
  if (exist) {
    if (exist.isReviewer !== true) {
      exist.isReviewer = true
      persist(true)
    }
    return exist
  }
  const salt = crypto.randomBytes(8).toString('hex')
  const reviewer = {
    id: REVIEWER_ID,
    account: REVIEWER_ACCOUNT,
    salt,
    // 评审入口不走密码登录；此口令仅用于占位，避免账号结构与其他用户不一致
    passwordHash: hashPassword(crypto.randomBytes(16).toString('hex'), salt),
    nickname: '评审专用',
    role: 'expert',
    phone: '',
    email: '',
    wechatId: '',
    avatar: '',
    title: '赛事评审体验账号',
    specialty: [],
    region: '文山市',
    isReviewer: true,
    createdAt: new Date().toISOString()
  }
  db.users.push(reviewer)
  persist(true)
  return reviewer
}

export const getReviewer = () => {
  const db = load()
  return db.users.find((u) => u.id === REVIEWER_ID && u.isReviewer === true) || null
}

/**
 * 独立运维管理员账号（重置脚本使用）：与演示专家账号分开，
 * 保证「演示专家只读」口径不被破坏，且评委不接触管理口令。
 */
export const ADMIN_ID = 9098
export const ADMIN_ACCOUNT = 'admin@ylnz.eval'

const ensureAdmin = (db) => {
  const exist = db.users.find((u) => u.id === ADMIN_ID)
  if (exist) return exist
  const salt = crypto.randomBytes(8).toString('hex')
  const admin = {
    id: ADMIN_ID,
    account: ADMIN_ACCOUNT,
    salt,
    // 口令由部署环境 ADMIN_PASSWORD 提供，默认演示口令；不写入前端
    passwordHash: hashPassword(process.env.ADMIN_PASSWORD || 'demo123', salt),
    nickname: '演示运维管理员',
    role: 'admin',
    phone: '',
    email: '',
    wechatId: '',
    avatar: '',
    title: '',
    specialty: [],
    region: '',
    createdAt: new Date().toISOString()
  }
  db.users.push(admin)
  persist(true)
  return admin
}

// ==================== 用户与认证 ====================

export const hashPassword = (pwd, salt) =>
  crypto.scryptSync(String(pwd), salt, 32).toString('hex')

export const findUserByAccount = (account) => {
  const db = load()
  const a = String(account || '').trim().toLowerCase()
  if (!a) return null
  return (
    db.users.find(
      (u) =>
        u.phone === a ||
        u.email === a ||
        u.wechatId === a ||
        u.account === a
    ) || null
  )
}

export const findUserById = (id) => {
  const db = load()
  return db.users.find((u) => u.id === Number(id)) || null
}

export const createUser = ({ account, password, nickname, role = 'user', phone = '', email = '', wechatId = '', title = '', specialty = [], region = '' }) => {
  const db = load()
  if (findUserByAccount(account)) throw new Error('该账号已注册，请直接登录')
  const salt = crypto.randomBytes(8).toString('hex')
  const user = {
    id: nextId(),
    account: String(account).trim().toLowerCase(),
    salt,
    passwordHash: hashPassword(password, salt),
    nickname: String(nickname || '新农友').trim() || '新农友',
    role,
    phone: String(phone).trim(),
    email: String(email).trim(),
    wechatId: String(wechatId).trim(),
    avatar: '',
    title: String(title).trim().slice(0, 20),
    specialty: Array.isArray(specialty)
      ? specialty.map((x) => String(x).trim().slice(0, 12)).filter(Boolean).slice(0, 8)
      : [],
    region: String(region).trim().slice(0, 20),
    createdAt: new Date().toISOString()
  }
  db.users.push(user)
  persist()
  return user
}

export const verifyPassword = (user, password) =>
  user && hashPassword(password, user.salt) === user.passwordHash

// ==================== 无状态签名令牌 ====================
/**
 * 采用 HMAC 签名令牌替代服务端会话表：
 * 线上托管可能运行多个服务实例，文件式会话仅存在于单实例，
 * 登录与后续请求落到不同实例会导致 401。
 * 无状态令牌任何实例均可本地验证，天然支持多实例/重启。
 */
const AUTH_SECRET =
  process.env.AUTH_SECRET || 'ylnz-auth-secret-2026-shanqu-demo-fixed-key'

const TOKEN_TTL = 90 * 24 * 3600 * 1000 // 90 天

const sign = (payload) =>
  crypto.createHmac('sha256', AUTH_SECRET).update(payload).digest('hex').slice(0, 32)

export const createSession = (userId) => {
  const exp = Date.now() + TOKEN_TTL
  const payload = `${Number(userId)}.${exp}`
  return `v1.${payload}.${sign(payload)}`
}

export const getUserByToken = (token) => {
  if (!token || !token.startsWith('v1.')) return null
  const parts = token.split('.')
  if (parts.length !== 4) return null
  const [, uid, exp, sig] = parts
  const payload = `${uid}.${exp}`
  // 防篡改校验 + 过期校验
  if (sign(payload) !== sig) return null
  if (Number(exp) < Date.now()) return null
  const user = findUserById(uid)
  return user || null
}

// 兼容旧接口：无状态令牌无需服务端注销（前端删 token 即可）
export const destroySession = () => true

export const updateUser = (id, patch) => {
  const db = load()
  const idx = db.users.findIndex((u) => u.id === Number(id))
  if (idx === -1) return null
  // 密码与角色不允许通过资料修改接口变更
  const safe = { ...patch }
  delete safe.passwordHash
  delete safe.salt
  delete safe.role
  delete safe.account
  if (safe.password) {
    safe.salt = crypto.randomBytes(8).toString('hex')
    safe.passwordHash = hashPassword(safe.password, safe.salt)
    delete safe.password
  }
  db.users[idx] = { ...db.users[idx], ...safe, updatedAt: new Date().toISOString() }
  persist()
  return publicUser(db.users[idx])
}

export const deleteUser = (id) => {
  const db = load()
  const idx = db.users.findIndex((u) => u.id === Number(id))
  if (idx === -1) return false
  // 注销用户：保留记录审计字段，但抹去个人资料
  db.users.splice(idx, 1)
  // 同步清理其消息（无状态令牌随用户删除自然失效）
  db.messages = db.messages.filter((m) => m.userId !== Number(id))
  persist()
  return true
}

/** 对外暴露的用户信息（去除敏感字段） */
export const publicUser = (u) =>
  u && {
    id: u.id,
    account: u.account,
    nickname: u.nickname,
    role: u.role,
    phone: u.phone,
    email: u.email,
    wechatId: u.wechatId,
    avatar: u.avatar,
    region: u.region,
    title: u.title || '',
    specialty: u.specialty || [],
    /** 评审专用账号标记：只用于前端展示徽标与落点分流，不作为任何权限提升依据 */
    isReviewer: u.isReviewer === true,
    createdAt: u.createdAt
  }

/** 演示账号：答辩时专家/农户双角色一键可演示 */
const seedUsers = () => {
  const mk = (id, account, password, nickname, role, extra = {}) => {
    const salt = crypto.randomBytes(8).toString('hex')
    return {
      id,
      account,
      salt,
      passwordHash: hashPassword(password, salt),
      nickname,
      role,
      phone: account,
      email: '',
      wechatId: '',
      avatar: '',
      region: '文山市',
      createdAt: '2026-10-01T08:00:00.000Z',
      ...extra
    }
  }
  return [
    mk(9001, '13800000001', 'demo123', '张专家', 'expert', { email: 'expert@shanqu.ai', region: '昭通市' }),
    mk(9002, '13800000002', 'demo123', '李农户', 'user')
  ]
}

// ==================== 站内消息 ====================
export const createMessage = (item) => {
  const db = load()
  const full = {
    id: nextId(),
    read: false,
    createdAt: new Date().toISOString(),
    ...item
  }
  db.messages.unshift(full)
  if (db.messages.length > 1000) db.messages.length = 1000
  persist()
  return full
}

export const listMessages = ({ userId, limit = 50 } = {}) => {
  const db = load()
  let list = db.messages
  if (userId) list = list.filter((m) => m.userId === Number(userId) || m.userId === 'all')
  // 预警发布防重：同一系统公告标题只保留最新一条，避免同等级重复推送刷屏
  const seen = new Set()
  list = list.filter((m) => {
    if (m.from !== 'system') return true
    const key = `sys|${m.title}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  return { total: list.length, items: list.slice(0, limit) }
}

/** 查询某标题最近一次系统公告（发布冷却期判定用） */
export const findRecentSystemMessage = (title, withinMs = 24 * 3600 * 1000) => {
  const db = load()
  const cutoff = Date.now() - withinMs
  return db.messages.find(
    (m) => m.from === 'system' && m.title === title &&
      new Date(m.createdAt).getTime() >= cutoff
  ) || null
}

export const markMessageRead = (id, userId) => {
  const db = load()
  const m = db.messages.find((x) => x.id === Number(id) && (x.userId === Number(userId) || x.userId === 'all'))
  if (!m) return null
  m.read = true
  persist()
  return m
}

export const markAllRead = (userId) => {
  const db = load()
  let n = 0
  for (const m of db.messages) {
    if (!m.read && (m.userId === Number(userId) || m.userId === 'all')) {
      m.read = true
      n++
    }
  }
  if (n) persist()
  return n
}

/** 清理我的消息：不传 ids 清空全部（本人私信 + 公告对本人不可见），传 ids 只删指定消息 */
export const clearMessages = (userId, ids) => {
  const db = load()
  const uid = Number(userId)
  const before = db.messages.length
  const idSet = Array.isArray(ids) && ids.length ? new Set(ids.map(Number)) : null
  db.messages = db.messages.filter((m) => {
    // 只考虑「属于我的」消息：本人私信或全员公告
    const mine = m.userId === uid || m.userId === 'all'
    if (!mine) return true
    if (idSet) return !idSet.has(Number(m.id))
    return m.userId !== uid
  })
  persist()
  return before - db.messages.length
}

/** 专家已发送消息列表（私信 + 全员公告） */
export const listSentMessages = () => {
  const db = load()
  const items = db.messages.filter((m) => m.from === 'expert')
  return { total: items.length, items }
}

/** 删除一条已发送消息（含各用户收件箱中的副本） */
export const deleteSentMessage = (id) => {
  const db = load()
  const idx = db.messages.findIndex((m) => m.id === Number(id) && m.from === 'expert')
  if (idx === -1) return false
  db.messages.splice(idx, 1)
  persist()
  return true
}

export const unreadCount = (userId) => {
  const db = load()
  return db.messages.filter((m) => !m.read && (m.userId === Number(userId) || m.userId === 'all')).length
}

/** 所有专家账号 id（用于把农户提问推送到专家端） */
export const listExpertIds = () => {
  const db = load()
  return db.users.filter((u) => u.role === 'expert').map((u) => u.id)
}

/** 专家团队（含擅长领域） */
export const listExperts = () => {
  const db = load()
  return db.users.filter((u) => u.role === 'expert')
}

/** 农户提问 → 推送给所有专家（专家端消息中心可见） */
export const notifyExpertsAsk = ({ user, question, cropName, region }) => {
  const ids = listExpertIds()
  const who = user ? user.nickname || user.account : '游客农户'
  const prefix = [cropName, region].filter(Boolean).join(' · ')
  const title = `${who} 向您提问`
  const content = `${prefix ? `【${prefix}】` : ''}${String(question).slice(0, 300)}`
  return ids.map((id) =>
    createMessage({ userId: id, from: 'user', fromId: user?.id, fromName: who, title, content })
  )
}

/** 灾害预警公告 → 推送给全员（专家端与农户端都收到） */
export const broadcastAlert = ({ title, content }) => {
  return createMessage({ userId: 'all', from: 'system', fromName: '平台公告', title, content })
}

// ==================== 专家咨询 / 人工复核 ====================

/** 农户向指定专家发起咨询 */
export const saveConsult = (item) => {
  const db = load()
  const full = {
    id: nextId(),
    status: 'pending',
    reply: '',
    createdAt: new Date().toISOString(),
    ...item
  }
  db.consults.unshift(full)
  persist()
  return full
}

export const listConsults = ({ expertId, userId, status } = {}) => {
  const db = load()
  return db.consults.filter((c) => {
    if (expertId && c.expertId !== Number(expertId)) return false
    if (userId && c.userId !== Number(userId)) return false
    if (status && c.status !== status) return false
    return true
  })
}

export const updateConsult = (id, patch) => {
  const db = load()
  const c = db.consults.find((x) => x.id === Number(id))
  if (!c) return null
  Object.assign(c, patch)
  persist()
  return c
}

/** 删除一条农户咨询（管理端清理用） */
export const deleteConsult = (id) => {
  const db = load()
  const idx = db.consults.findIndex((x) => x.id === Number(id))
  if (idx === -1) return false
  db.consults.splice(idx, 1)
  persist()
  return true
}

/** 农户对诊断结果发起人工复核（复核工单表） */
export const saveReviewRequest = (item) => {
  const db = load()
  const full = {
    id: nextId(),
    status: 'pending',
    opinion: '',
    expertId: null,
    // 工单扩展字段：图片 / AI 初诊结论 / 置信度 / 专家复核结果 / 完成时间
    image: '',
    aiDisease: '',
    aiConfidence: null,
    outcome: null,
    finalDisease: '',
    expertName: '',
    completedAt: null,
    createdAt: new Date().toISOString(),
    ...item
  }
  db.reviewRequests.unshift(full)
  persist()
  return full
}

export const listReviewRequests = ({ userId, status } = {}) => {
  const db = load()
  return db.reviewRequests.filter((r) => {
    if (userId && r.userId !== Number(userId)) return false
    if (status && r.status !== status) return false
    return true
  })
}

export const updateReviewRequest = (id, patch) => {
  const db = load()
  const r = db.reviewRequests.find((x) => x.id === Number(id))
  if (!r) return null
  Object.assign(r, patch)
  persist()
  return r
}

export const deleteReviewRequest = (id) => {
  const db = load()
  const before = db.reviewRequests.length
  db.reviewRequests = db.reviewRequests.filter((x) => x.id !== Number(id))
  persist()
  return before - db.reviewRequests.length
}

const seedMessages = () => [
  {
    id: 9101,
    userId: 9002,
    from: 'expert',
    fromName: '张专家',
    title: '关于您提交的三七根腐病问诊',
    content:
      '您上周上传的病株照片我已复核：根部分泌物呈褐色、须根腐烂程度判断准确。补充两点：① 高温高湿期建议增施枯草芽孢杆菌进行生物防治；② 是否需要再次处理、药剂选择与安全间隔期，请以现行农药标签及当地植保站指导为准，不自行加大用量。如有新症状随时拍照给我。',
    read: false,
    createdAt: '2026-10-24T09:30:00.000Z'
  },
  {
    id: 9102,
    userId: 9002,
    from: 'expert',
    fromName: '张专家',
    title: '审核结果：鲁甸青花椒已收录',
    content: '您所在合作社提交的「鲁甸青花椒」已通过资料核验，正式并入云南地区作物图谱，感谢共建！',
    read: true,
    createdAt: '2026-10-13T10:06:00.000Z'
  },
  {
    id: 9103,
    userId: 'all',
    from: 'system',
    fromName: '平台公告',
    title: '寒潮预警：未来一周注意防冻',
    content: '气象台发布寒潮蓝色预警，滇东北高海拔茶区、苹果园需提前熏烟防霜、培土护根。',
    read: false,
    createdAt: '2026-10-26T18:00:00.000Z'
  }
]
const persist = (immediate = false) => {
  if (writeTimer) clearTimeout(writeTimer)
  const write = () => {
    ensureDir()
    fs.writeFileSync(FILE, JSON.stringify(cache, null, 2), 'utf-8')
  }
  if (immediate) write()
  else writeTimer = setTimeout(write, 300)
}

const nextId = () => {
  const db = load()
  const id = db.nextId++
  persist()
  return id
}

/**
 * 首次启动注入的作物提交演示数据
 * 目的：答辩时审核后台一进去就有内容可展示，避免「空白列表说服力弱」
 */
const seedCropSubmissions = () => [
  {
    id: 1,
    name: '鲁甸青花椒',
    alias: '九叶青、顶坛花椒',
    province: '云南',
    altitude: '1400–1900m',
    season: '7–9月',
    emoji: '🌿',
    desc: '昭通鲁甸江边河谷地带特色香料，颗粒饱满、麻味浓烈、香气持久，国家地理标志产品。',
    pests: '蚜虫、花椒锈病、流胶病',
    submitter: '鲁甸县花椒种植合作社',
    contact: 'demo@shanqu.ai',
    status: 'approved',
    note: '资料完整，符合云南高原特色经济作物收录标准。',
    reviewer: '专家审核组',
    createdAt: '2026-10-12T09:20:00.000Z',
    reviewedAt: '2026-10-13T10:05:00.000Z'
  },
  {
    id: 2,
    name: '元江芦荟',
    alias: '库拉索芦荟',
    province: '云南',
    altitude: '400–900m',
    season: '全年可采',
    emoji: '🪴',
    desc: '元江干热河谷规模化种植，叶肉厚、多糖含量高，主要用于日化与食品原料。',
    pests: '根腐病、黑斑病、介壳虫',
    submitter: '元江热区农业服务中心',
    contact: 'demo2@shanqu.ai',
    status: 'pending',
    note: '',
    reviewer: '',
    createdAt: '2026-10-20T14:32:00.000Z',
    reviewedAt: ''
  },
  {
    id: 3,
    name: '景谷芒果',
    alias: '三年芒',
    province: '云南',
    altitude: '600–1200m',
    season: '5–8月',
    emoji: '🥭',
    desc: '普洱景谷河谷芒果，早熟、香气足，但信息待补充。',
    pests: '炭疽病',
    submitter: '个人农户',
    contact: '',
    status: 'rejected',
    note: '缺少适宜海拔与病虫害资料，建议补充后重新提交。',
    reviewer: '专家审核组',
    createdAt: '2026-10-08T08:00:00.000Z',
    reviewedAt: '2026-10-09T16:40:00.000Z'
  }
]

// ==================== 诊断记录 ====================
/**
 * 记录来源口径（评审 P0-2）：所有统计、预警、看板、复盘统一按来源过滤。
 *   example         站内「示例病叶」一键体验 —— 不计入真实口径
 *   demo            演示种子数据集 —— 不计入真实口径
 *   live            用户真实上传/描述产生的诊断 —— 计入
 *   expert_verified 专家复核确认过 —— 计入
 * isDemo 只作为旧数据兼容派生字段，不信任客户端直传。
 */
export const RECORD_SOURCES = ['example', 'demo', 'live', 'expert_verified']
export const normalizeSource = (raw) => (RECORD_SOURCES.includes(raw) ? raw : 'live')
/** 是否属于「真实口径」；兼容没有 source 的旧记录（按 isDemo 判断） */
export const isRealRecord = (r) => {
  if (r?.source) return r.source === 'live' || r.source === 'expert_verified'
  return !r?.isDemo
}

export const createRecord = (record) => {
  const db = load()
  const source = normalizeSource(record.source)
  const full = {
    id: nextId(),
    createdAt: new Date().toISOString(),
    ...record,
    // 来源由服务端定稿并派生 isDemo，避免客户端伪造口径
    source,
    isDemo: source === 'example' || source === 'demo'
  }
  db.records.unshift(full)
  if (db.records.length > 2000) db.records.length = 2000
  persist()
  return full
}

export const listRecords = ({ cropId, limit = 50, offset = 0, userId, days, region, scope = 'all' } = {}) => {
  const db = load()
  let list = db.records
  if (scope === 'live') list = list.filter(isRealRecord)
  if (cropId) list = list.filter((r) => r.cropId === cropId)
  if (userId) list = list.filter((r) => r.userId === userId)
  if (days) {
    const since = Date.now() - days * 24 * 3600 * 1000
    list = list.filter((r) => new Date(r.createdAt).getTime() >= since)
  }
  list = inRegion(list, region, db.records)
  return {
    total: list.length,
    items: list.slice(offset, offset + limit)
  }
}

export const getRecord = (id) => {
  const db = load()
  return db.records.find((r) => r.id === Number(id)) || null
}

export const updateRecord = (id, patch) => {
  const db = load()
  const idx = db.records.findIndex((r) => r.id === Number(id))
  if (idx === -1) return null
  db.records[idx] = { ...db.records[idx], ...patch, updatedAt: new Date().toISOString() }
  persist()
  return db.records[idx]
}

/**
 * 清理「孤儿处置计划」：诊断记录已不存在，计划却还留在 carePlans 里。
 * 首页「今日农事待办」会按计划生成 /care/:recordId 链接，点进去必然 404。
 * 返回被清掉的条数，便于 /api/demo/cleanup 汇报。
 */
export const pruneOrphanCarePlans = (db) => {
  if (!Array.isArray(db.carePlans) || !db.carePlans.length) return 0
  // 归属映射：诊断记录不存在，或记录归属被整理（tidyDemoPersona）后与计划归属不一致，
  // 都会让「今日农事待办」生成 /care/:recordId 死链，必须一并剔除。
  const owners = new Map((db.records || []).map((r) => [String(r.id), String(r.userId)]))
  const before = db.carePlans.length
  db.carePlans = db.carePlans.filter((p) => {
    const owner = owners.get(String(p.recordId))
    return owner !== undefined && String(p.userId) === owner
  })
  return before - db.carePlans.length
}

export const deleteRecord = (id) => {
  const db = load()
  const idx = db.records.findIndex((r) => r.id === Number(id))
  if (idx === -1) return false
  db.records.splice(idx, 1)
  // 同步移除该记录的 7 天处置计划，避免残留死链
  db.carePlans = (db.carePlans || []).filter((p) => String(p.recordId) !== String(id))
  persist()
  return true
}

/** 一键清空全部诊断记录（管理后台用） */
export const clearRecords = () => {
  const db = load()
  const n = db.records.length
  db.records = []
  db.carePlans = []
  persist()
  return n
}

// ==================== 演示数据层（与真实业务库分离） ====================
/**
 * 演示数据集只在「含演示数据」口径参与图表展示，绝不进入真实统计、预警评级与 AI 复盘。
 * 与 /api/demo/reset 的区别：reset 会把模板写进业务库；这里始终只读、不落库、不冒充真实疫情。
 * 时间轴按原始分布等比平移到最近 29 天，避免演示集因日期过旧而画出空趋势；
 * 响应中带 demoTimeRemapped 标记，前端徽标必须说明这一点。
 */
let demoLayerCache = null
const DEMO_LAYER_SPAN_DAYS = 29
export const getDemoLayerRecords = () => {
  if (demoLayerCache) return demoLayerCache
  const seedPath = path.join(__dirname, 'demo-seed.json')
  if (!fs.existsSync(seedPath)) {
    demoLayerCache = []
    return demoLayerCache
  }
  try {
    const seed = JSON.parse(fs.readFileSync(seedPath, 'utf-8'))
    const raw = Array.isArray(seed.records) ? seed.records : []
    const ts = raw.map((r) => new Date(r.createdAt).getTime()).filter(Number.isFinite)
    const min = ts.length ? Math.min(...ts) : Date.now()
    const max = ts.length ? Math.max(...ts) : Date.now()
    const span = Math.max(1, max - min)
    const now = Date.now()
    demoLayerCache = raw.map((r, i) => {
      const t = new Date(r.createdAt).getTime()
      // 原始记录越新，平移后越靠近今天；无有效时间时按序号均匀分布
      const offset = Number.isFinite(t) ? (max - t) / span : i / Math.max(1, raw.length)
      const remapped = new Date(now - offset * DEMO_LAYER_SPAN_DAYS * 86400000).toISOString()
      return {
        ...r,
        id: 90000000 + i, // 与业务库 ID 段隔离，避免演示记录点开串到真实记录
        createdAt: remapped,
        source: 'demo',
        isDemo: true,
        __demoLayer: true
      }
    })
  } catch {
    demoLayerCache = []
  }
  return demoLayerCache
}

// ==================== 演示环境内置真实链路样例 ====================
/**
 * 赛事演示环境需要「近 14 天有足够真实口径样本」才能展示确定性预警与看板，
 * 又不能把示例/演示数据混进真实统计口径。做法：
 *  1) 样例独立存于 demo-seed.json 的 demoSampleRecords，注入业务库时 source=live、
 *     带 seedBatch 标识；不进入 getDemoLayerRecords() 的只读演示层，避免口径重复计数。
 *  2) 启动时把样例整体平移到最近 13 天内，保证评委任何时候打开都落在预警时间窗。
 *  3) 闭环（复核案例/复诊/转归反馈/复盘报告/7 天计划）同步补齐，避免模块空态。
 * 全部字段来自 seed 模板，不编造药剂、剂量或疗效结论。
 */
const readSampleSeed = () => {
  const seedPath = path.join(__dirname, 'demo-seed.json')
  if (!fs.existsSync(seedPath)) return null
  try {
    return JSON.parse(fs.readFileSync(seedPath, 'utf-8'))
  } catch (e) {
    console.warn('[demoSamples] 模板解析失败，跳过样例注入', e?.message)
    return null
  }
}

/** 时间轴对齐：样例最晚时间超过 12 小时前即整体平移，保持内部相对分布不变 */
export const alignDemoSamples = (db) => {
  const samples = (db.records || []).filter((r) => r.seedBatch === DEMO_SAMPLE_BATCH)
  if (!samples.length) return 0
  const newest = Math.max(...samples.map((r) => new Date(r.createdAt).getTime()).filter(Number.isFinite))
  if (!Number.isFinite(newest)) return 0
  if (Date.now() - newest <= 12 * 3600 * 1000) return 0
  const shift = Date.now() - 4 * 3600 * 1000 - newest
  for (const r of samples) {
    r.createdAt = new Date(new Date(r.createdAt).getTime() + shift).toISOString()
  }
  for (const key of Object.values(SAMPLE_SEED_KEYS)) {
    for (const item of db[key] || []) {
      if (item.seedBatch === DEMO_SAMPLE_BATCH && item.createdAt) {
        item.createdAt = new Date(new Date(item.createdAt).getTime() + shift).toISOString()
      }
    }
  }
  return Math.round(shift / 3600000)
}

/** 7 天计划按当天日期与当前规则版本现场生成，保证首页今日待办始终有效 */
const ensureDemoCarePlans = (db, seed) => {
  const anchors = Array.isArray(seed.demoCarePlanAnchors) ? seed.demoCarePlanAnchors : []
  const samples = (db.records || []).filter((r) => r.seedBatch === DEMO_SAMPLE_BATCH)
  if (!anchors.length || !samples.length) return
  const forecast = {
    source: '演示气象样例（与 Open-Meteo 字段口径一致）',
    days: [10, 20, 35, 15, 45, 25, 10].map((rainProb, i) => ({
      day: `D${i}`, cond: rainProb >= 50 ? '小雨' : '多云', rainProb,
      tempLow: 12 + i % 3, tempHigh: 22 + i % 4, humidity: 55 + rainProb / 3
    }))
  }
  if (!Array.isArray(db.carePlans)) db.carePlans = []
  db.carePlans = db.carePlans.filter((p) => p.seedBatch !== DEMO_SAMPLE_BATCH)
  for (const pct of anchors) {
    const rec = samples[Math.floor(samples.length * (Number(pct) / 100))]
    if (!rec) continue
    const plan = buildCarePlan({ record: rec, forecast })
    db.carePlans.push({
      ...plan,
      userId: String(rec.userId),
      seedBatch: DEMO_SAMPLE_BATCH,
      updatedAt: new Date().toISOString()
    })
  }
}

/**
 * 演示人物整理（第三轮复评 P0-3）：
 * 李农户（9002，文山市，加入日期 2026-10-01）只保留文山市、且不早于加入日期的记录；
 * 跨州市的旧演示记录改归虚构角色，避免「一个文山农户有 19 个地区、9 月就有记录」。
 * 只处理非模拟批次的旧演示记录，按条件判定因此可重复执行。
 */
const REMOTE_PERSONAS = ['u_2003', 'u_3001', 'u_3003', 'u_1013', 'u_1007', 'u_3002']
const tidyDemoPersona = (db) => {
  const joined = Date.parse('2026-10-02T00:00:00Z')
  let changed = 0
  for (const r of db.records || []) {
    if (r.seedBatch === DEMO_SAMPLE_BATCH || String(r.userId) !== '9002') continue
    if (r.region && r.region !== '文山市') {
      r.userId = REMOTE_PERSONAS[Number(r.id) % REMOTE_PERSONAS.length]
      changed++
    } else {
      const t = Date.parse(r.createdAt)
      if (Number.isFinite(t) && t < joined) {
        r.createdAt = new Date(joined + (Number(r.id) % 20) * 86400000).toISOString()
        changed++
      }
    }
  }
  return changed
}

/** 幂等注入：每次进程启动/演示重置后调用，重复执行不会叠加 */
export const ensureDemoSamples = (db) => {
  const seed = readSampleSeed()
  if (!seed) return { injected: 0, shiftedHours: 0 }
  const samples = Array.isArray(seed.demoSampleRecords) ? seed.demoSampleRecords : []
  let injected = 0
  if (samples.length) {
    const rest = (db.records || []).filter((r) => r.seedBatch !== DEMO_SAMPLE_BATCH)
    // 业务模拟病例统一标 demo：真实口径（live）只认经授权的真实上报
    db.records = [...rest, ...samples.map((r) => ({ ...r, source: 'demo', isDemo: true, seedBatch: DEMO_SAMPLE_BATCH }))]
    injected = samples.length
  }
  for (const [seedKey, dbKey] of Object.entries(SAMPLE_SEED_KEYS)) {
    const items = Array.isArray(seed[seedKey]) ? seed[seedKey] : []
    if (!Array.isArray(db[dbKey])) db[dbKey] = []
    const rest = db[dbKey].filter((x) => x.seedBatch !== DEMO_SAMPLE_BATCH)
    db[dbKey] = [
      ...items.map((it) => ({ createdAt: new Date().toISOString(), ...it })),
      ...rest
    ]
  }
  const tidied = tidyDemoPersona(db)
  // 人物归属整理可能让历史计划与记录错配，先清掉再按锚点重建，避免首页待办死链
  const pruned = pruneOrphanCarePlans(db)
  ensureDemoCarePlans(db, seed)
  const shiftedHours = alignDemoSamples(db)
  if (injected || shiftedHours || tidied || pruned) persist(true)
  return { injected, shiftedHours, tidied, pruned }
}

// ==================== 统计聚合 ====================
export const getStats = ({ days = 30, cropId, region, excludeDemo = true, scope } = {}) => {
  // 防御层：trend 逐日构造，days 必须有限且有上界，避免异常参数撑爆内存
  const safeDays = Number.isFinite(days) && days > 0 ? Math.min(365, Math.floor(days)) : 30
  const db = load()
  const since = Date.now() - safeDays * 24 * 3600 * 1000
  const effectiveScope = scope || (excludeDemo ? 'live' : 'all')
  // all 口径才合并独立演示数据集；live 口径与预警/复盘完全看不到它
  const demoLayer = effectiveScope === 'all' ? getDemoLayerRecords() : []
  const rawAll = [...db.records, ...demoLayer]
  // 区域三级回退池必须与当前口径同源：live 口径绝不能回退到演示/示例记录，
  // 否则切换地区后「真实上报」会被演示病例污染（真实上报 0 的口径失守）。
  const scopeAll = effectiveScope === 'live'
    ? rawAll.filter(isRealRecord)
    : effectiveScope === 'simulation'
      ? rawAll.filter((r) => r.seedBatch === DEMO_SAMPLE_BATCH && r.source === 'demo')
      : rawAll
  let records = scopeAll.filter((r) => new Date(r.createdAt).getTime() >= since)
  if (cropId) records = records.filter((r) => r.cropId === cropId)
  // 区域过滤：州市 → 同省（时段内）→ 同省（全量）→ 全局，回退池已按口径约束。
  // live 是「真实上报」统计，不能像演示口径那样用忽略时间窗的全量回退把历史记录拉来凑数，
  // 否则切换地区后会出现真实上报 > 0 的假象（真实口径下近 N 天没有就是没有）。
  const regionFallbackPool = effectiveScope === 'live' ? null : scopeAll
  records = inRegion(records, region, regionFallbackPool)

  // 病害排行
  const diseaseCount = new Map()
  for (const r of records) {
    const name = r.diagnosis?.results?.[0]?.name
    if (name) diseaseCount.set(name, (diseaseCount.get(name) || 0) + 1)
  }
  const topDiseases = [...diseaseCount.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 20)

  // 按天趋势
  const dayMap = new Map()
  for (let i = safeDays - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000)
    const key = d.toISOString().slice(0, 10)
    dayMap.set(key, 0)
  }
  for (const r of records) {
    const key = new Date(r.createdAt).toISOString().slice(0, 10)
    if (dayMap.has(key)) dayMap.set(key, dayMap.get(key) + 1)
  }
  const trend = [...dayMap.entries()].map(([date, count]) => ({ date, count }))

  // 作物分布
  const cropMap = new Map()
  for (const r of records) {
    cropMap.set(r.cropId, (cropMap.get(r.cropId) || 0) + 1)
  }
  const cropDist = [...cropMap.entries()].map(([id, count]) => ({ cropId: id, count }))

  // 区域分布（按县）
  const regionMap = new Map()
  for (const r of records) {
    const region = r.region || '未标注'
    regionMap.set(region, (regionMap.get(region) || 0) + 1)
  }
  const regions = [...regionMap.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)

  // 置信度分布
  const confBuckets = { high: 0, medium: 0, low: 0 }
  for (const r of records) {
    const lvl = r.diagnosis?.results?.[0]?.confidenceLevel
    if (lvl && confBuckets[lvl] !== undefined) confBuckets[lvl]++
  }

  // 需人工复核占比
  const escalated = records.filter((r) => r.gate?.needHumanReview).length

  // 第三轮复评 P1-3：在同一份最终记录集上按来源分组，保证 real+simulation+demoLayer+otherDemo=total。
  // 不能分多次 getStats 再相加 —— 各口径会走不同的区域分层回退路径，数字不可加。
  const isSimulation = (r) => r.seedBatch === DEMO_SAMPLE_BATCH && r.source === 'demo'
  const isDemoLayer = (r) => r.__demoLayer === true
  const breakdown = {
    real: records.filter(isRealRecord).length,
    simulation: records.filter(isSimulation).length,
    demoLayer: records.filter(isDemoLayer).length,
    otherDemo: records.filter((r) => !isRealRecord(r) && !isSimulation(r) && !isDemoLayer(r)).length,
    kpiTotal: records.length
  }
  // 演示排除数同样取自最终记录集，避免与 total / breakdown 不同源
  const demoCount = records.filter((r) => !isRealRecord(r)).length

  return {
    total: records.length,
    days: safeDays,
    breakdown,
    demoCount,
    scope: effectiveScope,
    /** 该口径为模拟演练，前端必须显著标识，不得称「真实诊断」 */
    simulated: effectiveScope === 'simulation',
    /** 独立演示数据集条数（只读、不落库） */
    demoLayerCount: demoLayer.length,
    /** 演示集时间轴已对齐到最近 29 天，仅用于展示，不代表历史真实发生时间 */
    demoTimeRemapped: demoLayer.length > 0,
    topDiseases,
    trend,
    cropDist,
    regions,
    confBuckets,
    escalated,
    escalatedRate: records.length ? Number((escalated / records.length * 100).toFixed(1)) : 0,
    avgConfidence: records.length
      ? Number(
          (
            records.reduce((s, r) => s + (r.diagnosis?.results?.[0]?.confidence || 0), 0) /
            records.length
          ).toFixed(2)
        )
      : 0
  }
}

// ==================== 7 天农事处置计划 ====================
/** 计划按「记录 + 用户」隔离；状态只允许 pending/done/delayed/question */
export const loadAllCarePlans = () => {
  const db = load()
  return Array.isArray(db.carePlans) ? db.carePlans : []
}

export const getCarePlan = (recordId, userId) => {
  const db = load()
  return (db.carePlans || []).find(
    (p) => String(p.recordId) === String(recordId) && String(p.userId) === String(userId)
  ) || null
}

export const saveCarePlan = (plan, userId) => {
  const db = load()
  if (!Array.isArray(db.carePlans)) db.carePlans = []
  const full = { ...plan, userId: String(userId), updatedAt: new Date().toISOString() }
  const idx = db.carePlans.findIndex(
    (p) => String(p.recordId) === String(plan.recordId) && String(p.userId) === String(userId)
  )
  if (idx >= 0) db.carePlans[idx] = full
  else db.carePlans.push(full)
  persist()
  return full
}

export const updateCareDay = (recordId, userId, day, patch) => {
  const db = load()
  const plan = (db.carePlans || []).find(
    (p) => String(p.recordId) === String(recordId) && String(p.userId) === String(userId)
  )
  if (!plan) return null
  const item = (plan.items || []).find((x) => Number(x.day) === Number(day))
  if (!item) return null
  Object.assign(item, patch)
  plan.updatedAt = new Date().toISOString()
  persist()
  return plan
}

// ==================== 专家复核案例（带审核标记） ====================
/**
 * 专家纠正标签 + 圈选病斑后沉淀的案例。
 * reviewStatus 只表示「经过人工复核」，不表示该案例是模型评测金标准，
 * 也不写入真实诊断统计（真实口径只认 records 里的 live 记录）。
 */
export const saveVerifiedCase = (item) => {
  const db = load()
  if (!Array.isArray(db.verifiedCases)) db.verifiedCases = []
  const full = {
    id: nextId(),
    source: 'expert_verified',
    reviewStatus: 'expert_verified',
    createdAt: new Date().toISOString(),
    ...item
  }
  // 同一工单重新复核时覆盖旧案例，避免重复入库
  const idx = db.verifiedCases.findIndex((c) => String(c.reviewRequestId) === String(full.reviewRequestId))
  if (idx >= 0) db.verifiedCases[idx] = full
  else db.verifiedCases.unshift(full)
  if (db.verifiedCases.length > 200) db.verifiedCases.length = 200
  persist()
  return full
}

export const listVerifiedCases = ({ userId } = {}) => {
  const db = load()
  const list = Array.isArray(db.verifiedCases) ? db.verifiedCases : []
  return userId ? list.filter((c) => String(c.userId) === String(userId)) : list
}

// ==================== 复诊照片对比 ====================
/** change 只允许 improved / stable / worse；状态由农户自评，不冒充模型识别结论 */
export const saveFollowUp = (item) => {
  const db = load()
  if (!Array.isArray(db.followUps)) db.followUps = []
  const full = { id: nextId(), createdAt: new Date().toISOString(), ...item }
  db.followUps.unshift(full)
  if (db.followUps.length > 300) db.followUps.length = 300
  persist()
  return full
}

export const listFollowUps = ({ recordId, userId } = {}) => {
  const db = load()
  let list = Array.isArray(db.followUps) ? db.followUps : []
  if (userId) list = list.filter((f) => String(f.userId) === String(userId))
  if (recordId) list = list.filter((f) => String(f.recordId) === String(recordId))
  return list
}

// ==================== 转归回流知识库（农户授权 → 专家审核 → 并入检索语料） ====================
/**
 * 边界：授权只生成「候选条目」，status=pending 时不进入知识库检索语料，
 * 不改变 records 的 source 口径，也不计入任何真实诊断/预警统计。
 */
export const saveOutcomeFeedback = (item) => {
  const db = load()
  if (!Array.isArray(db.outcomeFeedback)) db.outcomeFeedback = []
  // 同一条复诊记录只允许授权一次，避免重复入库刷屏
  const exist = db.outcomeFeedback.find((x) => String(x.followUpId) === String(item.followUpId))
  if (exist) return { item: exist, duplicated: true }
  const full = {
    id: nextId(),
    status: 'pending',
    createdAt: new Date().toISOString(),
    ...item
  }
  db.outcomeFeedback.unshift(full)
  if (db.outcomeFeedback.length > 300) db.outcomeFeedback.length = 300
  persist()
  return { item: full, duplicated: false }
}

export const getOutcomeFeedback = (id) => {
  const db = load()
  return (db.outcomeFeedback || []).find((x) => String(x.id) === String(id)) || null
}

export const listOutcomeFeedback = ({ userId, status } = {}) => {
  const db = load()
  let list = db.outcomeFeedback || []
  if (userId) list = list.filter((x) => String(x.userId) === String(userId))
  if (status) list = list.filter((x) => x.status === status)
  return list
}

/** 已审核通过的条目：服务重启后重新并入检索语料 */
export const listApprovedOutcomeFeedback = () =>
  (load().outcomeFeedback || []).filter((x) => x.status === 'approved' && x.entry)

export const updateOutcomeFeedback = (id, patch) => {
  const db = load()
  const it = (db.outcomeFeedback || []).find((x) => String(x.id) === String(id))
  if (!it) return null
  Object.assign(it, patch, { updatedAt: new Date().toISOString() })
  persist()
  return it
}

// ==================== 问答历史 ====================
export const saveConsultation = (item) => {
  const db = load()
  db.consultations.unshift({ id: nextId(), createdAt: new Date().toISOString(), ...item })
  if (db.consultations.length > 500) db.consultations.length = 500
  persist()
  return db.consultations[0]
}

export const listConsultations = (limit = 20) => {
  const db = load()
  return db.consultations.slice(0, limit)
}

/** 按用户查询历史问答（登录用户的"历史问答记录"标签页） */
export const listConsultationsByUser = (userId, limit = 50) => {
  const db = load()
  return db.consultations.filter((c) => c.userId === userId).slice(0, limit)
}

// ==================== 作物百科：用户提交与专家审核 ====================
export const createCropSubmission = (item) => {
  const db = load()
  const full = {
    id: nextId(),
    status: 'pending',
    note: '',
    reviewer: '',
    createdAt: new Date().toISOString(),
    reviewedAt: '',
    ...item
  }
  db.cropSubmissions.unshift(full)
  persist()
  return full
}

export const listCropSubmissions = ({ status, province, limit = 100 } = {}) => {
  const db = load()
  let list = db.cropSubmissions
  if (status && status !== 'all') list = list.filter((r) => r.status === status)
  if (province) list = list.filter((r) => r.province === province)
  return {
    total: list.length,
    items: list.slice(0, limit)
  }
}

export const getCropSubmission = (id) => {
  const db = load()
  return db.cropSubmissions.find((r) => r.id === Number(id)) || null
}

export const reviewCropSubmission = (id, { status, note = '', reviewer = '专家审核组' } = {}) => {
  const db = load()
  const idx = db.cropSubmissions.findIndex((r) => r.id === Number(id))
  if (idx === -1) return null
  db.cropSubmissions[idx] = {
    ...db.cropSubmissions[idx],
    status,
    note,
    reviewer,
    reviewedAt: new Date().toISOString()
  }
  persist()
  return db.cropSubmissions[idx]
}

export const deleteCropSubmission = (id) => {
  const db = load()
  const idx = db.cropSubmissions.findIndex((r) => r.id === Number(id))
  if (idx === -1) return false
  db.cropSubmissions.splice(idx, 1)
  persist()
  return true
}

/** 州市名归一化：去掉 行政区后缀 与 自治 前缀，便于「红河州」vs「红河州屏边县」类模糊匹配 */
const normRegion = (s = '') =>
  String(s).replace(/自治州|自治县|地区|州|市|县|区/g, '')

/** 州市匹配：归一化后互相包含即视为同一产区 */
const regionMatch = (a, b) => {
  if (!a || !b) return false
  const x = normRegion(a)
  const y = normRegion(b)
  return !!x && !!y && (x.includes(y) || y.includes(x))
}

/** 已通过审核的作物（进入地区作物百科） */
export const listApprovedCrops = (province, region) => {
  const db = load()
  return db.cropSubmissions.filter((r) => {
    if (r.status !== 'approved') return false
    if (province && r.province !== province) return false
    // 州市级过滤：填了州市的共建作物只在对应产区展示，避免「选了 A 市却出现 B 市特产」
    if (region && r.city && !regionMatch(r.city, region)) return false
    return true
  })
}

// ==================== 病害样本共建（农户提交 → 专家审核 → 并入知识库） ====================

/**
 * 农户提交病害样本（待审核样本记录）
 * 图片以压缩 dataURL 存储，最多 3 张；审核通过后据此生成知识库社区条目
 */
export const createDiseaseSample = (item) => {
  const db = load()
  const full = {
    id: nextId(),
    status: 'pending',
    // 审核结果字段
    note: '',
    reviewer: '',
    reviewedAt: '',
    // 审核通过后专家确认的病害定名与防治建议
    diseaseName: '',
    diseaseType: '',
    treatment: '',
    // 通过后生成的知识库条目（随样本快照持久化，重启可重新注册）
    entry: null,
    createdAt: new Date().toISOString(),
    ...item
  }
  db.diseaseSamples.unshift(full)
  persist()
  return full
}

export const listDiseaseSamples = ({ status, userId, limit = 100 } = {}) => {
  const db = load()
  let list = db.diseaseSamples
  if (status && status !== 'all') list = list.filter((s) => s.status === status)
  if (userId) list = list.filter((s) => s.userId === Number(userId))
  return { total: list.length, items: list.slice(0, limit) }
}

export const getDiseaseSample = (id) => {
  const db = load()
  return db.diseaseSamples.find((s) => s.id === Number(id)) || null
}

export const updateDiseaseSample = (id, patch) => {
  const db = load()
  const idx = db.diseaseSamples.findIndex((s) => s.id === Number(id))
  if (idx === -1) return null
  db.diseaseSamples[idx] = { ...db.diseaseSamples[idx], ...patch }
  persist()
  return db.diseaseSamples[idx]
}

/** 已通过审核的样本（含生成的知识库条目，供图谱/检索使用） */
export const listApprovedDiseaseSamples = () => {
  const db = load()
  return db.diseaseSamples.filter((s) => s.status === 'approved' && s.entry)
}

/* ==================== AI 动态补全的病害知识条目 ==================== */

export const saveAiKbEntry = (item) => {
  const db = load()
  if (!Array.isArray(db.aiKbEntries)) db.aiKbEntries = []
  const full = {
    id: nextId(),
    createdAt: new Date().toISOString(),
    ...item
  }
  db.aiKbEntries.unshift(full)
  persist()
  return full
}

/** AI 复盘报告：农户可保存复盘结果，在档案里单独回看 */
export const saveReviewReport = (item) => {
  const db = load()
  if (!Array.isArray(db.reviewReports)) db.reviewReports = []
  const full = {
    id: nextId(),
    createdAt: new Date().toISOString(),
    ...item
  }
  db.reviewReports.unshift(full)
  persist()
  return full
}

export const listReviewReports = (userId) => {
  const db = load()
  const list = Array.isArray(db.reviewReports) ? db.reviewReports : []
  return userId ? list.filter((r) => r.userId === Number(userId)) : list
}

export const deleteReviewReport = (id) => {
  const db = load()
  if (!Array.isArray(db.reviewReports)) return false
  const before = db.reviewReports.length
  db.reviewReports = db.reviewReports.filter((x) => x.id !== Number(id))
  persist()
  return before > db.reviewReports.length
}

export const listAiKbEntries = () => {  const db = load()
  return Array.isArray(db.aiKbEntries) ? db.aiKbEntries : []
}

export const deleteAiKbEntry = (id) => {
  const db = load()
  if (!Array.isArray(db.aiKbEntries)) return false
  const before = db.aiKbEntries.length
  db.aiKbEntries = db.aiKbEntries.filter((x) => x.id !== Number(id))
  persist()
  return before > db.aiKbEntries.length
}

/**
 * 清理演示脏数据（评审 P0-2 / 第 8 节"重置脚本"）：
 * 只删明显测试垃圾、过期矛盾产物与重复推送，绝不触碰真实诊断记录。
 * 返回可解释的清理明细，便于答辩说明"数据是可复现、可重置的"。
 */
export const cleanupDemoData = () => {
  const db = load()
  const removed = {
    junkSamples: 0,
    junkMessages: 0,
    testUsers: 0,
    outdatedAlerts: 0,
    duplicateMessages: 0,
    legacyReports: 0,
    repairedTickets: 0,
    orphanCarePlans: 0
  }

  // 1) 共建/病害样本里的测试垃圾：无意义备注、连号数字账号、无内容条目
  const junkRe = /(不对|测试|test|1111|aaaa|asdf|随便|暂无)/i
  const cleanSamples = (arr = []) => arr.filter((s) => {
    const hit = junkRe.test(String(s.note || '')) ||
      junkRe.test(String(s.userName || '')) ||
      junkRe.test(String(s.description || '')) ||
      (!s.diseaseName && !s.description && !s.name)
    if (hit) removed.junkSamples++
    return !hit
  })
  db.diseaseSamples = cleanSamples(db.diseaseSamples)
  db.cropSubmissions = cleanSamples(db.cropSubmissions)

  // 2) 与当前评级阈值矛盾的旧规则公告（"1 次占 100%"），以及测试字符串刷屏的消息
  const beforeAlerts = db.messages.length
  const msgJunkRe = /1111|aaaa|asdf|不对|随便/
  db.messages = db.messages.filter((m) => {
    const text = `${m.title || ''}${m.content || ''}`
    if (msgJunkRe.test(text)) return false
    return !(/灾害预警/.test(text) && (/占比偏高|占比\s*100|累计诊断\s*1\s*次/.test(text)))
  })
  removed.outdatedAlerts = beforeAlerts - db.messages.length

  // 2b) 明显的测试注册账号（连号手机号/单字昵称），不留在演示用户池里
  const beforeUsers = (db.users || []).length
  db.users = (db.users || []).filter((u) => !/^1{6,}$/.test(String(u.account || '')))
  removed.testUsers = beforeUsers - db.users.length

  // 3) 同一时刻批量推送产生的完全重复消息（如给所有专家重复推同一提问），只保留 1 条
  const seen = new Set()
  db.messages = db.messages.filter((m) => {
    const key = `${m.title}|${m.content}|${m.createdAt}|${m.userId ?? ''}`
    if (seen.has(key)) { removed.duplicateMessages++; return false }
    seen.add(key)
    return true
  })

  // 4) 无依据、与当前档案矛盾的早期演示复盘报告
  const beforeReports = db.reviewReports.length
  db.reviewReports = db.reviewReports.filter((r) => Boolean(r?.report?.evidence))
  removed.legacyReports = beforeReports - db.reviewReports.length

  // 4b) 孤儿处置计划：演示重置把诊断记录换回 seed 后，旧计划仍指向已不存在的记录，
  //     会在首页「今日农事待办」形成 /care/:id 死链（打开即报「诊断记录不存在」）
  removed.orphanCarePlans = pruneOrphanCarePlans(db)

  // 5) 陈旧复核工单：从关联的真实诊断记录补回 AI 诊断快照与作物中文名，
  //    避免详情里出现「AI 初步诊断：—」和原始键 maize（不编造内容，只回填已有记录）
  for (const t of db.reviewRequests || []) {
    if (!t.cropName && t.cropId) t.cropName = cropDisplayName(t.cropId)
    if (!t.aiDisease && t.recordId) {
      const src = (db.records || []).find((r) => String(r.id) === String(t.recordId))
      const top = src?.diagnosis?.results?.[0]
      if (top) {
        t.aiDisease = top.name
        t.aiConfidence = typeof top.confidence === 'number' ? top.confidence : null
        if (src.cropName) t.cropName = src.cropName
        removed.repairedTickets++
      }
    }
  }

  // 回填口径（含 seed 模板写入的记录）
  for (const r of db.records) if (!r.source) r.source = r.isDemo ? 'demo' : 'live'

  persist(true)
  return removed
}

/** 重置演示数据：优先恢复 server/demo-seed.json（多样化演示模板），无模板则回退内置种子 */
export const resetDemoData = () => {
  const seedPath = path.join(__dirname, 'demo-seed.json')
  if (fs.existsSync(seedPath)) {
    try {
      const seed = JSON.parse(fs.readFileSync(seedPath, 'utf-8'))
      const db = load()
      if (Array.isArray(seed.records)) {
        // 重置模板直接替换业务库，不走 load() 的历史口径回填，必须在这里同源派生：
        // 模板里早期跨省演示记录没有 source/isDemo，若原样写入会被回填成 live 冒充真实上报。
        db.records = seed.records.map((r) => ({
          ...r,
          source: r.source === 'example' ? 'example' : 'demo',
          isDemo: true
        }))
      }
      if (Array.isArray(seed.reviewRequests)) db.reviewRequests = seed.reviewRequests
      if (Array.isArray(seed.consults)) db.consults = seed.consults
      if (Array.isArray(seed.cropSubmissions)) db.cropSubmissions = seed.cropSubmissions
      // 记录集已被模板替换，同步剔除指向旧记录的处置计划
      pruneOrphanCarePlans(db)
      // 恢复演示库的真实链路样例与各闭环样本，并把时间轴对齐到最近 14 天
      ensureDemoSamples(db)
      persist(true)
      return true
    } catch (e) {
      console.warn('[resetDemo] 模板解析失败，回退内置种子', e?.message)
    }
  }
  cache = seedRecords()
  cache.cropSubmissions = seedCropSubmissions()
  cache.users = seedUsers()
  cache.messages = seedMessages()
  cache.diseaseSamples = []
  cache.aiKbEntries = []
  cache.carePlans = []
  ensureDemoSamples(cache)
  persist(true)
  return true
}
