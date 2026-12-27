import { invoke } from '@tauri-apps/api/core'
import { shallowRef } from 'vue'

export type Provider = 'opgg' | 'luandou'
export interface RateRow {
  id: number
  key: string
  name: string
  title: string
  rank: number
  tier: string
  winRate: number
  games: number
}
export interface AugmentRow {
  id: number
  name?: string
  desc?: string
  rarity?: number
  tier?: number
  performance?: number
  popular?: number
  games?: number
  winRate?: number
  pickRate?: number
}
interface DataPage<T> {
  championId: number
  patch: string
  provider: Provider
  mode: 'aram-mayhem'
  fetchedAt: number
  stale: boolean
  source: string
  dataDate?: string
  rows: T[]
}
type Board = DataPage<RateRow>
export type Details = DataPage<AugmentRow>
export const publicRates = shallowRef<Board | null>(null)
let loading: Promise<void> | null = null
let retryAt = 0
const saved = new Map<string, Details>()
const pending = new Map<string, Promise<Details>>()
function valid<T extends { id: number }>(v: DataPage<T>, championId: number, provider: Provider) {
  return (
    v?.mode === 'aram-mayhem' &&
    v.provider === provider &&
    v.championId === championId &&
    /^\d{1,3}\.\d{1,3}$/.test(v.patch) &&
    Array.isArray(v.rows) &&
    v.rows.length > 0 &&
    v.rows.every(row => Number.isInteger(row?.id) && row.id > 0)
  )
}
function current(page: Board | Details | null | undefined) {
  const age = Date.now() / 1000 - (page?.fetchedAt ?? 0)
  return page && !page.stale && age >= 0 && age < 3600
}
// An optional source must never block the existing OP.GG table.
export function getRates(force = false) {
  if (loading) return loading
  if (!force && (current(publicRates.value) || Date.now() < retryAt)) return Promise.resolve()
  loading = invoke<Board>('get_mayhem_rates', force ? { force: true } : undefined)
    .then(board => {
      if (
        !valid(board, 0, 'luandou') ||
        !board.rows.every(
          r =>
            Number.isFinite(r.winRate) &&
            r.winRate >= 0 &&
            r.winRate <= 1 &&
            r.games > 0 &&
            typeof r.key === 'string' &&
            /^[SABCD]$/.test(r.tier) &&
            r.rank > 0
        )
      )
        throw Error('英雄榜数据无效')
      publicRates.value = board
      retryAt = board.stale ? Date.now() + 60000 : 0
    })
    .catch(() => {
      retryAt = Date.now() + 60000
      if (publicRates.value) publicRates.value = { ...publicRates.value, stale: true }
    })
    .finally(() => {
      loading = null
    })
  return loading
}

export function fetchDetails(
  championId: number,
  key: string,
  provider: Provider,
  force = false
): Promise<Details> {
  const tag = provider + ':' + championId + ':' + key
  const inflight = pending.get(tag)
  if (inflight) return inflight
  const cached = saved.get(tag)
  if (!force && cached && current(cached)) return Promise.resolve(cached)
  const request = invoke<Details>('get_mayhem_augments', { championId, key, provider, force })
    .then(v => {
      if (!valid(v, championId, provider)) throw Error('强化数据与当前英雄不匹配')
      saved.set(tag, v)
      if (saved.size > 32) saved.delete(saved.keys().next().value!)
      return v
    })
    .catch(e => {
      if (cached) return { ...cached, stale: true }
      throw e
    })
    .finally(() => pending.delete(tag))
  pending.set(tag, request)
  return request
}
