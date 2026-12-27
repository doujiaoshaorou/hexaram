import type { MayhemAugment, MayhemChampion } from './mayhem'
import type { AugmentRow, Details, Provider, RateRow } from './mayhemStats'

export interface Hero {
  id: number
  key: string
  name: string
  title: string
  search: string
  tier?: number
  rank?: number
  rate?: RateRow
}
type Option = { label: string; realName?: string; nickname?: string }
export function makeHeroes(
  champions: MayhemChampion[],
  rates: RateRow[],
  options: Record<number, Option>
): Hero[] {
  const byId = new Map<number, MayhemChampion>()
  for (const c of champions) {
    if (
      Number.isInteger(c.champion_id) &&
      c.champion_id > 0 &&
      Number.isInteger(c.tier) &&
      c.tier >= 0 &&
      c.tier <= 5 &&
      c.rank > 0
    )
      byId.set(c.champion_id, c)
  }
  const ratesById = new Map(rates.map(row => [row.id, row]))
  const heroes: Hero[] = []
  for (const id of new Set([...byId.keys(), ...ratesById.keys()])) {
    const row = byId.get(id),
      rate = ratesById.get(id),
      option = options[id]
    const title = option?.label || row?.name || rate?.name || ''
    const name = option?.realName || rate?.title || title || '英雄' + id
    const key = (row?.key || rate?.key || '').toLowerCase()
    heroes.push({
      id,
      key,
      title: title === name ? '' : title,
      name,
      tier: row?.tier,
      rank: row?.rank,
      rate,
      search: [name, title, option?.nickname, key, rate?.name, rate?.title, row?.name]
        .join(' ')
        .toLowerCase()
    })
  }
  return heroes
}

export function groupHeroes(heroes: Hero[], provider: Provider) {
  const byLevel = new Map<string, Hero[]>()
  const op = provider === 'opgg'
  for (const hero of heroes) {
    const label = op ? (hero.tier === undefined ? '' : 'T' + hero.tier) : hero.rate?.tier
    if (!label) continue
    const members = byLevel.get(label) ?? []
    members.push(hero)
    byLevel.set(label, members)
  }
  return (op ? ['T0', 'T1', 'T2', 'T3', 'T4', 'T5'] : ['S', 'A', 'B', 'C', 'D']).flatMap(
    (label, level) => {
      const members = byLevel.get(label)
      if (!members) return []
      members.sort((a, b) =>
        op
          ? a.rank! - b.rank! || a.id - b.id
          : b.rate!.winRate - a.rate!.winRate || a.rate!.rank - b.rate!.rank || a.id - b.id
      )
      return [{ label, level, members }]
    }
  )
}

export function combineAugments(
  id: number,
  op: Details | null,
  ld: Details | null,
  preview: MayhemAugment[],
  patch: string
) {
  const a = op?.championId === id && op.provider === 'opgg' ? op : null
  const b = ld?.championId === id && ld.provider === 'luandou' ? ld : null
  const mismatch = !!(a && b && a.patch !== b.patch)
  // Keep independent sources comparable. A fresh patch takes precedence over
  // a stale one, then prefer the specific ratings page when versions differ.
  const useB = mismatch && a?.stale && !b?.stale
  const rated = useB ? null : a
  const rates = mismatch && !useB ? null : b
  const rows = new Map<number, AugmentRow>()
  for (const row of rated?.rows ?? []) rows.set(row.id, { ...row })
  if (!rated && (!rates || rates.patch === patch)) {
    for (const item of preview) {
      const rating = item.champions?.find(c => c.id === id)
      if (!rating) continue
      rows.set(item.id, {
        id: item.id,
        name: item.name,
        desc: item.desc,
        rarity: item.rarity,
        tier: rating.tier,
        performance: rating.performance,
        popular: rating.popular
      })
    }
  }
  for (const row of rates?.rows ?? []) {
    const old = rows.get(row.id)
    if (
      !row.games ||
      row.games < 1 ||
      row.winRate == null ||
      !Number.isFinite(row.winRate) ||
      row.winRate < 0 ||
      row.winRate > 1
    )
      continue
    rows.set(row.id, {
      ...old,
      id: row.id,
      name: old?.name || row.name,
      rarity: old?.rarity || row.rarity,
      games: row.games,
      winRate: row.winRate,
      pickRate: row.pickRate
    })
  }
  return {
    rows: [...rows.values()],
    rated,
    rates,
    mismatch,
    patch: rated?.patch || rates?.patch || patch
  }
}

type History = { id: number; wins: number; games: number }
export function recommendPicks(ids: number[], stats: History[], heroes: Hero[]) {
  const personal = new Map(stats.map(h => [h.id, h]))
  const board = new Map(heroes.map(h => [h.id, h]))
  return [...new Set(ids)]
    .flatMap(id => {
      if (!Number.isInteger(id) || id < 1) return []
      const hero = board.get(id),
        history = personal.get(id)
      const games = history?.games ?? 0,
        wins = history?.wins ?? 0
      const usedPersonal = games >= 5 && wins >= 0 && wins <= games
      if (!usedPersonal && !hero?.rate && hero?.tier === undefined) return []
      // This score only orders the candidates. It is not a probability. With
      // 20 games the player and the public prior have equal weight.
      const weight = usedPersonal ? Math.min(0.65, games / (games + 20)) : 0
      const observed = hero?.rate?.winRate ?? 0.5
      const bonus = hero?.tier === undefined ? 0 : (2.5 - hero.tier) * 0.02
      const score = (1 - weight) * observed + weight * (games ? wins / games : 0) + bonus
      return [{ id, score, hero, games, wins, usedPersonal }]
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        (a.hero?.rank ?? 999) - (b.hero?.rank ?? 999) ||
        b.games - a.games ||
        a.id - b.id
    )
}
