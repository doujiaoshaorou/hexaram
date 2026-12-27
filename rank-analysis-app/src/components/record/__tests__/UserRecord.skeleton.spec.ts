/**
 * UserRecord.vue · 骨架屏加载态测试
 *
 * 守护：数据回来前渲染骨架而非默认假值；切换玩家回到骨架；请求失败回落默认渲染。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'
import naive from 'naive-ui'
import RankCard from '../RankCard.vue'
import RecentStatsTable from '../RecentStatsTable.vue'

const h = vi.hoisted(() => ({
  invoke: vi.fn(),
  route: null as null | { query: Record<string, string> }
}))

vi.mock('@tauri-apps/api/core', () => ({ invoke: h.invoke }))
vi.mock('@renderer/services/ipc', () => ({
  getConfigByIpc: vi.fn(() => Promise.resolve(0)),
  putConfigByIpc: vi.fn(() => Promise.resolve()),
  getGameModesByIpc: vi.fn(() => Promise.resolve([]))
}))
vi.mock('@tauri-apps/api/event', () => ({
  emit: vi.fn(() => Promise.resolve()),
  listen: vi.fn(() => Promise.resolve(() => {}))
}))
vi.mock('@renderer/composables/useGameState', async () => {
  const { ref } = await import('vue')
  return { useGameState: () => ({ summoner: ref(null) }) }
})
vi.mock('naive-ui', async importOriginal => {
  const actual = await importOriginal<typeof import('naive-ui')>()
  return { ...actual, useMessage: () => ({ success: vi.fn(), error: vi.fn() }) }
})
vi.mock('vue-router', async importOriginal => {
  const actual = await importOriginal<typeof import('vue-router')>()
  const { reactive } = await import('vue')
  h.route = reactive({ query: { name: 'Alpha#1' } })
  return { ...actual, useRoute: () => h.route }
})

// 静态导入（vi.mock 会被提升到其前）：编译耗时计入收集阶段，不占用例超时
import UserRecord from '../UserRecord.vue'

enableAutoUnmount(afterEach)
afterEach(() => {
  vi.restoreAllMocks()
})

const stubs = {
  RelationshipPanel: true,
  RankCard: true,
  RecentStatsTable: true,
  PlayerNoteBadge: true,
  UnifiedTagRow: true
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(res => {
    resolve = res
  })
  return { promise, resolve }
}

function answer(cmd: string): unknown {
  switch (cmd) {
    case 'get_summoner_by_name':
      return { puuid: 'p1', gameName: 'Alpha', tagLine: '1', profileIconId: 1, summonerLevel: 30 }
    case 'get_rank_by_name':
      return { queueMap: {} }
    case 'get_platform_name_by_name':
      return '联盟一区'
    case 'get_win_rate_by_name_mode':
      return { wins: 1, losses: 1, winRate: 50 }
    case 'get_user_tag_by_name':
      return { tag: [], recentData: {} }
    default:
      return undefined
  }
}

function loadingStates(w: ReturnType<typeof mount>) {
  return {
    identity: w.find('.user-record-identity-sk').exists(),
    // 海克斯资料侧栏只展示身份与近期表现，不应挂载峡谷排位卡片。
    rank: w.findAllComponents(RankCard).map(c => c.props('loading')),
    recent: w.findComponent(RecentStatsTable).props('loading')
  }
}

describe('UserRecord.vue 骨架屏', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    h.invoke.mockReset()
    if (h.route) h.route.query = { name: 'Alpha#1' }
  })

  it('shows skeletons instead of placeholder zeros until data arrives', async () => {
    const summoner = deferred<unknown>()
    h.invoke.mockImplementation(async (cmd: string) =>
      cmd === 'get_summoner_by_name' ? summoner.promise : answer(cmd)
    )
    const w = mount(UserRecord, { global: { plugins: [naive], stubs } })
    await flushPromises()
    expect(loadingStates(w)).toEqual({ identity: true, rank: [], recent: true })

    expect(h.invoke).not.toHaveBeenCalledWith('get_user_tag_by_name', expect.anything())
    summoner.resolve(answer('get_summoner_by_name'))
    await flushPromises()
    expect(loadingStates(w)).toEqual({ identity: false, rank: [], recent: false })
    expect(h.invoke.mock.calls.map(([cmd]) => cmd)).not.toContain('get_rank_by_name')
    expect(w.text()).toContain('Alpha')
    w.unmount()
  })

  it('returns to skeletons when switching to another player', async () => {
    h.invoke.mockImplementation(async (cmd: string) => answer(cmd))
    const w = mount(UserRecord, { global: { plugins: [naive], stubs } })
    await flushPromises()
    expect(loadingStates(w).identity).toBe(false)

    const next = deferred<unknown>()
    h.invoke.mockImplementation(async (cmd: string) =>
      cmd === 'get_summoner_by_name' ? next.promise : answer(cmd)
    )
    h.route!.query = { name: 'Beta#2' }
    await flushPromises()
    expect(loadingStates(w)).toEqual({ identity: true, rank: [], recent: true })

    next.resolve({ ...(answer('get_summoner_by_name') as object), gameName: 'Beta' })
    await flushPromises()
    expect(loadingStates(w).identity).toBe(false)
    expect(w.text()).toContain('Beta')
    expect(w.text()).not.toContain('Alpha')
    w.unmount()
  })

  it('falls back to default rendering when loading fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    h.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_summoner_by_name') throw new Error('lcu down')
      return answer(cmd)
    })
    const w = mount(UserRecord, { global: { plugins: [naive], stubs } })
    await flushPromises()
    expect(loadingStates(w)).toEqual({ identity: false, rank: [], recent: false })
    w.unmount()
  })

  it('switches regions for the same name and ignores a late region label', async () => {
    const delayed = deferred<unknown>()
    h.invoke.mockImplementation(async cmd =>
      cmd === 'get_sgp_regions' ? delayed.promise : answer(cmd)
    )
    const w = mount(UserRecord, { global: { plugins: [naive], stubs } })
    await flushPromises()
    h.route!.query = { name: 'Alpha#1', region: 'NJ100' }
    await flushPromises()
    expect(w.findComponent(RecentStatsTable).exists()).toBe(false)
    h.route!.query = { name: 'Alpha#1' }
    await flushPromises()
    delayed.resolve([{ label: '联盟二区', value: 'NJ100' }])
    await flushPromises()
    expect(w.text()).toContain('联盟一区')
    expect(w.findComponent(RecentStatsTable).exists()).toBe(true)
    w.unmount()
  })

  it('clears the old player if the next lookup fails', async () => {
    h.invoke.mockImplementation(async cmd => answer(cmd))
    const w = mount(UserRecord, { global: { plugins: [naive], stubs } })
    await flushPromises()
    expect(w.text()).toContain('Alpha')
    h.invoke.mockRejectedValueOnce(new Error('offline'))
    h.route!.query = { name: 'Beta#2' }
    await flushPromises()
    expect(w.text()).not.toContain('Alpha')
    expect(w.text()).toContain('Beta')
    w.unmount()
  })

  it('refetches recent stats for the selected season and ignores a late previous season', async () => {
    const season = ref(16)
    const slow = deferred<unknown>()
    h.invoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'get_user_tag_by_name') {
        if (args.season === 16) return slow.promise
        return { tag: [], recentData: { selectWins: 4, selectLosses: 6 } }
      }
      return answer(cmd)
    })
    const w = mount(UserRecord, {
      global: { plugins: [naive], stubs, provide: { recordSeason: season, queryQueue: ref(2400) } }
    })
    await flushPromises()
    expect(h.invoke).toHaveBeenCalledWith(
      'get_user_tag_by_name',
      expect.objectContaining({ season: 16, mode: 2400 })
    )
    season.value = 15
    await flushPromises()
    slow.resolve({ tag: [], recentData: { selectWins: 20, selectLosses: 0 } })
    await flushPromises()
    expect(w.findComponent(RecentStatsTable).props('recentData').selectWins).toBe(4)
    expect(w.findComponent(RecentStatsTable).props('loading')).toBe(false)
    w.unmount()
  })
})
