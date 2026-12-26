export interface Crop {
  id: string
  name: string
  alias: string
  emoji: string
  latin: string
  tagline: string
  color: string
  altitude: string
  season: string
  intro: string
  keyPoints: string[]
  diseaseCount?: number
  /** 适种省份（用于本地作物识别） */
  regions?: string[]
  /** 是否可走完整诊断流程（知识库作物为 true） */
  diagnosable?: boolean
  /** 是否属于当前所选地区主栽（后端按州市白名单判定） */
  local?: boolean
  /** 数据来源：知识库 / 地区百科 / 用户共建 */
  source?: 'kb' | 'atlas' | 'community'
  /** 百科作物的简介 */
  desc?: string
  /** 百科作物的主要病虫害（文字描述） */
  pests?: string
}

/** 登录用户 */
export interface User {
  id: number
  account: string
  nickname: string
  role: 'user' | 'expert' | 'admin'
  phone: string
  email: string
  wechatId: string
  avatar: string
  region: string
  title?: string
  specialty?: string[]
  /** 服务端裁决的管理员标记（用于隐藏破坏性运维入口） */
  canManage?: boolean
  /** 评审专用账号标记：仅用于展示徽标与登录落点分流，不提升任何权限 */
  isReviewer?: boolean
  createdAt: string
}

/** 专家（含擅长领域与推荐匹配度） */
export interface Expert extends User {
  match: number
  hitCrop: boolean
  hitRegion: boolean
  organization?: string
  verified?: boolean
  isDemoExpert?: boolean
}

/** 农户 → 专家咨询单 */
export interface Consult {
  id: number
  userId: number
  userName: string
  expertId: number
  cropId: string | null
  region: string
  question: string
  status: 'pending' | 'done'
  reply: string
  createdAt: string
}

/** 专家圈选的病斑框：坐标按图片宽高归一化到 0~1 */
export interface LesionBox {
  id: string
  x: number
  y: number
  w: number
  h: number
}

/** 人工复核请求 */
export interface ReviewRequest {
  id: number
  userId: number
  userName: string
  recordId: number
  cropId: string | null
  region: string
  question: string
  /** 工单扩展字段（步骤 B：复核工单表） */
  image?: string
  /** 复诊对比路径带上的新照片 */
  compareImage?: string
  aiDisease?: string
  aiConfidence?: number | null
  /** 专家结构化纠错：圈选病斑、纠正标签 */
  annotations?: LesionBox[]
  labelCorrected?: boolean
  verifiedCaseId?: number
  reviewedAt?: string
  status: 'pending' | 'done'
  /** 复核结论：confirmed 确诊 / rejected 驳回（样本质量差） */
  outcome?: 'confirmed' | 'rejected' | null
  opinion: string
  finalDisease?: string
  expertId: number | null
  expertName?: string
  createdAt: string
  completedAt?: string | null
}

/** 站内消息（专家回复 / 系统公告 / 农户提问） */
export interface Message {
  id: number
  userId: number | 'all'
  from: 'expert' | 'system' | 'user'
  fromName: string
  /** 发送者用户 id（农户提问时携带，专家可直接回复） */
  fromId?: number
  title: string
  content: string
  read: boolean
  createdAt: string
}

/** 用户提交的新作物（专家审核流） */
export interface CropSubmission {
  id: number
  name: string
  alias: string
  province: string
  /** 所属州市 / 县区（可选） */
  city?: string
  altitude: string
  season: string
  emoji: string
  desc: string
  pests: string
  submitter: string
  contact: string
  status: 'pending' | 'approved' | 'rejected'
  note: string
  reviewer: string
  createdAt: string
  reviewedAt: string
}

/** 病害样本共建（农户提交 → 专家审核 → 并入知识库） */
export interface DiseaseSample {
  id: number
  userId: number
  userName: string
  /** 系统已知作物 id；手动输入的新作物为空字符串 */
  cropId: string
  cropName: string
  description: string
  /** 压缩 dataURL，1–3 张 */
  images: string[]
  altitude: string
  weather: string
  region: string
  status: 'pending' | 'approved' | 'rejected'
  note: string
  reviewer: string
  reviewedAt: string
  /** 专家确认的病害定名（通过后） */
  diseaseName?: string
  diseaseType?: string
  treatment?: string
  /** 通过后生成的知识库条目快照 */
  entry?: Record<string, any> | null
  createdAt: string
}

export interface Disease {
  id: string
  cropId: string
  name: string
  alias?: string
  type: string
  severity: 'critical' | 'high' | 'medium' | 'low'
  pathogen: string
  symptomKeywords: string[]
  symptoms: string[]
  causes: string[]
  treatment: string[]
  prevention: string[]
  safetyNote: string
  references: string[]
  /** 兼容字段：现库只保留经核验条目，无待审档案 */
  reviewStatus?: 'pending_review' | 'verified'
  reviewer?: string | null
  sourceRefs?: string[]
  organs?: string
  differential?: string
}

export interface DiagnosisResultItem {
  name: string
  confidence: number
  confidenceLevel: 'high' | 'medium' | 'low'
  symptomMatch: string[]
  differential: string
  urgency: 'immediate' | 'within3days' | 'observe'
  inKnowledgeBase: boolean
}

export interface Diagnosis {
  observations: string
  results: DiagnosisResultItem[]
  noticed: string[]
  needMoreInfo: string
  isPhysiological: boolean
  quarantineAlert: boolean
  /** 被证据门槛剔除的弱相关候选数（不展示，但如实记录） */
  weakCandidates?: number
  /** 置信度口径说明 */
  confidenceNote?: string
}

export interface GateFlag {
  type: string
  level: 'critical' | 'warning' | 'info'
  message: string
}

/** 安全闸门三分支：放行 / 转人工复核 / 拒识，规则与本次命中情况都可核对 */
export interface GateBranch {
  key: 'proceed' | 'escalate' | 'reject'
  label: string
  rule: string
  hit: boolean
}

export interface Gate {
  flags: GateFlag[]
  needHumanReview: boolean
  decision: 'proceed' | 'escalate'
  branches?: GateBranch[]
  /** 评估消融标记：仅本地评估时出现 */
  ablation?: string
}

/** 决策链路的一步：模型 / 规则 / 检索 / 工具 / 缓存的分工与环境反馈 */
export interface DecisionStep {
  step: number
  kind: 'model' | 'rule' | 'retrieval' | 'tool' | 'cache'
  title: string
  input: string
  rule: string
  outcome: string
  feedback: string
  branches?: GateBranch[]
}

/** 天气工具选出的施药窗口 */
export interface SprayWindow {
  day: number
  date: string
  rainProb: number
  tight: boolean
}

/** 逐条建议的参考依据（对应 Treatment.evidence 的编号） */
export interface EvidenceLink {
  section: 'immediateActions' | 'nonChemical' | 'safetyWarnings'
  index: number
  ids: string[]
  relation: 'reference'
}

export interface ChemicalItem {
  targetDisease: string
  chemical: string
  formulation: string
  dosage: string
  method: string
  frequency: string
  safeInterval: string
  avoidMix: string
  caution: string
  /** 关联的用药依据编号（如 P1），对应 Treatment.evidence */
  evidenceId?: string
}

/** 防治方案的溯源依据条目（知识库片段 / 农药安全数据表） */
export interface TreatmentEvidence {
  id: string
  kind: 'kb' | 'pesticide'
  title: string
  detail: string
  score?: number
  note?: string
  source: string
}

export interface Treatment {
  summary: string
  /** 模型结合环境给出的个体化提醒（不含药剂与剂量，其余方案由知识库/农药表确定性生成） */
  individualNote?: string
  immediateActions: { step: number; action: string; detail: string }[]
  nonChemical: { type: string; measure: string; detail: string }[]
  chemicalPlan: ChemicalItem[]
  safetyWarnings: string[]
  followUp: string
  needExpert: boolean
  /** 逐条可核对的知识库/农药安全依据 */
  evidence?: TreatmentEvidence[]
  /** 每条建议对应的参考依据编号 */
  evidenceLinks?: EvidenceLink[]
  /** 依据边界说明（不编造登记证号） */
  evidenceNote?: string
  /** 命中检索但本方案未采用的药剂：鉴别警示，不混入本方案依据 */
  notApplicable?: { chemical: string; reason: string; note?: string }[]
  /** 越证用药硬拒绝拦截明细（适应对象不含本次诊断结论，触发失败关闭） */
  targetMismatchBlocked?: { chemical: string; reason: string }[]
}

export interface TraceItem {
  stage: string
  agent: string
  durationMs: number
  status: string
  detail: string
  /** RAG 环节召回的知识库片段（可展开溯源） */
  sources?: {
    id: string
    name: string
    cropName: string
    score: number
    type: string
    snippet: string
  }[]
}

export interface DiagnoseResponse {
  cropId: string
  cropName: string
  diagnosis: Diagnosis
  gate: Gate
  treatment: Treatment
  validationViolations: string[]
  kbSources: { name: string; score: number }[]
  trace: TraceItem[]
  meta: {
    totalMs: number
    usedFallback: boolean
    aiConfigured: boolean
  }
  recordId: number
  /** 决策链路（模型/规则/检索/工具分工与本次真实反馈） */
  decisions?: DecisionStep[]
  /** 评估消融开关：none 为线上默认 */
  ablation?: string
  /** 天气工具给出的施药窗口 */
  weatherWindow?: SprayWindow | null
  /** 安全闸门自动升级时生成的复核工单号 */
  autoReviewRequestId?: number | null
}

export interface QAResponse {
  answer: string
  sources: {
    id: string
    name: string
    cropId: string
    score: number
    type: string
    symptoms: string[]
    /** 溯源引用：植保手册/文献出处 */
    references?: string[]
    /** 知识库原始文本片段（展开引用区块时展示） */
    excerpt?: string
    cropName?: string
  }[]
  usedFallback: boolean
  /** 空召回：知识库无有效片段，回答为固定兜底文案（非模型生成） */
  noHit?: boolean
  consultationId: number
}

/** 历史问答记录（我的种植档案 - 历史问答记录） */
export interface QAHistoryItem {
  id: number
  question: string
  answer: string
  cropId: string | null
  usedFallback: boolean
  noHit?: boolean
  userName: string
  createdAt: string
  sources: { name: string; score: number }[]
}

export interface RecordItem {
  id: number
  createdAt: string
  userId?: string
  cropId: string
  cropName: string
  region?: string
  altitude?: string
  weather?: string
  stage?: string
  area?: string
  symptomsText?: string
  hasImage?: boolean
  /** 真实病害实拍图（管理后台缩略图/详情用） */
  imageUrl?: string
  image?: string
  /** 存档缩略图：结果页刷新/档案回看时展示用户上传的病叶原图 */
  imageThumb?: string
  isDemo?: boolean
  diagnosis: Diagnosis
  gate: Gate
  treatment: Treatment
  trace?: TraceItem[]
  /** 检索来源随记录持久化，刷新后引用区不丢失 */
  kbSources?: { name: string; score: number }[]
  validationViolations?: string[]
  meta?: { totalMs: number; usedFallback: boolean; aiConfigured?: boolean; templateCache?: boolean }
  decisions?: DecisionStep[]
  weatherWindow?: SprayWindow | null
  ablation?: string
  autoReviewRequestId?: number | null
  recovery?: 'improved' | 'stable' | 'worse' | null
  note?: string
}

export interface StatsResponse {
  total: number
  days: number
  topDiseases: { name: string; count: number }[]
  trend: { date: string; count: number }[]
  cropDist: { cropId: string; count: number }[]
  regions: { name: string; count: number }[]
  confBuckets: { high: number; medium: number; low: number }
  escalated: number
  escalatedRate: number
  avgConfidence: number
  cropNames: Record<string, string>
  /** 当前统计口径：live=仅真实上报，all=含示例/演示记录，simulation=模拟演练样本 */
  scope?: 'live' | 'all' | 'simulation'
  /** 该口径为模拟演练样本，前端必须显著标识，不得称「真实诊断」 */
  simulated?: boolean
  /** 被排除的示例/演示记录数（用于口径徽标） */
  demoCount?: number
  /** 独立演示数据集条数（只读、不落库） */
  demoLayerCount?: number
  /** 演示集时间轴已对齐到最近 29 天，仅用于展示 */
  demoTimeRemapped?: boolean
  /** 三层计数关系：真实上报 / 业务模拟 / 独立演示集 / 其它示例 / KPI 合计 */
  breakdown?: { real: number; simulation: number; demoLayer: number; otherDemo: number; kpiTotal: number }
}

export interface AlertResponse {
  headline: string
  level: 'red' | 'orange' | 'yellow' | 'green'
  /** 是否达到最小样本量、允许评级 */
  rated?: boolean
  analysis: string
  actions: string[]
  stats: {
    total: number
    days: number
    escalatedRate: number
    region?: string
    rated?: boolean
    cases?: number
    sharePct?: number
    demoExcluded?: number
    ruleVersion?: string
    source?: string
    updatedAt?: string
    /** 模拟演练口径标识与样本来源说明 */
    simulated?: boolean
    sampleNote?: string
  }
  evidence?: Record<string, unknown>
  scope?: string
}

export interface KbHit {
  id: number | string
  name: string
  cropId: string
  cropName: string
  score: number
  type: string
  symptoms: string[]
  treatment: string[]
  alias?: string
}

export interface KbSearchResponse {
  hits: KbHit[]
  /** 地区型提问命中的州市农情档案（独立语料池，不与病害条目混排） */
  agronomy?: {
    id: string; region: string; province: string; title: string;
    cropNames: string[]; excerpt: string; score: number
  }[]
  total: { docs: number; diseases: number; crops: number; verifiedDiseases?: number; pendingReviewDiseases?: number; regions?: number; agronomyDocs?: number }
}

export interface ReviewResponse {
  pattern: string
  /** insufficient：真实样本不足，仅陈述统计事实，不判断风险等级或扩散趋势 */
  riskLevel: 'high' | 'medium' | 'low' | 'insufficient'
  suggestions: { title: string; detail: string }[]
  nextSeasonFocus: string
  recordCount?: number
  /** 是否低于最小样本量 */
  lowSample?: boolean
  minSamples?: number
  /** 文字是否经模型润色（false 表示纯确定性统计结果） */
  aiAssisted?: boolean
  excludedDemoCount?: number
  /** 可追溯依据：任一数字都能与档案逐项对上 */
  evidence?: {
    recordCount: number
    spanDays: number
    topDisease: string | null
    topCount: number
    topRatio: number
    avgConfidence: number | null
    monthly: { month: string; count: number }[]
    excludedDemoCount: number
  }
  sources?: { id: number; type: string; label: string; detail: string }[]
  /** 统计维度：历史病害频次 / 月份分布 / 平均置信度（AI 复盘可视化用） */
  stats?: {
    diseaseCounts: { name: string; count: number; ratio: number }[]
    monthly: { month: string; count: number }[]
    avgConfidence: number | null
    cropName: string
    spanDays: number
  }
}

export interface HealthResponse {
  ok: boolean
  version: string
  status?: string
  ai: {
    configured: boolean
    baseUrl?: string
    visionModel?: string
    textModel?: string
    keyStatus?: string
    supportsVision: boolean
    /** true 表示型号/地址受保护，页面显示「已接入（受保护）」而非空值 */
    protected?: boolean
  }
  kb: { crops: number; diseases: number; docs: number; pesticides?: number }
  uptime?: number
  /** 评估消融开关：none / no-rag / no-gate */
  ablation?: string
  timestamp: string
}

export interface MetricsResponse {
  calls: number
  failures: number
  totalTokens: number
  totalLatencyMs: number
  avgLatencyMs: number
  lastCallAt: string | null
  lastModel: string | null
  history: { model: string; latencyMs: number; tokens: number; at: string }[]
  config: HealthResponse['ai']
  /** 业务链路维度：一次诊断/一次问答各记一次，进程重启不清零 */
  business?: {
    diagnose: { calls: number; failures: number; totalLatencyMs: number }
    qa: { calls: number; failures: number; totalLatencyMs: number }
    /** 演示/评审调用单列，不计入真实农户业务 */
    demo?: { calls: number; failures: number }
  }
  lastBusiness?: {
    kind: 'diagnose' | 'qa'
    ok: boolean
    latencyMs: number
    model: string
    degraded: boolean
    note: string
    at: string
  } | null
  /** 端到端诊断延迟（最近真实任务的 P50/P95 与 15 秒目标） */
  diagLatency?: {
    p50Sec: number | null
    p95Sec: number | null
    samples: number
    /** 仅 1 次样本时的端到端耗时（秒），用于避免看板只显示破折号 */
    singleSec?: number | null
    targetSec: number
    note: string
  }
  ablation?: string
}

/** 7 天天气与病害风险（后端 /api/weather 与前端实时兜底共用） */
export interface WeatherDay {
  day: string
  cond: string
  rainProb: number
  tempLow: number
  tempHigh: number
  humidity: number
  risk: number
  precipitationMm?: number
}

export interface WeatherWarning {
  type: string
  severity: 'green' | 'blue' | 'yellow' | 'orange' | 'red'
  day?: string
  desc?: string
  content?: string
  actions?: string[]
}

export interface WeatherData {
  region: string
  source?: string
  /** 实际解析到的坐标（便于核对地区对应） */
  resolvedCoord?: string
  days: WeatherDay[]
  warnings: WeatherWarning[]
  riskPeak: number
  riskLevel: 'low' | 'medium' | 'high'
  cropNote: string
}

// ==================== 7 天农事处置闭环 ====================
export interface CareDay {
  day: number
  date: string
  title: string
  detail: string
  kind: 'action' | 'spray' | 'inspect' | 'safety' | 'followup'
  weather: string
  rainProb: number | null
  reason: string
  window?: string
  windowTag?: string
  status: 'pending' | 'done' | 'delayed' | 'question'
  note: string
  /** 日期已过且仍未执行（服务端按北京时间派生，不改写状态枚举） */
  overdue?: boolean
}

export interface CarePlan {
  recordId: number | string
  cropName: string
  region: string
  diseaseName: string
  createdAt: string
  diagnosedAt?: string
  startDate: string
  weatherSource: string
  sprayWindow: { day: number; date: string; rainProb: number; tight: boolean; afterDay?: number; reason?: string; expired?: boolean; simulated?: boolean } | null
  windowExpired?: boolean
  ruleVersion: string
  items: CareDay[]
  userId?: string
}

export interface CareTodayItem {
  recordId: number | string
  cropName: string
  diseaseName: string
  day: number
  title: string
}

// ==================== 云南农情地图 ====================
export interface FarmMapCity {
  geoName: string
  short: string
  center: [number, number]
  cropIds: string[]
  crops: string[]
  season: string
  /** 当前物候参考：北京时间月份 + 知识库栽培季节，非实时田间观测 */
  phenology?: string
  /** 主推产区分层注记 */
  keyRegion?: boolean
  diagnosisCount: number
}

export interface FarmMapResponse {
  cities: FarmMapCity[]
  /** 全平台地区诊断量分布：跨省行政区划图按同名地区着色 */
  regions: { name: string; count: number }[]
  /** 有诊断量地区的农情摘要 */
  regionCards: {
    name: string; count: number; crops: string[]; bandLabel: string;
    kbEntries: number; phenology: string
  }[]
  total: number
  days: number
  updatedAt: string
  source: string
  note: string
  agronomyVersion?: string
}

/** 州市级农情档案：知识库字段 + 实时诊断量，云南与跨省地区共用 */
export interface RegionalProfile {
  version: string
  region: string
  province: string
  matched: boolean
  band: string
  bandLabel: string
  month: number
  cropIds: string[]
  crops: string[]
  leadCropId: string
  leadCrop: string
  season: string
  altitude: string
  phenology: string
  phenologyNote: string
  keyPoints: string[]
  keyDiseases: { id: string; name: string; cropId: string; cropName: string; type: string }[]
  kbDiseases: number
  kbPesticides: number
  kbDocs: number
  kbEntries: number
  note: string
  source: string
  diagnosisCount: number
  exactCount: number
  sameProvinceCount: number
  scopeNote: string
  topDiseases: { name: string; count: number }[]
  days: number
  updatedAt: string
  demoNotice: string
}

// ==================== 专家复核案例 / 复诊照片对比 ====================
export interface VerifiedCase {
  id: number
  reviewRequestId: number
  recordId: number
  cropName: string
  region: string
  aiDisease: string
  finalDisease: string
  labelCorrected: boolean
  annotations: LesionBox[]
  image: string
  compareImage: string
  expertName: string
  opinion: string
  reviewStatus: 'expert_verified'
  source: 'expert_verified'
  createdAt: string
}

export interface FollowUpItem {
  id: number
  recordId: number
  image: string
  originalImage: string
  cropName: string
  diseaseName: string
  change: 'improved' | 'stable' | 'worse'
  changeText: string
  note: string
  createdAt: string
}

// ==================== 个性化预防建议（确定性规则 + 真实气象 + 知识库） ====================
export interface PreventionFactor {
  key: string
  label: string
  value: string
  level: 'high' | 'medium' | 'low'
  note: string
  source: string
}

export interface PreventionAdviceItem {
  id: string
  title: string
  detail: string
  reason: string
  priority: 'high' | 'normal'
  factorKeys: string[]
  source: string
}

export interface PreventionResponse {
  region: string
  cropId: string
  cropName: string
  generatedAt: string
  ruleVersion: string
  weatherSource: string
  weatherUpdated: string
  weatherRiskIndex: number | null
  factors: PreventionFactor[]
  advice: PreventionAdviceItem[]
  disclaimer: string
  note: string
}

// ==================== 转归回流知识库 ====================
export interface OutcomeFeedbackItem {
  id: number
  followUpId: number
  recordId: number
  userId: number
  cropName: string
  diseaseName: string
  region: string
  change: 'improved' | 'stable' | 'worse'
  changeText: string
  note: string
  careStatus: string
  status: 'pending' | 'approved' | 'rejected'
  /** 服务端给出的中文状态文案 */
  statusText?: string
  consentAt: string
  reviewedAt?: string
  reviewer?: string
  reviewNote?: string
  entryId?: string
  createdAt: string
}
