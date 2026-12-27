import type { Game } from '@renderer/types/domain/match'

export const UNKNOWN_SEASON = -1

/** Use the internal gameVersion major. January matches can still use the previous season's patch. */
export function seasonFor(version?: string): number {
  const match =
    typeof version === 'string' && /^([1-9]\d?)\.[1-9]\d*(?:\.\d+)*$/.exec(version.trim())
  return match ? Number(match[1]) : UNKNOWN_SEASON
}

/** Use the actual played patch, not guessed local calendar boundaries or seasonId=0. */
export function seasonOf(game: Game): string {
  const version = game.gameDetail?.gameVersion || ''
  const major = seasonFor(version)
  if (major === UNKNOWN_SEASON) return '其他／版本未知'
  const minor = Number(version.trim().split('.')[1])
  if (major === 15 && minor >= 17 && minor <= 24) return 'S15 第三赛段'
  if (major === 16 && minor >= 1 && minor <= 8) return 'S16 第一赛段'
  if (major === 16 && minor >= 9 && minor <= 14) return 'S16 第二赛段'
  if (major === 16 && minor >= 15 && minor <= 24) return 'S16 第三赛段'
  return `S${major} 赛段未划分`
}

const flagged = (participant: Game['participants'][number]) =>
  participant?.stats?.gameEndedInEarlySurrender === true

export function isEarlyEnd(game: Game): boolean {
  return !!(game.participants?.some(flagged) || game.gameDetail?.participants?.some(flagged))
}

function splitOrder(game: Game) {
  const version = game.gameDetail?.gameVersion || ''
  const major = seasonFor(version)
  return major < 0 ? Infinity : major * 100 + Math.min(99, Number(version.trim().split('.')[1]))
}

function emptySeason(season: string) {
  return {
    season,
    total: 0,
    early: 0,
    completed: 0,
    ordinary: 0,
    peak: 0,
    classic: 0,
    games: [] as Game[]
  }
}

export function auditHistory(games: Game[]) {
  const unique = new Map(games.map(g => [`${g.platformId}:${g.gameId}`, g]))
  const groups = new Map<string, ReturnType<typeof emptySeason>>()
  for (const game of unique.values()) {
    const season = seasonOf(game)
    let row = groups.get(season)
    if (!row) {
      row = emptySeason(season)
      groups.set(season, row)
    }
    row.games.push(game)
    row.total++
    if (isEarlyEnd(game)) {
      row.early++
      continue
    }
    row.completed++
    if (game.queueId === 2400) row.ordinary++
    if (game.queueId === 2410) row.peak++
    if (game.queueId === 2450) row.classic++
  }
  return [...groups.values()].sort((a, b) => splitOrder(a.games[0]) - splitOrder(b.games[0]))
}
