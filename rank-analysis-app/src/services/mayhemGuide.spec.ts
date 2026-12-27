import { beforeEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { fetchDetails, getRates, publicRates, type Details, type RateRow } from './mayhemStats'
import { combineAugments, groupHeroes, makeHeroes, recommendPicks } from './mayhemGuide'
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
const hero = (id: number, tier: number, rank: number) => ({
  id,
  champion_id: id,
  tier,
  rank,
  name: '称号' + id,
  key: 'hero' + id
})
const rate = (id: number, winRate: number): RateRow => ({
  id,
  tier: 'S',
  rank: 2,
  winRate,
  games: 1000,
  name: '称号' + id,
  title: '真名' + id,
  key: 'hero' + id
})
const stats = (id: number, wins: number, games: number) => ({ id, wins, games })
const details = (provider: Details['provider'], patch = '16.24'): Details => ({
  championId: 526,
  mode: 'aram-mayhem',
  provider,
  patch,
  stale: false,
  fetchedAt: Date.now() / 1000,
  source: '',
  rows:
    provider === 'opgg'
      ? [
          { id: 4, tier: 0, performance: 101.22, name: '强化四', rarity: 4 },
          { id: 3, tier: 1, name: '强化三' }
        ]
      : [
          { id: 4, winRate: 0.52, games: 1000, name: '强化四' },
          { id: 2, winRate: 0.48, games: 50, name: '强化二' }
        ]
})
beforeEach(() => {
  vi.mocked(invoke).mockReset()
  publicRates.value = null
})
it('groups T0 first and keeps rank order within each tier without fabricating T0', () => {
  const list = makeHeroes([hero(5, 2, 3), hero(4, 0, 2), hero(3, 2, 1), hero(4, 0, 2)], [], {})
  const groups = groupHeroes(list, 'opgg')
  expect(groups.map(x => x.label)).toEqual(['T0', 'T2'])
  expect(groups[1].members.map(x => x.id)).toEqual([3, 5])
  expect(groupHeroes(makeHeroes([hero(1, 1, 1)], [], {}), 'opgg').map(x => x.label)).toEqual(['T1'])
})
it('keeps the two grading systems distinct and uses the public Chinese name as an offline fallback', () => {
  const list = makeHeroes([hero(1, 2, 3)], [rate(1, 0.56), rate(2, 0.62)], {})
  expect(list.find(x => x.id === 1)?.name).toBe('真名1')
  expect(groupHeroes(list, 'opgg')[0].members.map(x => x.id)).toEqual([1])
  expect(groupHeroes(list, 'luandou')[0].members.map(x => x.id)).toEqual([2, 1])
  expect(list.find(x => x.id === 2)?.tier).toBeUndefined()
})
it('does not mistake a grade or performance for a measured win rate and deduplicates by augment ID', () => {
  const result = combineAugments(526, details('opgg'), details('luandou'), [], '')
  expect(result.rows.map(x => x.id)).toEqual([4, 3, 2])
  expect(result.rows[0]).toMatchObject({ tier: 0, winRate: 0.52, games: 1000 })
  expect(result.rows[1].winRate).toBeUndefined()
  expect(result.rows[2].tier).toBeUndefined()
})
it('does not combine different patches or cross champions, or silently present a sparse fallback as full', () => {
  const wrong = details('luandou', '16.23')
  const op = details('opgg')
  expect(combineAugments(526, op, wrong, [], '')).toMatchObject({ mismatch: true })
  expect(combineAugments(526, op, wrong, [], '').rows.map(x => x.winRate)).toEqual([
    undefined,
    undefined
  ])
  expect(combineAugments(910, op, wrong, [], '').rows).toEqual([])
  expect(combineAugments(526, null, details('luandou'), [], '').rows).toHaveLength(2)
})
it('bench ranking ignores unavailable champions, repeated IDs and tiny personal win rates', () => {
  const list = makeHeroes(
    [hero(526, 2, 40), hero(1, 1, 1), hero(2, 5, 170), hero(3, 0, 2)],
    [rate(1, 0.56), rate(526, 0.54), rate(2, 0.43)],
    {}
  )
  const personal = [stats(526, 32, 40), stats(1, 6, 20), stats(2, 2, 2), stats(3, 100, 100)]
  const picks = recommendPicks([1, 526, 2, 2, 0, -1], personal, list)
  expect(picks.map(p => p.id)).toEqual([526, 1, 2])
  expect(picks[2].usedPersonal).toBe(false)
  expect(picks[0].usedPersonal).toBe(true)
})
it('uses tier and observed board win rate when personal stats are absent, and allows a personal-only fallback', () => {
  const list = makeHeroes(
    [hero(1, 2, 5), hero(2, 1, 3), hero(3, 2, 8)],
    [rate(1, 0.5), rate(2, 0.5), rate(3, 0.55)],
    {}
  )
  expect(recommendPicks([1, 2, 3, 9], [], list).map(p => p.id)).toEqual([3, 2, 1])
  expect(recommendPicks([1, 2, 3], [stats(1, 5, 6), stats(2, 1, 1)], []).map(p => p.id)).toEqual([
    1
  ])
  expect(recommendPicks([1, 2], [], makeHeroes([hero(1, 0, 2), hero(2, 1, 3)], [], {}))[0].id).toBe(
    1
  )
})
it('deduplicates simultaneous page requests and rejects a cross-champion payload', async () => {
  vi.mocked(invoke).mockResolvedValue(details('opgg'))
  const get = () => fetchDetails(526, 'rell', 'opgg')
  await Promise.all([get(), get()])
  expect(invoke).toHaveBeenCalledTimes(1)
  await expect(fetchDetails(910, 'hwei', 'opgg')).rejects.toThrow()
})
it('preserves the last good overview when the service fails and supports refreshing', async () => {
  const board = { ...details('luandou'), championId: 0, rows: [rate(526, 0.5)] }
  vi.mocked(invoke).mockResolvedValueOnce(board).mockRejectedValueOnce(Error('offline'))
  await Promise.all([getRates(true), getRates()])
  expect(invoke).toHaveBeenCalledTimes(1)
  await getRates(true)
  expect(publicRates.value?.rows[0].id).toBe(526)
  expect(publicRates.value?.stale).toBe(true)
})
