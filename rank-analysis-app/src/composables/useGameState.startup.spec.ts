import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { useGameState } from './useGameState'
import Loading from '../views/Loading.vue'

const bus = vi.hoisted(() => ({
  handlers: new Map<string, (event: { payload: unknown }) => void>(),
  route: { path: '/Loading', name: 'Loading', meta: {} },
  push: vi.fn()
}))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'main' }) }))
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (event: string, handler: (event: { payload: unknown }) => void) => {
    bus.handlers.set(event, handler)
    return () => bus.handlers.delete(event)
  }
}))
vi.mock('../router', () => ({ default: { currentRoute: { value: bus.route }, push: bus.push } }))
vi.mock('./useLeagueLauncher', () => ({
  useLeagueLauncher: () => ({ launching: false, launchError: '', launchLeague: vi.fn() })
}))
vi.mock('../services/platform', () => ({ isWindows: () => false }))

const emit = (phase: string | null, connected = true) =>
  bus.handlers.get('game-state-changed')?.({
    payload: { phase, connected, summoner: connected ? { gameName: 'Player', tagLine: '1' } : null }
  })
let shell: VueWrapper
let view: VueWrapper | undefined
function loading() {
  view = mount(Loading, { global: { stubs: { LoadingComponent: true } } })
}

beforeEach(async () => {
  shell = mount(defineComponent({ setup: useGameState, template: '<div />' }))
  await flushPromises()
})
afterEach(() => {
  view?.unmount()
  view = undefined
  emit(null, false)
  shell.unmount()
  bus.push.mockClear()
})

describe('first connection while the loading page is mounted', () => {
  it.each(['ChampSelect', 'GameStart', 'InProgress', 'Reconnect'])(
    'opens only the current game on %s without a later record-page redirect',
    async phase => {
      loading()
      await flushPromises()
      emit(phase)
      await flushPromises()
      expect(bus.push.mock.calls.map(([target]) => target)).toEqual(['/Gaming'])
    }
  )

  it.each(['Lobby', 'EndOfGame'])('opens personal records once on %s', async phase => {
    loading()
    await flushPromises()
    emit(phase)
    await flushPromises()
    expect(bus.push.mock.calls.map(([target]) => target)).toEqual([
      { path: '/MyRecords', query: { name: 'Player#1' } }
    ])
  })

  it('stays put while offline and routes once for repeated live heartbeats', async () => {
    loading()
    emit(null, false)
    await flushPromises()
    expect(bus.push).not.toHaveBeenCalled()
    emit('ChampSelect')
    await flushPromises()
    emit('ChampSelect')
    await flushPromises()
    expect(bus.push.mock.calls.map(([target]) => target)).toEqual(['/Gaming'])
  })

  it('handles a loading view that mounted after the first live heartbeat', async () => {
    emit('ChampSelect')
    await flushPromises()
    bus.push.mockClear()
    loading()
    await flushPromises()
    expect(bus.push.mock.calls.map(([target]) => target)).toEqual(['/Gaming'])
  })
})
