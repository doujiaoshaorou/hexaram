import { ref } from 'vue'
import type { Game } from '@renderer/types/domain/match'
import { isEarlyEnd, seasonFor } from './historyAudit'
export { seasonFor, UNKNOWN_SEASON } from './historyAudit'

export const ALL_SEASONS = 0
export type SeasonChoice = number | 'current'
export const selectedSeason = ref<SeasonChoice>('current')
export const activeVersion = ref('')

export function seasonFromRoute(value: unknown): SeasonChoice {
  return typeof value === 'string' && /^(?:-1|0|[1-9]\d?)$/.test(value) ? Number(value) : 'current'
}

export interface ClientSettlement {
  queueId: number
  wins: number
  losses: number
  gameId: number
  gameCreation: number
  observedAt: number
}

// A counter is an observation from one game, never a substitute for per-game stats.
export function compareSettlement(
  counters: ClientSettlement[],
  games: Game[],
  season: number,
  queue: number
) {
  if (!queue || season <= 0 || !counters.length) return null
  const rows = games.filter(
    g => g.queueId === queue && seasonFor(g.gameDetail?.gameVersion) === season
  )
  const ids = new Set(rows.map(g => g.gameId))
  const counter = counters
    .filter(
      c =>
        c.queueId === queue &&
        ids.has(c.gameId) &&
        c.wins >= 0 &&
        c.losses >= 0 &&
        c.wins + c.losses > 0 &&
        c.gameCreation > 0
    )
    .sort((a, b) => b.gameCreation - a.gameCreation || b.observedAt - a.observedAt)[0]
  if (!counter) return null
  let wins = 0,
    losses = 0,
    moreRecent = 0
  const seen = new Set<number>()
  for (const g of rows) {
    const won = g.participants[0]?.stats?.win
    if (seen.has(g.gameId) || isEarlyEnd(g) || typeof won !== 'boolean') continue
    seen.add(g.gameId)
    if (Date.parse(g.gameCreationDate) > counter.gameCreation) {
      moreRecent++
      continue
    }
    if (won) wins++
    else losses++
  }
  return {
    ...counter,
    total: counter.wins + counter.losses,
    archived: { games: wins + losses, wins, losses },
    moreRecent
  }
}
