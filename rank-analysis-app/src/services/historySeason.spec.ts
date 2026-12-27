import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Game } from '@renderer/types/domain/match'
import {
  personal,
  personalQueue,
  selectHexGames,
  summary,
  championStats,
  augmentStats,
  type HexDocument
} from './hexaram'
import {
  seasonFor,
  activeVersion,
  selectedSeason,
  ALL_SEASONS,
  UNKNOWN_SEASON,
  seasonFromRoute,
  compareSettlement
} from './historySeason'
import { currentSeason, seasonGames, seasonOptions, selectedSeasonId } from './personalSeason'
import { seasonOf } from './historyAudit'

vi.mock('@renderer/composables/useGameState', () => ({ useGameState: vi.fn() }))

function game(id: number, patch: string, won: boolean, queue = 2400, remake = false): Game {
  return {
    gameId: id,
    platformId: 'TEST',
    queueId: queue,
    gameCreationDate: new Date(1760000000000 + id * 1000).toISOString(),
    participants: [
      {
        championId: 22,
        stats: {
          win: won,
          kills: 3,
          assists: 7,
          deaths: 2,
          playerAugment1: 9,
          gameEndedInEarlySurrender: remake
        }
      }
    ],
    gameDetail: { gameVersion: patch, participants: [] }
  } as unknown as Game
}
const games = [
  game(1, '15.24.1', false),
  game(2, '16.1.1', true),
  game(3, '16.9', false),
  game(4, '16.24.10', true),
  game(5, '16.23', true, 2410),
  game(6, '', true),
  game(7, '16.24', false, 2400, true),
  game(8, '16.24', true, 450)
]
const counter = {
  gameId: 4,
  queueId: 2400,
  gameCreation: 1760000004000,
  wins: 3,
  losses: 2,
  observedAt: 1760000010
}
beforeEach(() => {
  activeVersion.value = ''
  selectedSeason.value = 'current'
  personalQueue.value = 2400
  personal.value = {
    games,
    account: { puuid: 'me', region: 'TEST' },
    sync: {},
    clientSummary: counter
  } as HexDocument
})

describe('personal seasons', () => {
  it('keeps the known year when there is no split schedule and isolates malformed versions', () => {
    expect(seasonOf(game(1, '17.1.2', false))).toBe('S17 赛段未划分')
    expect(seasonOf(game(2, '16.1.bad', true))).toBe('其他／版本未知')
  })
  it('uses the played major version instead of the calendar year or seasonId', () => {
    expect(seasonFor('15.24.999.0')).toBe(15)
    expect(seasonFor('16.1')).toBe(16)
    expect(seasonFor('17.1.3')).toBe(17)
    for (const v of ['', undefined, '16.', '16', '16.foo', '0.0', 'bad'])
      expect(seasonFor(v)).toBe(UNKNOWN_SEASON)
    expect(seasonFromRoute('15')).toBe(15)
    expect(seasonFromRoute('0')).toBe(ALL_SEASONS)
    expect(seasonFromRoute('-1')).toBe(UNKNOWN_SEASON)
    expect(seasonFromRoute('foo')).toBe('current')
  })
  it('defaults to the latest archived season offline and obeys a newer live season with no matches', () => {
    expect(currentSeason.value).toBe(16)
    expect(selectedSeasonId.value).toBe(16)
    expect(seasonOptions.value.map(o => o.value)).toEqual([
      'current',
      15,
      ALL_SEASONS,
      UNKNOWN_SEASON
    ])
    expect(seasonGames.value.map(g => g.gameId)).toEqual([2, 3, 4, 5, 7])
    activeVersion.value = '17.1.42'
    expect(selectedSeasonId.value).toBe(17)
    expect(seasonGames.value).toHaveLength(0)
    expect(seasonOptions.value.map(o => o.value)).toContain(16)
  })
  it('filters before recent matches, champion and augment baselines, preserving opt-in unknowns', () => {
    const filtered = () => selectHexGames(seasonGames.value, 2400)
    expect(summary(filtered())).toMatchObject({ games: 3, wins: 2, losses: 1 })
    expect(championStats(filtered())[0]).toMatchObject({ id: 22, games: 3, wins: 2 })
    expect(augmentStats(filtered())[0]).toMatchObject({ id: 9, games: 3, wins: 2, delta: 0 })
    selectedSeason.value = 15
    expect(selectHexGames(seasonGames.value, 2400, 0, 0, 1)[0].gameId).toBe(1)
    expect(championStats(filtered())[0].winRate).toBe(0)
    selectedSeason.value = ALL_SEASONS
    expect(summary(filtered()).games).toBe(5)
    selectedSeason.value = UNKNOWN_SEASON
    expect(filtered().map(g => g.gameId)).toEqual([6])
  })
  it('compares the client counter with the matching queue and season only, as of its game', () => {
    const result = compareSettlement([counter], [...games, game(10, '16.24', true)], 16, 2400)
    expect(result).toMatchObject({
      wins: 3,
      losses: 2,
      total: 5,
      archived: { games: 3, wins: 2, losses: 1 },
      moreRecent: 1
    })
    expect(compareSettlement([counter], games, 15, 2400)).toBeNull()
    expect(compareSettlement([counter], games, 16, 2410)).toBeNull()
    expect(compareSettlement([counter], games, 16, 0)).toBeNull()
    expect(compareSettlement([counter], games, ALL_SEASONS, 2400)).toBeNull()
    expect(compareSettlement([{ ...counter, gameId: 99 }], games, 16, 2400)).toBeNull()
  })
  it('recovers the last settlement for each season and queue without adding counters', () => {
    const first = { ...counter, gameId: 1, gameCreation: 1760000001000, wins: 1, losses: 4 }
    const second = { ...counter, gameId: 2, gameCreation: 1760000002000, wins: 1, losses: 0 }
    const list = [counter, first, second]
    expect(compareSettlement(list, games, 16, 2400)?.total).toBe(5)
    expect(compareSettlement(list, games, 15, 2400)?.total).toBe(5)
    expect(compareSettlement(list, games, 15, 2400)?.wins).toBe(1)
  })
})
