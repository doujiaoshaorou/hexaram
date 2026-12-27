import { invoke } from '@tauri-apps/api/core'

export interface MayhemItemRow {
  items: { id: number; name: string | null }[]
  play: number | null
  pickRate: number | null
  winRate: number | null
}
export interface MayhemItemBuild {
  championId: number
  mode: 'aram-mayhem'
  region: 'global'
  patch: string
  fetchedAt: number
  stale: boolean
  source: string
  groups: { key: string; title: string; rows: MayhemItemRow[] }[]
}
const cache = new Map<number, MayhemItemBuild>()
const inflight = new Map<number, Promise<MayhemItemBuild>>()
export function getMayhemItems(championId: number, force = false): Promise<MayhemItemBuild> {
  const hit = cache.get(championId)
  const age = Date.now() / 1000 - (hit?.fetchedAt ?? 0)
  if (!force && hit && !hit.stale && age >= 0 && age < 3600) return Promise.resolve(hit)
  let request = inflight.get(championId)
  if (!request) {
    request = invoke<MayhemItemBuild>(
      'get_mayhem_items',
      force ? { championId, force: true } : { championId }
    )
      .then(build => {
        if (
          build.championId !== championId ||
          build.mode !== 'aram-mayhem' ||
          !Array.isArray(build.groups)
        )
          throw new Error('装备推荐模式或英雄不匹配')
        cache.set(championId, build)
        return build
      })
      .finally(() => inflight.delete(championId))
    inflight.set(championId, request)
  }
  return request
}
