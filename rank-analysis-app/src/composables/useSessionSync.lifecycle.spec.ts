import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { useSessionSync } from './useSessionSync'

const bus = vi.hoisted(() => ({
  callbacks: new Map<string, (e: { payload: unknown }) => void>(),
  invoke: vi.fn(async () => undefined)
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke: bus.invoke }))
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (key: string, cb: (e: { payload: unknown }) => void) => {
    bus.callbacks.set(key, cb)
    return () => bus.callbacks.delete(key)
  }
}))
const fire = (name: string, payload: unknown) => bus.callbacks.get(name)?.({ payload })
const monitor = (phase: string | null, connected = true) =>
  fire('game-state-changed', { phase, connected })
const payload = (phase: string, sequence: number, championId = 1) => ({
  phase,
  sequence,
  queueId: 2400,
  mySubteamId: 1,
  gameMode: 'ARAM',
  type: 'ARAM',
  typeCn: '海克斯大乱斗',
  subteams: [
    { subteamId: 1, players: [{ championId, summoner: { puuid: 'test-' + championId } }] }
  ],
  champSelect: { stage: 'picking', myBans: [2], theirBans: [] }
})
const Test = defineComponent({ setup: useSessionSync, template: '<div/>' })
async function page() {
  const w = mount(Test)
  await flushPromises()
  fire('session-basic-info', payload('InProgress', 5))
  await flushPromises()
  expect(w.vm.sessionData.subteams).toHaveLength(1)
  return w
}
enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.useFakeTimers()
  bus.callbacks.clear()
  bus.invoke.mockClear()
})
afterEach(() => {
  vi.useRealTimers()
})

it.each(['WaitingForStats', 'PreEndOfGame', 'EndOfGame', 'Lobby', 'Matchmaking', 'None', ''])(
  'clears roster and ignores delayed pushes at %s',
  async phase => {
    const w = await page()
    monitor(phase)
    fire('session-player-update', {
      subteamId: 1,
      index: 0,
      sequence: 5,
      player: payload('InProgress', 5).subteams[0].players[0]
    })
    fire('session-complete', payload('InProgress', 5))
    expect(w.vm.sessionData).toMatchObject({
      phase: '',
      subteams: [],
      queueId: 0,
      mySubteamId: 0,
      champSelect: undefined
    })
    const calls = bus.invoke.mock.calls.length
    await vi.advanceTimersByTimeAsync(15000)
    expect(bus.invoke.mock.calls).toHaveLength(calls)
  }
)
it('clears even when the end-of-game session still contains both teams', async () => {
  const w = await page()
  fire('session-complete', payload('EndOfGame', 6))
  expect(w.vm.sessionData.subteams).toHaveLength(0)
  expect(w.vm.sessionData.phase).toBe('')
  expect(w.vm.ended).toBe(true)
  monitor('Lobby')
  expect(w.vm.ended).toBe(false)
})
it('honors an empty session, drops old updates across games, and accepts the new selection', async () => {
  const w = await page()
  fire('session-complete', { phase: '', sequence: 6 })
  expect(w.vm.sessionData.subteams).toHaveLength(0)
  monitor('ChampSelect')
  fire('session-basic-info', payload('ChampSelect', 7, 910))
  fire('session-complete', payload('InProgress', 5, 526))
  fire('session-player-update', {
    subteamId: 1,
    index: 0,
    sequence: 5,
    player: payload('InProgress', 5, 526).subteams[0].players[0]
  })
  expect(w.vm.sessionData.phase).toBe('ChampSelect')
  expect(w.vm.sessionData.subteams[0].players[0].championId).toBe(910)
  monitor(null, false)
  expect(w.vm.sessionData.subteams).toHaveLength(0)
})
it('keeps the live roster while reconnecting and resets a scheduled retry on settlement', async () => {
  const w = await page()
  monitor('Reconnect')
  expect(w.vm.sessionData.subteams).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(2200)
  monitor('EndOfGame')
  const n = bus.invoke.mock.calls.length
  await vi.advanceTimersByTimeAsync(7000)
  expect(bus.invoke.mock.calls.length).toBe(n)
  expect(w.vm.sessionData.subteams).toEqual([])
})
it('removes asynchronously registered listeners if the user switches pages immediately', async () => {
  const w = mount(Test)
  w.unmount()
  await flushPromises()
  expect(bus.callbacks.size).toBe(0)
  expect(bus.invoke).not.toHaveBeenCalled()
})

it('never reopens the previous roster between a new selection heartbeat and a new snapshot', async () => {
  const w = await page()
  monitor('EndOfGame')
  monitor('ChampSelect')
  fire('session-complete', payload('InProgress', 5, 526))
  expect(w.vm.sessionData.subteams).toEqual([])
  fire('session-basic-info', payload('ChampSelect', 7, 910))
  expect(w.vm.sessionData.subteams[0].players[0].championId).toBe(910)
})
