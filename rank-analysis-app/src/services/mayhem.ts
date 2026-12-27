import { invoke } from '@tauri-apps/api/core'
import { computed, ref } from 'vue'
export interface MayhemChampion {
  id: number
  champion_id: number
  name: string
  key: string
  tier: number
  rank: number
}
export interface MayhemAugment {
  id: number
  name: string
  desc: string
  tier: number
  rarity: number
  smallIcon: string
  champions: { id: number; tier: number; performance: number; popular: number }[]
  champion_ids: { id: number; name: string }[]
}
export interface MayhemData {
  champions: MayhemChampion[]
  augments: MayhemAugment[]
  patch: string
  fetchedAt: number
  stale: boolean
  source: string
}
let inflight: Promise<MayhemData> | null = null
export const mayhemData = ref<MayhemData | null>(null)
export const mayhemError = ref('')
export async function getMayhem(force = false): Promise<MayhemData> {
  const cached = mayhemData.value
  if (!force && cached && !cached.stale && Date.now() / 1000 - cached.fetchedAt < 3600)
    return cached
  if (!inflight)
    inflight = invoke<MayhemData>('get_mayhem_data', force ? { force: true } : undefined)
      .then(v => {
        if (!Array.isArray(v?.champions) || !Array.isArray(v.augments)) throw Error('榜单格式异常')
        mayhemError.value = v.stale ? '暂时无法获取新榜单，当前显示缓存数据' : ''
        mayhemData.value = v
        return v
      })
      .catch(e => {
        mayhemError.value = '暂时无法加载 OP.GG 海克斯推荐，将自动重试'
        throw e
      })
      .finally(() => {
        inflight = null
      })
  return inflight
}
export function startMayhemRefresh(): () => void {
  const refresh = () => {
    void getMayhem().catch(() => {})
  }
  refresh()
  const timer = setInterval(refresh, 60000)
  return () => clearInterval(timer)
}
export const augmentTier = (tier: number) => ['S', 'A', 'B', 'C', 'D'][tier] ?? '—'

// Build one ranking per snapshot. All table rows and the detail drawer reuse it.
export const augmentsByChampion = computed(() => {
  const grouped = new Map<number, { item: MayhemAugment; tier: number; performance: number }[]>()
  for (const item of mayhemData.value?.augments ?? []) {
    for (const { id, tier, performance } of item.champions ?? []) {
      const list = grouped.get(id) ?? []
      list.push({ item, tier, performance })
      grouped.set(id, list)
    }
  }
  const result = new Map<number, MayhemAugment[]>()
  for (const [id, list] of grouped) {
    list.sort((a, b) => a.tier - b.tier || b.performance - a.performance)
    result.set(
      id,
      list.map(row => row.item)
    )
  }
  return result
})
