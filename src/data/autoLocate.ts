/**
 * 启动时 IP 静默定位（每次会话最多一次，不打扰、不弹权限）
 * - 已由用户手动选择过地区（ylnz_region_pinned）则不再覆盖
 * - 定位到云南州市才应用；识别不到保持默认
 */
import { useAppStore } from '@/stores/app'
import { matchRegionOf } from '@/data/regions'

const PIN_FLAG = 'ylnz_region_pinned'
const AUTO_FLAG = 'ylnz_geo_done'

export const autoLocateOnce = async () => {
  const store = useAppStore()
  if (localStorage.getItem(AUTO_FLAG) || localStorage.getItem(PIN_FLAG)) return
  localStorage.setItem(AUTO_FLAG, '1')
  try {
    // 统一走自家 /api/geo/ip 服务端中转：浏览器不直连外部服务，控制台不出现 CORS/ERR_ABORTED
    const r = await fetch('/api/geo/ip', { signal: AbortSignal.timeout(5000) })
    if (r.ok) {
      const j = await r.json()
      const names: string[] = j.names || []
      const name = names.find((n) => matchRegionOf(n)) || ''
      if (name && store.region !== matchRegionOf(name)) {
        const matched = matchRegionOf(name)!
        store.setRegion(matched)
        store.showToast(`已按当前网络位置定位到 ${matched}，天气与作物随之更新`, 'success')
      }
    }
  } catch {
    /* 静默失败，保留默认地区 */
  }
}
