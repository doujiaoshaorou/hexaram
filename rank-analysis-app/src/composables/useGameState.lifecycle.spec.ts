import { afterEach, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { useGameState } from './useGameState'

const bus = vi.hoisted(() => ({
  handlers: new Map<string, (event: { payload: unknown }) => void>(),
  push: vi.fn()
}))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'main' }) }))
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (event: string, handler: (event: { payload: unknown }) => void) => {
    bus.handlers.set(event, handler)
    return () => bus.handlers.delete(event)
  }
}))
vi.mock('../router', () => ({
  default: {
    currentRoute: {
      value: { path: '/Champions', name: 'Champions', meta: { offlineCapable: true } }
    },
    push: bus.push
  }
}))
const fire = (name: string, payload: unknown) => bus.handlers.get(name)?.({ payload })
const monitor = (phase: string | null, connected = true) =>
  fire('game-state-changed', { connected, phase, summoner: connected ? {} : null })
const Test = defineComponent({ setup: useGameState, template: '<div/>' })
afterEach(() => {
  bus.handlers.clear()
  bus.push.mockReset()
})

it('navigates on the confirmed new selection even when the session arrived first, once per transition', async () => {
  const w = mount(Test)
  await flushPromises()
  monitor('EndOfGame')
  fire('session-complete', { phase: 'InProgress', sequence: 7 })
  fire('session-complete', { phase: 'ChampSelect', sequence: 8 })
  expect(bus.push).not.toHaveBeenCalled()
  monitor('ChampSelect')
  expect(bus.push).toHaveBeenCalledTimes(1)
  monitor('ChampSelect')
  fire('session-complete', { phase: 'ChampSelect', sequence: 8 })
  expect(bus.push).toHaveBeenCalledTimes(1)
  expect(bus.push).toHaveBeenCalledWith('/Gaming')
  monitor('WaitingForStats')
  fire('session-complete', { phase: 'InProgress' })
  monitor(null, false)
  fire('session-complete', { phase: 'InProgress' })
  expect(bus.push).toHaveBeenCalledTimes(1)
  expect(w.vm.currentPhase).toBeNull()
  monitor('ChampSelect')
  expect(bus.push).toHaveBeenCalledTimes(2)
  w.unmount()
  expect(bus.handlers.size).toBe(0)
})
