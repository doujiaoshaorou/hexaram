import { describe, it, expect } from 'vitest'
import type { Game } from '@renderer/types/domain/match'
import { reviewSettlements, type Checkpoints } from './settlementReview'
const epoch = 1760000000000
function game(id: number, win = true, early = false, queue = 2400, patch = '16.1') {
  return {
    gameId: id,
    platformId: 'TEST',
    queueId: queue,
    gameCreationDate: new Date(epoch + id * 60000).toISOString(),
    participants: [{ championId: id + 1, stats: { win, gameEndedInEarlySurrender: early } }],
    gameDetail: { gameVersion: patch, participants: [] }
  } as unknown as Game
}
const rows = [
  game(1),
  game(2, true, true),
  game(3, false, true),
  game(4),
  game(5, true, false),
  game(6, false, false, 2410),
  game(7, true, false, 2400, '15.24')
]
const points: Checkpoints = {
  1: [2, 2],
  2: [3, 2],
  4: [4, 3],
  5: [4, 3],
  6: [500, 600],
  7: [500, 600]
}
describe('per-game counter reconciliation', () => {
  it('separates the initial balance, single remakes, multi-game intervals and unchanged ordinary wins', () => {
    const view = reviewSettlements([], points, [...rows].reverse(), 16, 2400)!
    expect(view.counter.archived).toEqual({ games: 3, wins: 3, losses: 0 })
    expect(view.counter).toMatchObject({ gameId: 5, wins: 4, losses: 3, fromLog: true })
    expect(view.observations).toBe(4)
    expect(view.first).toMatchObject({ wins: 1, losses: 2 })
    expect(view.changes.map(c => [c.wins, c.losses, c.games.length, c.remakes])).toEqual([
      [1, 0, 1, 1],
      [0, 1, 2, 1],
      [-1, 0, 1, 0]
    ])
    expect(view.changes[1].games.map(g => g.gameId)).toEqual([3, 4])
    expect(
      view.changes.reduce((n, c) => n + c.wins + c.losses, view.first.wins + view.first.losses)
    ).toBe(view.counter.total - view.counter.archived.games)
  })
  it('does not count duplicates and allows remakes that leave the counter unchanged', () => {
    const view = reviewSettlements(
      [],
      { 1: [1, 0], 2: [1, 0], 3: [1, 0], 4: [2, 0], 5: [3, 0] },
      [rows[0], ...rows, rows[1]],
      16,
      2400
    )!
    expect(view.changes).toEqual([])
    expect(view.observations).toBe(5)
    expect(view.counter.archived.games).toBe(3)
  })
  it('ignores unsupported scopes, invalid readings, foreign IDs and malformed dates', () => {
    expect(reviewSettlements([], points, rows, 0, 2400)).toBeNull()
    expect(reviewSettlements([], points, rows, 16, 0)).toBeNull()
    expect(
      reviewSettlements(
        [],
        { 1: [0, 0], 2: [-1, 4], 3: [NaN, 5], 4: [1.5, 0], 5: [0, 0], 8: [9, 9] },
        rows,
        16,
        2400
      )
    ).toBeNull()
    expect(
      reviewSettlements([], points, [{ ...game(1), gameCreationDate: 'broken' }], 16, 2400)
    ).toBeNull()
  })
  it('prefers the verified live counter for the same game and leaves newer unobserved matches separate', () => {
    const live = {
      gameId: 4,
      wins: 2,
      losses: 0,
      gameCreation: epoch + 4 * 60000,
      queueId: 2400,
      observedAt: 1900000000
    }
    const view = reviewSettlements([live], { 1: [1, 0], 4: [1000, 1000] }, rows, 16, 2400)!
    expect(view.counter).toMatchObject({ wins: 2, losses: 0, moreRecent: 1 })
    expect(view.counter.fromLog).toBeFalsy()
    expect(view.changes).toEqual([])
    expect(reviewSettlements([live], null, rows, 16, 2400)?.observations).toBe(1)
  })
})
