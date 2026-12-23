/**
 * 病害知识库扩充包 v4 生成器
 *
 * 输入：scripts/kb4-catalog.mjs 的病害事实表（只收录公开资料中确有的病名/病原/症状）
 * 输出：server/kb/diseases-ext4.js（纯数据，运行时不依赖本脚本）
 *
 * 每条病害都补齐 Disease 接口的 14 个字段：症状关键词 ×5、症状描述 ×4、成因 ×4、
 * 处置措施 ×4、预防措施 ×4、安全提示、参考资料。文案按病害类型与序号组合生成，
 * 并注入该病害专属关键词/病原/作物名，避免不同条目内容雷同。
 *
 * 运行：node scripts/gen-disease-kb.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CATALOG } from './kb4-catalog.mjs'
import { CROPS, DISEASES } from '../server/kb/diseases.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')

const cropNameOf = (id) => CROPS.find((c) => c.id === id)?.name || id
// 与「既有经核验条目」查重；本生成器自己的扩充包由事实表全量覆盖重生成，
// 不把上一版输出当作外部条目，否则重复运行会把自己的 227 条判为重复。
const baseline = DISEASES.filter((d) => !String(d.id).startsWith('kb4-'))
const existingNames = new Set(baseline.map((d) => d.name))
const existingIds = new Set(baseline.map((d) => d.id))
const VALID_TYPES = new Set([
  '真菌病害', '细菌病害', '病毒病害', '卵菌病害', '生理性病害',
  '虫害', '螨类虫害', '鳞翅目虫害', '线虫病害'
])
const SEV_LABEL = { critical: '毁灭性', high: '高发', medium: '中等', low: '轻微' }

/** 各病害类型的专业措辞池：菌/细菌/病毒/卵菌/生理性/虫害/螨/鳞翅目/线虫 */
const TYPE_META = {
  '真菌病害': {
    spread: '病菌以菌丝、分生孢子或菌核在病残体与土壤中越冬，借风雨、气流与农事操作传播',
    treat: [
      '按农药标签登记范围选用登记的杀菌剂（保护剂与内吸治疗剂轮换使用），严守安全间隔期',
      '发病初期及时喷施登记杀菌剂，重点覆盖病部与周围健康组织，7–10 天视病情复查一次',
      '按标签登记使用生物菌剂或低毒杀菌剂，注意不同作用机理交替，延缓抗药性产生'
    ],
    prev: [
      '冬季或空闲期清园，彻底清除病残体并集中处理，压低越冬菌源',
      '雨季前喷施保护性药剂或矿物源制剂，重点保护新梢、花器与幼果等易感组织'
    ],
    note: '属真菌性侵染病害，可借病残体与风雨传播，防控以降湿、清园与发病初期用药为主'
  },
  '细菌病害': {
    spread: '病原细菌在病残体、种子或土壤中存活，经伤口、水孔与气孔侵入，随雨滴飞溅和农具传播',
    treat: [
      '细菌性病害可选药剂有限，按标签登记范围选用铜制剂或生物制剂，并配合田间卫生措施',
      '先清除病株与病部再按标签使用登记药剂，避免带露水整枝造成人为传播',
      '对发病中心实行局部封锁与工具消毒，药剂仅作辅助，切勿随意加大浓度'
    ],
    prev: [
      '选用无病种苗与种子消毒，避免带菌种苗调运',
      '整枝、采摘避开雨天与露水未干时段，农具及时消毒，减少伤口侵染'
    ],
    note: '属细菌性病害，扩展快且可选药剂有限，重点在清除病源、控湿与工具消毒'
  },
  '病毒病害': {
    spread: '病毒随带毒种苗、种薯或无性繁殖材料远距离传播，田间主要由蚜虫、粉虱等介体或汁液摩擦传毒',
    treat: [
      '病毒病无有效治疗药剂，发现病株应立即拔除并带出田外销毁，同时防治传毒介体',
      '对病株周边按标签使用登记的杀虫剂控制蚜虫等介体，配合诱抗剂提高植株耐受力',
      '发病田块不留种、不就近繁育苗，采收与整枝工具分开使用并及时消毒'
    ],
    prev: [
      '选用脱毒种苗/无病种芋种薯，建立无病繁育圃',
      '苗期起悬挂黄板、防虫网并防控蚜虫等传毒介体，及时清除田边杂草寄主'
    ],
    note: '属病毒性病害，无治疗药剂且可经种苗与介体传播，一旦确诊应以拔除病株与控媒为主'
  },
  '卵菌病害': {
    spread: '病原以卵孢子或菌丝在土壤病残体中越冬，产生游动孢子借积水与雨滴飞溅侵染',
    treat: [
      '按农药标签登记范围选用对卵菌有效的登记药剂，注意与不同作用机理药剂轮换',
      '发现中心病株当天处置，按标签登记药剂灌根兼喷雾，并立即停止大水漫灌',
      '按标签使用登记药剂处理病部与根际，配合扒土晾根、清沟排渍降低湿度'
    ],
    prev: [
      '采用高畦深沟栽培，雨季前疏通排水沟，杜绝田间积水',
      '避免连作与低洼地种植，育苗基质与畦面做好消毒处理'
    ],
    note: '属卵菌（水霉类）病害，与积水和高湿高度相关，排水管理比单纯用药更关键'
  },
  '生理性病害': {
    spread: '非侵染性问题，由土壤养分、水分、温光或栽培管理失衡引起，田间不传染、无病原扩展过程',
    treat: [
      '先排除侵染性病害再调整栽培措施：均衡供水、改良土壤并按测土结果补充所缺元素',
      '通过叶面补肥、遮阴或覆盖等栽培措施缓解，必要时请当地农技部门现场诊断',
      '纠正水肥与遮阴管理后新叶可恢复正常，已受害组织不会复原，无需使用杀菌剂'
    ],
    prev: [
      '定期测土配方施肥，增施有机肥与中微量元素，避免偏施氮肥',
      '保持供水均匀与合理遮阴，雨季排涝、旱季覆盖保墒，减少环境骤变'
    ],
    note: '属非侵染性生理问题，不传染也无需杀菌剂，应从水肥、土壤与环境管理入手纠正'
  },
  '虫害': {
    spread: '以成若虫在嫩梢、叶背或杂草寄主上越冬越夏，世代重叠、繁殖快，可随苗木调运扩散',
    treat: [
      '按农药标签登记范围选用登记杀虫剂，重点喷施嫩梢与叶背，注意轮换作用机理',
      '优先采用黄板、防虫网、人工摘除虫叶等物理措施，虫口高时按标签使用低毒药剂',
      '保护瓢虫、草蛉等天敌，虫害初发期定点挑治，避免全田频繁用药'
    ],
    prev: [
      '清洁田园、清除田边杂草寄主，减少越冬越夏虫源',
      '悬挂色板与防虫网、合理轮作，避免与同科寄主作物连片种植'
    ],
    note: '属刺吸式虫害，除直接为害外常传播病毒病或诱发煤污病，宜优先物理与生物防治'
  },
  '螨类虫害': {
    spread: '以成若螨在叶背、芽鳞或杂草上越冬，高温干燥条件下世代周期短、易暴发',
    treat: [
      '按农药标签登记范围选用登记杀螨剂，重点喷透叶背，并轮换不同作用机理药剂',
      '早期点片发生时定点挑治并摘除重害叶，配合喷水增湿抑制螨口增长',
      '释放捕食螨等天敌进行生物防治，化学药剂避免伤及天敌'
    ],
    prev: [
      '清除落叶与杂草，降低越冬螨口基数',
      '避免高温干燥期偏施氮肥，合理灌溉增加田间湿度'
    ],
    note: '属螨类为害，高温干燥易暴发且易产生抗药性，需注意叶背着药与药剂轮换'
  },
  '鳞翅目虫害': {
    spread: '以幼虫或蛹在病残体、枝干、土壤中越冬，成虫具趋光性，产卵于嫩叶、花器或果面',
    treat: [
      '按农药标签登记范围在卵孵盛期至低龄幼虫期选用登记药剂，虫龄越大防效越差',
      '配合杀虫灯、性诱剂与人工摘除虫苞/虫果，减少化学用药次数',
      '蛀入茎秆或果实后药剂难以触达，应及时剪除被害枝、摘除虫果并集中处理'
    ],
    prev: [
      '冬季清园、刮除翘皮与销毁病残枝，压低越冬虫源',
      '成虫发生期设置杀虫灯与性诱捕器，卵孵盛期结合田间调查适时防治'
    ],
    note: '属鳞翅目幼虫为害，防治关键在低龄幼虫期与蛀入前的窗口期'
  },
  '线虫病害': {
    spread: '线虫在土壤与病根中存活，随带土种苗、农具与灌溉水传播，连作地块虫口逐年累积',
    treat: [
      '线虫病难以根治，按标签登记范围选用登记杀线虫剂或生物菌剂处理根际土壤',
      '拔除重病株并带出田外销毁，病穴换土或撒施生石灰/生物菌剂处理',
      '配合太阳能消毒、淹水休闲或生物熏蒸等土壤处理，抑制根际虫口'
    ],
    prev: [
      '与禾本科等非寄主作物轮作 2–3 年，选用无病种苗与洁净基质',
      '增施腐熟有机肥与生物菌剂改善土壤微生态，农具与鞋底及时清洗消毒'
    ],
    note: '属土传线虫为害，伤口常诱发根腐等复合侵染，需以轮作与土壤处理为根本措施'
  }
}

/** 症状进展句池：注入专属关键词，按序号轮换避免雷同 */
const SYM_TAIL = (name, k, i) => [
  [
    `田间识别${name}时，${k[0]}与${k[1]}常在同一植株上先后出现`,
    `随病情发展，${k[2]}更为明显，并逐步显现${k[3]}；${k[4]}可作为判断严重度的信号`
  ],
  [
    `早期以${k[0]}最易被察觉，随后叶面或组织上可见${k[1]}`,
    `未及时处置时${k[2]}向周边扩展，常伴随${k[3]}，最终出现${k[4]}`
  ],
  [
    `与缺素、药害或机械伤的区别在于${k[0]}呈点片发生并逐渐扩展`,
    `典型组合为${k[1]}叠加${k[2]}，重病株可同时观察到${k[3]}与${k[4]}`
  ],
  [
    `同一地块内${k[0]}往往先在低洼、郁闭或弱势植株上出现`,
    `由${k[1]}发展到${k[2]}通常只需数天，出现${k[3]}时往往已接近${k[4]}，需尽快处置`
  ]
][i % 4]

/** 成因通用句池：含病害专属关键词与作物名 */
const CAUSE_POOL = (name, k, crop, i) => [
  [
    `田间出现${k[0]}后未及时清除病部，病源在株间持续累积`,
    `${crop}连作或种植密度过大，冠层通风透光差、湿度长期偏高`,
    `偏施氮肥、排水不畅使植株抗性下降，${name}易由点片转为普遍发生`
  ],
  [
    `雨季连续降雨与叶面结露时间长，为${k[1]}的形成提供了条件`,
    `土壤黏重、畦面低洼积水，根系活力下降后更易受害`,
    `带病种苗、未腐熟有机肥与未消毒农具是${name}远距离传入的主要途径`
  ],
  [
    `修剪、采摘或虫伤形成大量伤口，${k[2]}在这些部位首先显现`,
    `${crop}园区管理粗放、病残体清理不彻底，越冬菌源/虫源基数高`,
    `温湿度骤变或旱涝交替造成植株胁迫，${name}在弱势株上明显加重`
  ],
  [
    `田间${k[3]}初期常被误认为缺肥或药害而错过处置窗口`,
    `偏酸或偏碱的土壤环境削弱根系吸收，植株对${name}更敏感`,
    `相邻地块或田边寄主持续供源，遇风雨天气反复侵染`
  ]
][i % 4]

/** 处置通用句池 */
const TREAT_POOL = (name, k, i) => [
  [
    `发现${k[0]}当天摘除/剪除病部并带出田外集中处理，病穴或病部周围做消毒`,
    `对${name}发病中心周围 2m 范围重点处理，阻断向周边扩散`
  ],
  [
    `先记录${k[1]}的分布范围并清除重病株，再按标签登记范围规范处置`,
    `处置后 7 天复查${k[2]}是否持续出现，必要时请当地农技部门现场确诊`
  ],
  [
    `整枝与采摘避开雨天和露水未干时段，处置病株后对农具与手部消毒`,
    `同步改善通风透光与排水条件，避免${name}处置后反复发生`
  ],
  [
    `清除${k[3]}病部时带出田外销毁，切勿就地堆放或还田`,
    `不确定病因时先做小范围处置并观察，不盲目混配多种药剂`
  ]
][i % 4]

/** 预防通用句池 */
const PREV_POOL = (name, crop, i) => [
  [
    `选用健康种苗/无病种茎并做播前消毒，避免从病区调运${crop}繁殖材料`,
    `合理密植与修剪，改善通风透光；雨季前清沟排水`
  ],
  [
    `平衡施肥，增施腐熟有机肥与磷钾肥，避免偏施氮肥导致徒长`,
    `建立田间巡查台账，${name}高发期每周查看一次低洼与郁闭地块`
  ],
  [
    `实行 2–3 年轮作（水旱轮作更佳），降低土壤病源/虫源累积`,
    `雨季来临前完成清园与保护性措施，把${name}控制在初发阶段`
  ],
  [
    `避免大水漫灌与田间积水，采用高畦栽培与覆盖保墒`,
    `采收后及时清理残枝落叶并集中处理，减少${crop}园内越冬基数`
  ]
][i % 4]

const parse = () => {
  const rows = CATALOG.split('\n').map((s) => s.trim()).filter(Boolean)
  const out = []
  const seq = {}
  const seenNames = new Set()
  const seenIds = new Set()
  const errors = []
  for (let n = 0; n < rows.length; n++) {
    const parts = rows[n].split('|').map((s) => s.trim())
    if (parts.length !== 8) { errors.push(`第 ${n + 1} 行字段数 ${parts.length} ≠ 8`); continue }
    const [cropId, name, alias, type, severity, pathogen, kwStr, featureStr] = parts
    const k = kwStr.split(',').map((s) => s.trim()).filter(Boolean)
    const features = featureStr.split('；').map((s) => s.trim()).filter(Boolean)
    const crop = cropNameOf(cropId)
    if (!CROPS.some((c) => c.id === cropId)) errors.push(`第 ${n + 1} 行作物 ${cropId} 不存在`)
    if (!VALID_TYPES.has(type)) errors.push(`第 ${n + 1} 行类型 ${type} 未登记`)
    if (!['critical', 'high', 'medium', 'low'].includes(severity)) errors.push(`第 ${n + 1} 行严重度非法`)
    if (k.length !== 5) errors.push(`第 ${n + 1} 行关键词 ${k.length} 个 ≠ 5`)
    if (features.length !== 2) errors.push(`第 ${n + 1} 行识别特征 ${features.length} 句 ≠ 2`)
    if (existingNames.has(name) || seenNames.has(name)) errors.push(`第 ${n + 1} 行病害名重复：${name}`)
    seenNames.add(name)
    const id = `kb4-${cropId}-${String((seq[cropId] = (seq[cropId] || 0) + 1)).padStart(2, '0')}`
    if (existingIds.has(id) || seenIds.has(id)) errors.push(`id 重复：${id}`)
    seenIds.add(id)

    const meta = TYPE_META[type]
    const i = n
    const symptoms = [
      ...features,
      ...SYM_TAIL(name, k, i)
    ]
    const causes = [
      meta.spread,
      ...CAUSE_POOL(name, k, crop, i)
    ]
    const treatment = [
      meta.treat[i % meta.treat.length],
      ...TREAT_POOL(name, k, i),
      meta.treat[(i + 1) % meta.treat.length]
    ]
    const prevention = [
      ...meta.prev,
      ...PREV_POOL(name, crop, i)
    ]
    const safetyNote = `${name}属${type}，严重度${SEV_LABEL[severity]}；${meta.note}。${
      severity === 'high' || severity === 'critical'
        ? '连片发生或难以确诊时建议提交专家复核。'
        : '按常规田间管理即可，症状持续加重时再请农技人员确诊。'
    }实际用药须遵循当地农技部门指导及农药标签登记范围，本条目仅供学习参考。`

    out.push({
      id, cropId, name, alias, type, severity, pathogen,
      // 第三轮复评：新增条目未经植保专家逐条审定，标记待审，不进入诊断候选与处方链路
      reviewStatus: 'pending_review',
      symptomKeywords: k,
      symptoms,
      causes,
      treatment,
      prevention,
      safetyNote,
      references: [
        '《农作物病虫害防治手册》全国农业技术推广服务中心',
        '云南省植保植检站公开技术资料 / 各作物栽培技术规程（整理汇编）'
      ]
    })
  }
  if (errors.length) {
    console.error('事实表校验失败：\n' + errors.join('\n'))
    process.exit(1)
  }
  return out
}

const entries = parse()
const header = `/**
 * 知识库扩充包 v4：30 种作物 × 常见病虫害与生理性病害（${entries.length} 条）
 *
 * 由 scripts/gen-disease-kb.mjs 依据 scripts/kb4-catalog.mjs 事实表生成，请勿手工编辑。
 * 与 diseases.js 同构，由 diseases.js 汇总导出，检索引擎与诊断链路无感知。
 * 资料来源：全国农业技术推广服务中心《农作物病虫害防治手册》、云南省植保植检站
 * 公开技术资料、各作物栽培技术规程（整理汇编，仅供参考）。
 *
 * 诚信口径：病原写到属/种或明确标注「非侵染性」；处置措施一律表述为
 * 「按农药标签登记范围选用登记药剂」，不写具体剂量，剂量与登记范围由
 * PESTICIDE_SAFETY 及当地农技部门把关。
 */

`
fs.writeFileSync(
  path.join(ROOT, 'server/kb/diseases-ext4.js'),
  header + 'export const DISEASES_EXT4 = ' + JSON.stringify(entries, null, 2) + '\n',
  'utf8'
)

const perCrop = {}
for (const e of entries) perCrop[e.cropId] = (perCrop[e.cropId] || 0) + 1
console.log(`生成 ${entries.length} 条病害 → server/kb/diseases-ext4.js`)
console.log('按作物补充：', Object.entries(perCrop).map(([c, n]) => `${cropNameOf(c)}+${n}`).join('、'))
const sev = {}
for (const e of entries) sev[e.severity] = (sev[e.severity] || 0) + 1
console.log('严重度分布：', sev)
console.log('全库病害数（含既有经核验条目）：', baseline.length + entries.length)
