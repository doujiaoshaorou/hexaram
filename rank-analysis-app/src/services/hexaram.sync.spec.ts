import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import type { App, Ref } from 'vue'
import { withSetup } from '@renderer/test-utils/withSetup'
import type { HexDocument } from './hexaram'

const h = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  connected: null as unknown as Ref<boolean>,
  summoner: null as unknown as Ref<{ puuid: string } | null>,
  phase: null as unknown as Ref<string | null>
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke: h.invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: h.listen }))
vi.mock('@renderer/composables/useGameState', async () => {
  const { ref } = await import('vue')
  h.connected = ref(false)
  h.summoner = ref(null)
  h.phase = ref(null)
  return {
    useGameState: () => ({ isConnected: h.connected, summoner: h.summoner, currentPhase: h.phase })
  }
})
import { usePersonalHistory, personal } from './hexaram'
import { activeVersion, selectedSeason } from './historySeason'
function doc(puuid = 'me', id = 1) {
  return { account: { puuid, region: 'NJ100' }, games: [{ gameId: id }], sync: {} } as HexDocument
}
function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>(r => {
    resolve = r
  })
  return { promise, resolve }
}
let app: App | undefined
const syncCalls = () => h.invoke.mock.calls.filter(c => c[0] === 'sync_hex_history').length
beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  h.invoke.mockReset()
  h.listen.mockReset().mockResolvedValue(() => {})
  h.connected.value = true
  h.summoner.value = { puuid: 'me' }
  h.phase.value = 'Lobby'
  h.invoke.mockImplementation(async command =>
    command === 'get_current_sgp_region'
      ? 'NJ100'
      : command === 'load_hex_history'
        ? null
        : doc(h.summoner.value!.puuid)
  )
})
afterEach(() => {
  app?.unmount()
  app = undefined
  vi.useRealTimers()
})
describe('automatic personal history synchronization', () => {
  it('does a bounded catch-up scan when idle and never starts it during play', async () => {
    const saved = () => ({
      ...doc(),
      sync: { at: Date.now() / 1000, coverage: 'available-window', boundaryOffset: 1000 }
    })
    h.invoke.mockImplementation(async command =>
      command === 'get_current_sgp_region' ? 'NJ100' : saved()
    )
    h.phase.value = 'InProgress'
    ;[, app] = withSetup(usePersonalHistory)
    await flushPromises()
    const deep = () =>
      h.invoke.mock.calls.filter(
        ([cmd, args]) => cmd === 'sync_hex_history' && args?.verifyWindow === true
      )
    await vi.advanceTimersByTimeAsync(4 * 60000)
    expect(deep()).toHaveLength(0)
    h.phase.value = 'None'
    await flushPromises()
    await vi.advanceTimersByTimeAsync(8 * 60000)
    expect(deep()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(15 * 60000)
    expect(deep()).toHaveLength(1)
  })
  it('surfaces a failed ID journal update and can recover without a progress listener', async () => {
    h.invoke.mockImplementation(async command => {
      if (command === 'get_current_sgp_region') return 'NJ100'
      if (command === 'recover_hex_history') throw new Error('编号清单损坏')
      return doc()
    })
    const [history, mounted] = withSetup(usePersonalHistory)
    app = mounted
    await flushPromises()
    expect(history.syncError.value).toContain('编号清单损坏')
    h.listen.mockRejectedValueOnce(new Error('progress unavailable'))
    h.invoke.mockImplementation(async () => doc('me', 14))
    await history.recover()
    expect(h.invoke).toHaveBeenCalledWith('recover_hex_history', { automatic: false })
    expect(personal.value?.games[0].gameId).toBe(14)
  })
  it('checks every available page on manual recovery and still tries local detail after a remote failure', async () => {
    const [history, mounted] = withSetup(usePersonalHistory)
    app = mounted
    await flushPromises()
    h.invoke.mockClear().mockImplementation(async (command: string) => {
      if (command === 'sync_hex_history') throw new Error('本次翻页失败')
      if (command === 'recover_hex_history') return doc('me', 7)
      return null
    })
    await history.recover()
    expect(h.invoke).toHaveBeenCalledWith(
      'sync_hex_history',
      expect.objectContaining({ verifyWindow: true })
    )
    expect(h.invoke).toHaveBeenCalledWith('recover_hex_history', { automatic: false })
    expect(personal.value?.games[0].gameId).toBe(7)
    expect(history.syncError.value).toContain('本次翻页失败')
  })
  it('does not launch the second recovery step after an account switch', async () => {
    const [history, mounted] = withSetup(usePersonalHistory)
    app = mounted
    await flushPromises()
    const gate = deferred<HexDocument>()
    h.invoke
      .mockClear()
      .mockImplementation(async (command: string, args?: { verifyWindow?: boolean }) => {
        if (command === 'sync_hex_history' && args?.verifyWindow) return gate.promise
        if (command === 'get_current_sgp_region') return 'NJ100'
        return doc('other', 8)
      })
    const pending = history.recover()
    await flushPromises()
    h.summoner.value = { puuid: 'other' }
    await flushPromises()
    gate.resolve(doc('me', 2))
    await pending
    await flushPromises()
    expect(h.invoke).not.toHaveBeenCalledWith('recover_hex_history', { automatic: false })
    expect(personal.value?.account.puuid).toBe('other')
  })
  it('checks a settlement event even when the phase does not change and stops when closed', async () => {
    const stop = vi.fn()
    h.listen.mockResolvedValue(stop)
    ;[, app] = withSetup(usePersonalHistory)
    await flushPromises()
    expect(h.listen).toHaveBeenCalledWith('hex-settlement-ready', expect.any(Function))
    const notify = h.listen.mock.calls.find(([name]) => name === 'hex-settlement-ready')![1]
    expect(syncCalls()).toBe(1)
    notify()
    await flushPromises()
    expect(syncCalls()).toBe(2)
    await vi.advanceTimersByTimeAsync(15000)
    await flushPromises()
    expect(syncCalls()).toBe(3)
    app.unmount()
    app = undefined
    expect(stop).toHaveBeenCalledOnce()
    notify()
    await flushPromises()
    expect(syncCalls()).toBe(3)
  })

  it('unsubscribes if the settlement listener becomes ready after unmount', async () => {
    const registration = deferred<() => void>()
    const stop = vi.fn()
    h.listen.mockReturnValue(registration.promise)
    ;[, app] = withSetup(usePersonalHistory)
    app.unmount()
    app = undefined
    registration.resolve(stop)
    await flushPromises()
    expect(stop).toHaveBeenCalledOnce()
  })
  it('ignores the previous account version and resets its season after offline browsing', async () => {
    h.connected.value = false
    h.summoner.value = null
    localStorage.setItem('hexaram.lastPuuid', 'previous')
    localStorage.setItem('hexaram.lastRegion', 'NJ100')
    h.invoke.mockImplementation(async command => {
      if (command === 'get_current_sgp_region') return 'NJ100'
      if (command === 'get_hex_game_version') return '17.1'
      return doc(h.summoner.value?.puuid ?? 'previous')
    })
    ;[, app] = withSetup(usePersonalHistory)
    await flushPromises()
    selectedSeason.value = 15
    h.connected.value = true
    await flushPromises()
    h.summoner.value = { puuid: 'me' }
    await flushPromises()
    expect(activeVersion.value).toBe('17.1')
    expect(selectedSeason.value).toBe('current')
  })
  it('remembers the newly loaded account even when both checks report no changes', async () => {
    localStorage.setItem('hexaram.lastPuuid', 'previous')
    localStorage.setItem('hexaram.lastRegion', 'HN1')
    h.invoke.mockImplementation(async command => {
      if (command === 'get_current_sgp_region') return 'NJ100'
      if (command === 'load_hex_history') return { ...doc(), revision: 'current' }
      return null
    })
    ;[, app] = withSetup(usePersonalHistory)
    await flushPromises()
    expect(localStorage.getItem('hexaram.lastPuuid')).toBe('me')
    expect(localStorage.getItem('hexaram.lastRegion')).toBe('NJ100')
    h.connected.value = false
    h.summoner.value = null
    await flushPromises()
    expect(personal.value?.account.puuid).toBe('me')
    expect(syncCalls()).toBe(1)
  })
  it('waits for the signed-in account before showing an archive on a connected client', async () => {
    h.summoner.value = null
    localStorage.setItem('hexaram.lastPuuid', 'previous')
    localStorage.setItem('hexaram.lastRegion', 'NJ100')
    h.invoke.mockImplementation(async command =>
      command === 'get_current_sgp_region' ? 'NJ100' : doc('previous')
    )
    ;[, app] = withSetup(usePersonalHistory)
    await flushPromises()
    expect(personal.value).toBeNull()
    expect(h.invoke).not.toHaveBeenCalled()
  })
  it('serializes startup, focus and manual refresh while a large archive is still loading', async () => {
    const wait = deferred<HexDocument>()
    h.invoke.mockImplementation(async command => {
      if (command === 'get_current_sgp_region') return 'NJ100'
      if (command === 'load_hex_history') return wait.promise
      if (command === 'sync_hex_history') return { ...doc('me', 2), revision: 'fresh' }
      return null
    })
    const [history, mounted] = withSetup(usePersonalHistory)
    app = mounted
    await flushPromises()
    await vi.advanceTimersByTimeAsync(20000)
    window.dispatchEvent(new Event('focus'))
    void history.sync()
    void history.recover()
    await flushPromises()
    const early = syncCalls()
    wait.resolve({ ...doc(), revision: 'cached' })
    await flushPromises()
    expect(early).toBe(0)
    expect(syncCalls()).toBe(1)
    expect(h.invoke).toHaveBeenCalledWith('sync_hex_history', { knownRevision: 'cached' })
    expect(personal.value?.games[0].gameId).toBe(2)
  })
  it('does not restart a pending refresh when the window closes mid-request', async () => {
    const wait = deferred<HexDocument>()
    h.invoke.mockImplementation(async command => {
      if (command === 'get_current_sgp_region') return 'NJ100'
      if (command === 'load_hex_history') return null
      if (command === 'sync_hex_history') return wait.promise
      return null
    })
    const [history, mounted] = withSetup(usePersonalHistory)
    app = mounted
    await flushPromises()
    void history.sync()
    app.unmount()
    app = undefined
    wait.resolve(doc())
    await flushPromises()
    expect(syncCalls()).toBe(1)
    expect(personal.value).toBeNull()
  })
  it('keeps rendered games and advances the check time on unchanged replies', async () => {
    const previous = { ...doc(), revision: 'v1' }
    h.invoke.mockImplementation(async command => {
      if (command === 'get_current_sgp_region') return 'NJ100'
      if (command === 'load_hex_history') return previous
      if (command === 'sync_hex_history' || command === 'recover_hex_history') return null
      throw Error('unexpected IPC')
    })
    const [history, mounted] = withSetup(usePersonalHistory)
    app = mounted
    await flushPromises()
    const games = personal.value!.games
    expect(history.syncError.value).toBe('')
    expect(h.invoke).toHaveBeenCalledWith('sync_hex_history', { knownRevision: 'v1' })
    expect(h.invoke).toHaveBeenCalledWith('recover_hex_history', {
      automatic: true,
      knownRevision: 'v1'
    })
    await vi.advanceTimersByTimeAsync(60000)
    expect(history.lastCheckedAt.value).toBe(Date.now())
    expect(personal.value!.games).toBe(games)
  })
  it('uses the newly saved revision for recovery and never drops a late new game', async () => {
    h.invoke.mockImplementation(async command => {
      if (command === 'get_current_sgp_region') return 'NJ100'
      if (command === 'load_hex_history') return { ...doc(), revision: 'v1' }
      if (command === 'sync_hex_history') return { ...doc('me', 2), revision: 'v2' }
      return { ...doc('me', 3), revision: 'v3' }
    })
    ;[, app] = withSetup(usePersonalHistory)
    await flushPromises()
    expect(h.invoke).toHaveBeenCalledWith('recover_hex_history', {
      automatic: true,
      knownRevision: 'v2'
    })
    expect(personal.value?.games[0].gameId).toBe(3)
  })
  it('does not start a manual recovery against an offline client', async () => {
    h.connected.value = false
    const [history, mounted] = withSetup(usePersonalHistory)
    app = mounted
    await flushPromises()
    await history.recover()
    expect(h.invoke.mock.calls.map(c => c[0])).not.toContain('recover_hex_history')
  })
  it('checks local logs on startup and keeps retrying delayed settlements during the next game', async () => {
    ;[, app] = withSetup(usePersonalHistory)
    await flushPromises()
    expect(h.invoke).toHaveBeenCalledWith('recover_hex_history', { automatic: true })
    expect(syncCalls()).toBe(1)
    h.phase.value = 'PreEndOfGame'
    await flushPromises()
    expect(syncCalls()).toBe(2)
    h.phase.value = 'InProgress'
    await flushPromises()
    h.invoke.mockImplementation(async command =>
      command === 'get_current_sgp_region' ? 'NJ100' : doc('me', 2)
    )
    await vi.advanceTimersByTimeAsync(15000)
    await flushPromises()
    expect(personal.value?.games[0].gameId).toBe(2)
    expect(syncCalls()).toBe(3)
    await vi.advanceTimersByTimeAsync(360000)
    await flushPromises()
    expect(syncCalls()).toBeGreaterThan(10)
  })
  it('recovers even when the server sync fails and resumes periodic retries', async () => {
    h.invoke.mockImplementation(async command => {
      if (command === 'get_current_sgp_region') return 'NJ100'
      if (command === 'load_hex_history') return doc()
      if (command === 'sync_hex_history') throw new Error('not ready')
      return doc()
    })
    ;[, app] = withSetup(usePersonalHistory)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(60000)
    await flushPromises()
    expect(syncCalls()).toBe(2)
    expect(h.invoke).toHaveBeenCalledWith('recover_hex_history', { automatic: true })
  })
  it('queues a refresh requested while an earlier sync is running', async () => {
    const wait = deferred<HexDocument>()
    let calls = 0
    h.invoke.mockImplementation(async command =>
      command === 'get_current_sgp_region'
        ? 'NJ100'
        : command === 'load_hex_history'
          ? null
          : command === 'sync_hex_history' && ++calls === 1
            ? wait.promise
            : doc()
    )
    const [history, mounted] = withSetup(usePersonalHistory)
    app = mounted
    await flushPromises()
    void history.sync()
    void history.sync()
    wait.resolve(doc())
    await flushPromises()
    expect(syncCalls()).toBe(2)
  })
  it('discards the previous account response and synchronizes the new account', async () => {
    const wait = deferred<HexDocument>()
    h.invoke.mockImplementation(async command =>
      command === 'get_current_sgp_region'
        ? 'NJ100'
        : command === 'load_hex_history'
          ? null
          : command === 'sync_hex_history' && h.summoner.value!.puuid === 'me'
            ? wait.promise
            : doc('other', 9)
    )
    ;[, app] = withSetup(usePersonalHistory)
    await flushPromises()
    h.summoner.value = { puuid: 'other' }
    await flushPromises()
    wait.resolve(doc())
    await flushPromises()
    expect(personal.value?.account.puuid).toBe('other')
    expect(personal.value?.games[0].gameId).toBe(9)
  })
  it('refreshes on focus and stops all timers after closing', async () => {
    ;[, app] = withSetup(usePersonalHistory)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(20000)
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(syncCalls()).toBe(2)
    app.unmount()
    app = undefined
    await vi.advanceTimersByTimeAsync(120000)
    window.dispatchEvent(new Event('focus'))
    await flushPromises()
    expect(syncCalls()).toBe(2)
  })
  it('loads the previous archive while offline without invoking synchronization', async () => {
    h.connected.value = false
    h.summoner.value = null
    localStorage.setItem('hexaram.lastPuuid', 'me')
    localStorage.setItem('hexaram.lastRegion', 'NJ100')
    h.invoke.mockResolvedValue(doc())
    ;[, app] = withSetup(usePersonalHistory)
    await flushPromises()
    expect(personal.value?.account.puuid).toBe('me')
    expect(syncCalls()).toBe(0)
  })
})
