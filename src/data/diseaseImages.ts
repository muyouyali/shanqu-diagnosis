/**
 * 病害症状实拍图映射：病害 id → 图片文件
 * 图片存放于 /diseases/img/{id}.jpg，全 73 张统一 720×540（4:3）与色调/锐化规范。
 * 本轮已清除可见的第三方叠加字与站名水印，但这只解决显示质量，不代表取得授权；
 * 来源类型、许可状态与待补授权项见 docs/ASSET_CREDITS.md 与 docs/ASSET_MANIFEST.csv。
 * 未收录的病害自动回退到作物实拍图，不伪造症状图；回退图的展示位置必须标注「作物实拍」。
 */
import { cropImageOf } from './cropImages'

const SET = new Set([
  'tea-blister-blight', 'tea-anthracnose', 'tea-green-leafhopper', 'tea-tea-moth',
  'tm-tuber-rot', 'tm-black-spot', 'tm-soft-rot', 'wn-bacterial-blight', 'wn-anthracnose',
  'wn-blight', 'wn-moth', 'hj-rust', 'hj-aphid', 'my-soft-rot', 'my-stem-rot',
  'sl-dry-rot', 'sl-scab', 'cf-rust', 'cf-cbd', 'rice-blast', 'rice-sheath-blight',
  'maize-northern-blight', 'maize-southern-rust', 'potato-late-blight', 'potato-early-blight',
  'tobacco-black-shank', 'tobacco-mosaic', 'sugarcane-top-rot', 'sugarcane-smut',
  'mango-anthracnose', 'mango-powdery', 'banana-leaf-spot', 'banana-fusarium-wilt',
  'dragonfruit-canker', 'dragonfruit-stem-rot', 'strawberry-gray-mold', 'strawberry-powdery',
  'kiwi-canker', 'kiwi-brown-spot', 'tomato-late-blight', 'tomato-virus',
  'pepper-phytophthora', 'pepper-anthracnose', 'cucumber-downy', 'cucumber-powdery',
  'grape-downy', 'grape-white-rot', 'peach-brown-rot', 'peach-bacterial-shot-hole',
  'ginger-bacterial-wilt', 'ginger-anthracnose', 'shiitake-trichoderma', 'shiitake-rot',
  'chonglou-root-rot', 'chonglou-leaf-spot', 'huangjing-root-rot', 'huangjing-leaf-blight',
  'peanut-leaf-spot', 'peanut-rust', 'sq-root-rot', 'sq-black-spot', 'sq-blught',
  'sq-grey-mold', 'bb-grey-mold', 'bb-stem-blight', 'bb-mummy', 'bb-chlorosis',
  'bb-leaf-spot', 'ct-hlb', 'ct-canker', 'ct-anthracnose', 'ct-mite', 'ct-leafminer'
])

/** 获取病害症状实拍图地址（无则返回 null） */
export const diseaseImageOf = (diseaseId: string): string | null =>
  SET.has(diseaseId) ? `/diseases/img/${diseaseId}.jpg` : null

export type DiseasePhoto = { url: string; isSymptom: boolean }

/**
 * 列表/卡片配图：优先症状实拍图；图谱扩充后新增的病害暂无症状实拍图，
 * 回退到该作物实拍图并用 isSymptom=false 标记，供界面标注「作物实拍」，
 * 避免整列卡片缺图、也避免把作物照片冒充症状图。
 */
export const diseasePhotoOf = (
  diseaseId: string,
  cropEmoji?: string,
  cropName?: string
): DiseasePhoto | null => {
  const symptom = diseaseImageOf(diseaseId)
  if (symptom) return { url: symptom, isSymptom: true }
  const crop = cropImageOf(cropEmoji, cropName)
  return crop ? { url: crop, isSymptom: false } : null
}
