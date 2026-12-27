import type { Game } from '@renderer/types/domain/match'
import { isEarlyEnd, seasonFor } from './historyAudit'
import { compareSettlement, type ClientSettlement } from './historySeason'

// A checkpoint is the cumulative result observed after one game. Never add
// checkpoints together or turn their difference into synthetic match details.
export type Checkpoints = Record<string, [number, number]>

interface Difference {
  wins: number
  losses: number
}
interface Change extends Difference {
  games: Game[]
  remakes: number
  before: Difference
  after: Difference
}
function valid(w: number, l: number) {
  return (
    Number.isSafeInteger(w) &&
    Number.isSafeInteger(l) &&
    w >= 0 &&
    l >= 0 &&
    w + l > 0 &&
    w + l <= 1000000
  )
}

export function reviewSettlements(
  counters: ClientSettlement[],
  checks: Checkpoints | null | undefined,
  games: Game[],
  season: number,
  queue: number
) {
  if (season <= 0 || !queue) return null
  const live = compareSettlement(counters, games, season, queue)
  const unique = new Map<number, { game: Game; time: number }>()
  for (const g of games) {
    if (
      g.queueId !== queue ||
      seasonFor(g.gameDetail?.gameVersion) !== season ||
      typeof g.participants[0]?.stats?.win !== 'boolean' ||
      unique.has(g.gameId)
    )
      continue
    const time = Date.parse(g.gameCreationDate)
    if (Number.isFinite(time)) unique.set(g.gameId, { game: g, time })
  }
  const rows = [...unique.values()].sort((a, b) => a.time - b.time || a.game.gameId - b.game.gameId)
  let archivedWins = 0,
    archivedLosses = 0
  let first: (Difference & { time: number }) | undefined
  let previous: (Difference & { index: number; score: Difference }) | undefined
  let latest:
    | (ClientSettlement & {
        archived: { wins: number; losses: number; games: number }
        total: number
        moreRecent: number
        fromLog: boolean
      })
    | undefined
  let observations = 0
  const changes: Change[] = []
  for (const [i, { game: g, time }] of rows.entries()) {
    if (!isEarlyEnd(g)) {
      if (g.participants[0].stats.win) archivedWins++
      else archivedLosses++
    }
    const verified = live?.gameId === g.gameId ? live : null
    const pair = checks?.[g.gameId]
    if (!verified && (!Array.isArray(pair) || !valid(pair[0], pair[1]))) continue
    const wins = verified?.wins ?? pair![0],
      losses = verified?.losses ?? pair![1]
    const gap = { wins: wins - archivedWins, losses: losses - archivedLosses }
    if (!first) first = { time, ...gap }
    if (previous && (gap.wins !== previous.wins || gap.losses !== previous.losses)) {
      // More than one row since the last observation means the change can
      // only be localized to the interval, never attributed to a single match.
      const interval = rows.slice(previous.index + 1, i + 1).map(row => row.game)
      changes.push({
        games: interval,
        remakes: interval.filter(isEarlyEnd).length,
        wins: gap.wins - previous.wins,
        losses: gap.losses - previous.losses,
        before: previous.score,
        after: { wins, losses }
      })
    }
    previous = { ...gap, index: i, score: { wins, losses } }
    observations++
    latest = {
      gameId: g.gameId,
      queueId: queue,
      gameCreation: time,
      observedAt: verified?.observedAt ?? 0,
      wins,
      losses,
      total: wins + losses,
      fromLog: !verified,
      moreRecent: 0,
      archived: { wins: archivedWins, losses: archivedLosses, games: archivedWins + archivedLosses }
    }
  }
  if (!latest || !first) return null
  latest.moreRecent = archivedWins + archivedLosses - latest.archived.games
  return { counter: latest, observations, first, changes }
}
export type SettlementReview = NonNullable<ReturnType<typeof reviewSettlements>>
