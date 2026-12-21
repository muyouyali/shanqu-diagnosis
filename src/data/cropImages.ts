/**
 * 作物真实照片映射（替代系统 emoji 字形）
 * 本地存放于 public/crops/img/，统一裁成 320×320 方形；
 * 来源类型、许可状态与待补授权项见 docs/ASSET_CREDITS.md，此处不对单张图的授权作断言。
 * emoji 字段仅作为历史数据里的映射键，界面一律渲染实拍图或统一线性图标。
 */
const EMOJI_IMG: Record<string, string> = {
  '🫐': 'blueberry',
  '🍊': 'mandarin',
  '🍎': 'apple',
  '🍃': 'tea',
  '🌰': 'chestnut',
  '🌶️': 'chili',
  '🌶': 'chili',
  '🍅': 'tomato',
  '☕': 'coffee',
  '🌾': 'rice',
  '🌽': 'maize',
  '🥔': 'potato',
  '🍂': 'tobacco',
  '🎋': 'sugarcane',
  '🥜': 'peanut',
  '🥭': 'mango',
  '🍌': 'banana',
  '🐉': 'dragonfruit',
  '🍓': 'strawberry',
  '🥝': 'kiwifruit',
  '🍇': 'grape',
  '🍑': 'peach',
  '🥒': 'cucumber',
  '🍄': 'shiitake',
  '🌿': 'ginseng',
  '🌱': 'seedling',
  '🍐': 'pear',
  '🍋': 'lemon',
  '🍈': 'melon',
  '🥬': 'cabbage',
  '🌹': 'rose',
  '🌻': 'sunflower',
  '🌼': 'chrysanth',
  '🍯': 'honey',
  '🍍': 'pineapple',
  '🍒': 'cherry',
  '🟣': 'konjac',
}

/** 名称精确覆盖：同一 emoji 被多种作物共用时，按名称给出正确照片 */
const NAME_OVERRIDES: Array<[string, string]> = [
  ['魔芋', 'konjac'],
  ['杨梅', 'bayberry'],
  ['枣', 'jujube'],
  ['枸杞', 'goji'],
  ['荔枝', 'lychee'],
  ['龙眼', 'longan'],
  ['李', 'plum'],
  ['杏', 'apricot'],
  ['无花果', 'fig'],
  ['枇杷', 'loquat'],
  ['柿', 'persimmon'],
  ['石榴', 'pomegranate'],
  ['银杏', 'ginkgo'],
  ['板栗', 'chestnut'],
  ['山核桃', 'walnut'],
  ['核桃', 'walnut'],
  ['天麻', 'tianma'],
  ['花椒', 'pepper-tian'],
  ['生姜', 'ginger'],
  ['重楼', 'chonglou'],
  ['黄精', 'huangjing'],
]

const cache: Record<string, string> = {}

/** 解析作物对应的真实照片路径；无匹配返回 null（调用方可回退 emoji） */
export function cropImageOf(emoji?: string, name?: string): string | null {
  if (name) {
    for (const [kw, key] of NAME_OVERRIDES) {
      if (name.includes(kw)) {
        cache[key] = cache[key] || `/crops/img/${key}.jpg`
        return cache[key]
      }
    }
  }
  if (emoji && EMOJI_IMG[emoji]) {
    const key = EMOJI_IMG[emoji]
    cache[key] = cache[key] || `/crops/img/${key}.jpg`
    return cache[key]
  }
  return null
}
