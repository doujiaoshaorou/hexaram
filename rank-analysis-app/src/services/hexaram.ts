import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { ref, shallowRef, computed, watch, onMounted, onUnmounted } from 'vue'
import type { Game } from '@renderer/types/domain/match'
import { isEarlyEnd } from './historyAudit'
import type { Checkpoints } from './settlementReview'
import { activeVersion, selectedSeason, type ClientSettlement } from './historySeason'
import { useGameState } from '@renderer/composables/useGameState'

export const HEX_QUEUES = [2400, 2410, 2450]
export const isHex = (queue: number) => HEX_QUEUES.includes(queue)
export const hexModes = [
  { label: '普通海克斯', value: 2400 },
  { label: '巅峰赛', value: 2410 },
  { label: '经典版', value: 2450 },
  { label: '全部海克斯', value: 0 }
]
export interface RecoveryProgress {
  processed: number
  total: number
  added: number
  failures: number
}
export interface HexDocument {
  /** Process-local identifier. Only sent back while displaying this exact archive. */
  revision?: string
  recovery?: RecoveryProgress & {
    logIds: number
    recoveredTotal?: number
    retryCount?: number
    warning?: string
    at: number
  }
  clientSummary?: ClientSettlement | null
  clientSummaries?: Record<string, ClientSettlement> | null
  clientChecks?: Checkpoints | null
  account: {
    puuid: string
    region: string
    riotId: string
    profileIconId: number
    summonerLevel: number
  }
  games: Game[]
  sync: {
    coverage: string
    boundaryOffset: number
    warning?: string
    at: number
    audit?: { at: number; checked: number; added: number; incomplete: number } | null
  }
}
// Archive snapshots are replaced as a whole. Avoid proxying every game and participant.
export const personal = shallowRef<HexDocument | null>(null)
const loadingArchive = ref(false)
export const personalQueue = ref(2400)
export const syncing = ref(false)
export const recovering = ref(false)
export const checkingWindow = ref(false)
export const recoveryProgress = ref<RecoveryProgress | null>(null)
export const syncError = ref('')
const lastCheckedAt = ref<number | null>(null)
let generation = 0
let activeIdentity = '\u0000'
let ready = false
let pendingSync = false
let lastSyncStarted = 0
let nextWindowAttempt = 0
let lastSignedIn = ''
const playingPhases = new Set([
  'ChampSelect',
  'GameStart',
  'InProgress',
  'Reconnect',
  'WaitingForStats'
])
const settlementPhases = new Set(['PreEndOfGame', 'EndOfGame'])
export function usePersonalHistory() {
  const { summoner, currentPhase, isConnected } = useGameState()
  const canSync = computed(
    () => !!(isConnected.value && summoner.value?.puuid && !loadingArchive.value)
  )
  function revisionArgs(puuid: string) {
    const current = personal.value
    return current?.account.puuid === puuid && current.revision
      ? { knownRevision: current.revision }
      : {}
  }
  function apply(doc: HexDocument | null, expected: string, token: number) {
    if (!doc || token !== generation || doc.account.puuid !== expected) return
    personal.value = doc
    localStorage.setItem('hexaram.lastPuuid', expected)
    localStorage.setItem('hexaram.lastRegion', doc.account.region)
  }
  async function load(puuid: string, token: number) {
    try {
      const region = isConnected.value
        ? await invoke<string>('get_current_sgp_region')
        : localStorage.getItem('hexaram.lastRegion')
      if (!region || token !== generation) return
      const doc = await invoke<HexDocument | null>('load_hex_history', { puuid, region })
      if (doc?.account.region === region) apply(doc, puuid, token)
    } catch (e) {
      if (token === generation) syncError.value = String(e)
    }
  }
  function sync() {
    return runSync(false)
  }
  async function runSync(verifyWindow: boolean) {
    if (!ready || !canSync.value || !summoner.value?.puuid) return
    if (syncing.value || recovering.value) {
      pendingSync = true
      return
    }
    pendingSync = false
    lastSyncStarted = Date.now()
    const expected = summoner.value.puuid,
      token = generation
    syncing.value = true
    checkingWindow.value = verifyWindow
    syncError.value = ''
    try {
      try {
        const doc = await invoke<HexDocument | null>('sync_hex_history', {
          ...revisionArgs(expected),
          ...(verifyWindow ? { verifyWindow: true } : {})
        })
        apply(doc, expected, token)
        if (
          token === generation &&
          personal.value?.account.puuid === expected &&
          !personal.value.sync?.warning
        )
          lastCheckedAt.value = Date.now()
      } catch (e) {
        if (token === generation) syncError.value = String(e)
      }
      // SGP can omit Mayhem games. Check recent local logs automatically too,
      // with a bounded batch so an old backlog cannot block the next result.
      if (token === generation && isConnected.value) {
        try {
          const recovered = await invoke<HexDocument | null>('recover_hex_history', {
            automatic: true,
            ...revisionArgs(expected)
          })
          apply(recovered, expected, token)
        } catch (e) {
          // Missing logs are handled by the backend. A genuine recovery error
          // must remain visible without discarding the successful server sync.
          if (token === generation && !syncError.value) syncError.value = String(e)
        }
      }
    } finally {
      checkingWindow.value = false
      syncing.value = false
      if (pendingSync || token !== generation) void sync()
    }
  }
  async function recover() {
    if (!ready || syncing.value || recovering.value || !canSync.value || !summoner.value?.puuid)
      return
    const token = generation,
      expected = summoner.value.puuid
    recovering.value = true
    recoveryProgress.value = null
    syncError.value = ''
    let unlisten: (() => void) | undefined
    try {
      unlisten = await listen<RecoveryProgress>('hex-history-recovery-progress', event => {
        if (token === generation) recoveryProgress.value = event.payload
      }).catch(() => undefined)
      if (token !== generation || !canSync.value) return
      checkingWindow.value = true
      nextWindowAttempt = Date.now() + 60 * 60000
      try {
        const checked = await invoke<HexDocument | null>('sync_hex_history', {
          ...revisionArgs(expected),
          verifyWindow: true
        })
        apply(checked, expected, token)
        if (token === generation && checked && !checked.sync?.warning)
          lastCheckedAt.value = Date.now()
      } catch (error) {
        // A failed remote scan must not prevent local recovery.
        if (token === generation) syncError.value = String(error)
      } finally {
        checkingWindow.value = false
      }
      if (token !== generation || !canSync.value || summoner.value?.puuid !== expected) return
      const doc = await invoke<HexDocument>('recover_hex_history', { automatic: false })
      apply(doc, expected, token)
    } catch (e) {
      if (token === generation) syncError.value = String(e)
    } finally {
      unlisten?.()
      recovering.value = false
      if (pendingSync || token !== generation) void sync()
    }
  }
  // Installed once by the persistent framework, not by each route.
  if (!ready) {
    ready = true
    watch(
      () => [summoner.value?.puuid, isConnected.value] as const,
      async ([id, connected]) => {
        // During login we do not know who is signing in. Only restore the last
        // offline archive while the client is actually disconnected.
        const identity = connected ? 'online:' + (id || '') : 'offline'
        if (identity === activeIdentity) return
        activeIdentity = identity
        nextWindowAttempt = Date.now() + 3 * 60000
        const token = ++generation
        lastCheckedAt.value = null
        syncError.value = ''
        recoveryProgress.value = null
        pendingSync = false
        // Remember the restored account even while the client is between login states.
        if (!connected) {
          activeVersion.value = ''
          lastSignedIn = localStorage.getItem('hexaram.lastPuuid') || lastSignedIn
        }
        if (connected && id) {
          if (lastSignedIn && lastSignedIn !== id) {
            selectedSeason.value = 'current'
            personalQueue.value = 2400
          }
          lastSignedIn = id
          activeVersion.value = ''
          void invoke<string>('get_hex_game_version')
            .then(version => {
              if (token === generation && typeof version === 'string') activeVersion.value = version
            })
            .catch(() => {
              /* The latest archived season remains available offline. */
            })
        }
        const cached = connected ? id : localStorage.getItem('hexaram.lastPuuid')
        loadingArchive.value = false
        if (
          !connected &&
          cached &&
          personal.value?.account.puuid === cached &&
          personal.value.account.region === localStorage.getItem('hexaram.lastRegion')
        )
          return
        personal.value = null
        if (!cached) return
        loadingArchive.value = true
        await load(cached, token)
        if (token !== generation) return
        loadingArchive.value = false
        if (connected) void sync()
      },
      { immediate: true }
    )
    let retryTimer: ReturnType<typeof setInterval> | undefined
    let retryUntil = 0
    let disposed = false
    let stopSettlement: (() => void) | undefined
    const refreshAfterGame = () => {
      if (disposed) return
      retryUntil = Date.now() + 5 * 60000
      void sync()
    }
    const refreshOnFocus = () => {
      if (Date.now() - lastSyncStarted > 15000) void sync()
    }
    watch(currentPhase, (p, old) => {
      if (
        (p && settlementPhases.has(p)) ||
        (old && playingPhases.has(old) && p && !playingPhases.has(p))
      ) {
        refreshAfterGame()
      }
    })
    onMounted(() => {
      // A client may briefly show the result without a visible phase change.
      // Only a notification crosses the IPC boundary. Rust verifies the counter.
      void listen('hex-settlement-ready', refreshAfterGame)
        .then(stop => {
          if (disposed) stop()
          else stopSettlement = stop
        })
        .catch(() => {
          /* Timed checks and phase changes remain available without the listener. */
        })
      // Retry settlement every 15s for five minutes, then keep catching up every
      // minute (also during the next game). A failed/early response is not final.
      retryTimer = setInterval(() => {
        if (syncing.value || recovering.value) return
        const now = Date.now()
        const interval = now < retryUntil ? 15000 : 60000
        if (now - lastSyncStarted < interval) return
        // The client list is bounded. Sweep older pages occasionally, without
        // delaying the normal login, champion selection or post-game checks.
        const audit = personal.value?.sync?.audit
        const idle = currentPhase.value === 'None' || currentPhase.value === 'Lobby'
        const verify = !!(
          canSync.value &&
          idle &&
          now >= retryUntil &&
          now >= nextWindowAttempt &&
          personal.value?.sync?.coverage === 'available-window' &&
          (!audit?.at || now - audit.at * 1000 >= 7 * 86400000)
        )
        if (verify) nextWindowAttempt = now + 60 * 60000
        void runSync(verify)
      }, 15000)
      window.addEventListener('focus', refreshOnFocus)
    })
    onUnmounted(() => {
      disposed = true
      stopSettlement?.()
      clearInterval(retryTimer)
      window.removeEventListener('focus', refreshOnFocus)
      ready = false
      loadingArchive.value = false
      pendingSync = false
      activeIdentity = '\u0000'
      generation++
    })
  }
  return {
    personal,
    loadingArchive,
    syncing,
    recovering,
    checkingWindow,
    recoveryProgress,
    syncError,
    sync,
    recover,
    canSync,
    lastCheckedAt
  }
}

export function selectHexGames(
  games: Game[],
  queue = 0,
  champion = 0,
  from = 0,
  recent = 0,
  includeRemakes = false
): Game[] {
  const unique = new Map<string, { game: Game; timestamp: number }>()
  for (const g of games) {
    if (
      !isHex(g.queueId) ||
      (!includeRemakes && isEarlyEnd(g)) ||
      (queue && g.queueId !== queue) ||
      !g.participants[0] ||
      (champion && g.participants[0].championId !== champion)
    )
      continue
    const parsed = Date.parse(g.gameCreationDate)
    if (from > 0 && (!Number.isFinite(parsed) || parsed < from)) continue
    unique.set(`${g.platformId}:${g.gameId}`, {
      game: g,
      timestamp: Number.isFinite(parsed) ? parsed : 0
    })
  }
  const sorted = [...unique.values()].sort((a, b) => b.timestamp - a.timestamp)
  return (recent > 0 ? sorted.slice(0, recent) : sorted).map(row => row.game)
}
export function summary(games: Game[]) {
  let played = 0,
    wins = 0,
    takedowns = 0,
    deaths = 0
  for (const game of games) {
    const stats = game.participants[0]?.stats
    if (typeof stats?.win !== 'boolean' || isEarlyEnd(game)) continue
    played++
    if (stats.win) wins++
    takedowns += (stats.kills ?? 0) + (stats.assists ?? 0)
    deaths += stats.deaths ?? 0
  }
  return {
    games: played,
    wins,
    losses: played - wins,
    winRate: played ? wins / played : null,
    kda: takedowns / Math.max(1, deaths)
  }
}

function addGame(groups: Map<number, Game[]>, id: number, game: Game) {
  const group = groups.get(id)
  if (group) group.push(game)
  else groups.set(id, [game])
}

export function championStats(games: Game[]) {
  const groups = new Map<number, Game[]>()
  for (const g of games) {
    if (isEarlyEnd(g)) continue
    const id = g.participants[0]?.championId
    if (id) addGame(groups, id, g)
  }
  return [...groups].map(([id, gs]) => ({ id, ...summary(gs) })).sort((a, b) => b.games - a.games)
}
export function augmentStats(games: Game[]) {
  const baseline = new Map(championStats(games).map(row => [row.id, row.winRate]))
  const groups = new Map<number, Game[]>()
  for (const g of games) {
    if (isEarlyEnd(g)) continue
    const s = g.participants[0]?.stats
    if (!s) continue
    const ids = new Set(
      [
        s.playerAugment1,
        s.playerAugment2,
        s.playerAugment3,
        s.playerAugment4,
        s.playerAugment5,
        s.playerAugment6
      ].filter(id => id > 0)
    )
    for (const id of ids) addGame(groups, id, g)
  }
  return [...groups]
    .map(([id, gs]) => {
      const stats = summary(gs),
        heroes = championStats(gs).map(h => ({
          ...h,
          baseline: baseline.get(h.id) ?? null
        }))
      // Same-champion baseline weighted by the augment's actual champion sample mix.
      const expected =
        heroes.reduce((sum, h) => sum + (h.baseline ?? 0) * h.games, 0) / Math.max(1, stats.games)
      return {
        id,
        ...stats,
        heroes,
        delta: stats.winRate === null ? null : stats.winRate - expected
      }
    })
    .sort((a, b) => b.games - a.games)
}
export const personalGames = computed(() => selectHexGames(personal.value?.games || []))
