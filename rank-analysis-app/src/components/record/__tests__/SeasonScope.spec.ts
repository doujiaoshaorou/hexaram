import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import naive, { NPagination, NSelect } from 'naive-ui'
import { personal, personalQueue, type HexDocument } from '@renderer/services/hexaram'
import { activeVersion, selectedSeason } from '@renderer/services/historySeason'
import { selectedSeasonId } from '@renderer/services/personalSeason'
import type { Game } from '@renderer/types/domain/match'
import ClientTotals from '../ClientTotals.vue'
import PersonalTotals from '../PersonalTotals.vue'
import MatchHistory from '../MatchHistory.vue'
import HexChampionPool from '../../gaming/HexChampionPool.vue'
import { createPinia, setActivePinia } from 'pinia'
import HistoryAudit from '../HistoryAudit.vue'
import RecordView from '@renderer/views/Record.vue'
import Personal from '@renderer/views/Personal.vue'
import { invoke } from '@tauri-apps/api/core'

const h = vi.hoisted(() => ({
  push: vi.fn(),
  route: { path: '/MyRecords', query: {} as Record<string, string> }
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {}, emit: async () => {} }))
vi.mock('@renderer/composables/useGameState', () => ({
  useGameState: () => ({ isConnected: ref(false), summoner: ref(null), currentPhase: ref(null) })
}))
vi.mock('@renderer/services/hexaram', async original => ({
  ...(await original<typeof import('@renderer/services/hexaram')>()),
  usePersonalHistory: () => ({
    personal,
    canSync: ref(false),
    loadingArchive: ref(false),
    syncing: ref(false),
    recovering: ref(false),
    sync: vi.fn(),
    recover: vi.fn()
  })
}))
vi.mock('vue-router', async original => ({
  ...(await original<typeof import('vue-router')>()),
  useRoute: () => h.route,
  useRouter: () => ({ push: h.push })
}))
vi.mock('naive-ui', async original => ({
  ...(await original<typeof import('naive-ui')>()),
  useMessage: () => ({ success: vi.fn(), error: vi.fn() })
}))
vi.mock('@renderer/composables/useBreakpoint', () => ({
  useBreakpoint: () => ({ isMobile: ref(false) })
}))
vi.mock('../AiSearchResults.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@renderer/composables/useTheme', () => ({ useTheme: () => ({ isDark: ref(true) }) }))
vi.mock('@renderer/services/ai/champion-names', () => ({
  championOptions: ref({}),
  loadChampionNames: async () => {},
  getChampionName: (id: number) => 'Hero' + id
}))
vi.mock('@renderer/services/mayhem', () => ({
  mayhemData: ref(null),
  getMayhem: async () => ({ augments: [] })
}))
vi.mock('@renderer/services/http', () => ({ assetPrefix: 'asset://test' }))
vi.mock('../detailWindow', () => ({ useDetailOpener: () => ({ isOpening: () => false }) }))
vi.mock('@renderer/composables/useRecordAssets', () => ({
  useRecordAssets: () => ({ preload: vi.fn(), augmentDetails: ref({}) })
}))
vi.mock('../MatchDetailModal.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('../RecordCard.vue', () => ({
  default: { name: 'RecordCard', props: ['games'], template: '<span>{{games.gameId}}</span>' }
}))
enableAutoUnmount(afterEach)
const makeGame = (id: number, version: string, champion: number, won: boolean, queue = 2400) =>
  ({
    platformId: 'TEST',
    queueId: queue,
    gameId: id,
    gameCreationDate: new Date(1750000000000 + id * 1000).toISOString(),
    gameDetail: { gameVersion: version, participants: [] },
    participants: [
      {
        championId: champion,
        stats: { win: won, kills: 4, assists: 8, deaths: 2, playerAugment1: champion + 100 }
      }
    ]
  }) as unknown as Game
const options = {
  global: {
    plugins: [naive],
    stubs: { WyRating: true, HistorySyncStatus: true, HistoryAudit: true, RelationshipPanel: true }
  }
}
beforeEach(() => {
  h.route.path = '/MyRecords'
  h.route.query = {}
  h.push.mockReset()
  vi.mocked(invoke).mockImplementation(async (cmd: string) =>
    cmd === 'get_hex_champion_pool' ? { phase: 'Lobby', queue: 0, bench: [], allies: [] } : []
  )
  activeVersion.value = '16.24'
  selectedSeason.value = 'current'
  personalQueue.value = 2400
  personal.value = {
    account: { puuid: 'test', region: 'TEST', riotId: 'Example#1' },
    sync: {},
    games: [
      makeGame(1, '15.24', 10, false),
      makeGame(2, '16.1', 22, true),
      makeGame(3, '16.23', 22, false),
      makeGame(4, '16.24', 55, true, 2410)
    ],
    clientSummary: {
      queueId: 2400,
      wins: 4,
      losses: 5,
      gameId: 3,
      gameCreation: 1750000003000,
      observedAt: 1750000004
    }
  } as HexDocument
})
it('explains a change at a confirmed remake and closes the review on a queue switch', async () => {
  const restart = makeGame(3, '16.23', 22, false)
  restart.participants[0].stats.gameEndedInEarlySurrender = true
  personal.value = {
    ...personal.value!,
    games: [makeGame(2, '16.1', 22, true), restart],
    clientChecks: { 2: [4, 4], 3: [4, 5] }
  }
  const card = mount(ClientTotals, { props: { queue: 2400 }, ...options })
  const button = card.findAll('button').find(b => b.text().includes('查看差额'))
  expect(button).toBeTruthy()
  await button!.trigger('click')
  await flushPromises()
  expect(document.body.textContent).toContain('重开')
  expect(document.body.textContent).toContain('Hero22')
  expect(document.body.textContent).toContain('首条结算')
  await card.setProps({ queue: 2410 })
  await flushPromises()
  expect(card.text()).not.toContain('查看差额')
})
it('clearly labels a lower client total and does not mix in the other mode', async () => {
  personal.value = {
    ...personal.value!,
    clientSummary: null,
    clientChecks: { 3: [1, 0], 4: [21, 29] }
  }
  const card = mount(ClientTotals, { props: { queue: 2400 }, ...options })
  expect(card.text()).toContain('客户端少 0 胜、1 负')
  expect(card.text()).not.toContain('29 负')
})
it('shows a verified season counter separately from incomplete archive totals', async () => {
  const card = mount(ClientTotals, { props: { queue: 2400 }, ...options })
  expect(card.text()).toContain('4 胜')
  expect(card.text()).toContain('5 负')
  expect(card.text()).toContain('相差 7 场')
  expect(card.text()).toContain('3 胜')
  expect(card.text()).toContain('4 负')
  selectedSeason.value = 15
  await nextTick()
  expect(card.text()).not.toContain('客户端结算')
  selectedSeason.value = 'current'
  await card.setProps({ queue: 2410 })
  expect(card.text()).not.toContain('4 胜')
})
it('switches the sidebar, rating input, recommendations and list together', async () => {
  const totals = mount(PersonalTotals, options)
  const list = mount(MatchHistory, options)
  const pool = mount(HexChampionPool, options)
  await flushPromises()
  expect(totals.text()).toContain('1 胜 / 1 负')
  expect(totals.findComponent({ name: 'WyRating' }).props('games')).toHaveLength(3)
  expect(list.findAll('.list-item')).toHaveLength(2)
  expect(pool.text()).toContain('Hero22')
  expect(pool.text()).not.toContain('Hero10')
  selectedSeason.value = 15
  await flushPromises()
  expect(selectedSeasonId.value).toBe(15)
  expect(totals.text()).toContain('0 胜 / 1 负')
  expect(list.findAll('.list-item')).toHaveLength(1)
  expect(pool.text()).toContain('Hero10')
  expect(pool.text()).not.toContain('Hero22')
})
it('keeps a late game out of the difference until its own verified settlement arrives', async () => {
  const card = mount(ClientTotals, { props: { queue: 2400 }, ...options })
  const latest = makeGame(6, '16.24', 22, false)
  personal.value = { ...personal.value!, games: [...personal.value!.games, latest] }
  await nextTick()
  expect(card.text()).toContain('此后新增 1 场')
  expect(card.text()).toContain('待更新')
  expect(card.get('summary').text()).toMatch(/\d{1,2}:\d{2} 开局/)
  expect(card.text()).toContain('相差 7 场')
  expect(card.text()).toContain('5 负')
  personal.value = {
    ...personal.value!,
    clientSummary: {
      ...personal.value!.clientSummary!,
      gameId: 6,
      gameCreation: 1750000006000,
      losses: 6
    }
  }
  await nextTick()
  expect(card.text()).not.toContain('此后新增')
  expect(card.text()).not.toContain('待更新')
  expect(card.text()).toContain('6 负')
  expect(card.text()).toContain('相差 7 场')
})
it('keeps the same season for performance, augments and navigation into a match list', async () => {
  h.route.path = '/Performance'
  const page = mount(Personal, options)
  await flushPromises()
  expect(page.find('tbody').text()).toContain('Hero22')
  expect(page.find('tbody').text()).not.toContain('Hero10')
  selectedSeason.value = 15
  await flushPromises()
  expect(page.find('tbody').text()).toContain('Hero10')
  expect(page.find('tbody').text()).not.toContain('Hero22')
  await page.find('tbody button').trigger('click')
  expect(h.push).toHaveBeenCalledWith(
    expect.objectContaining({ query: expect.objectContaining({ season: '15', champion: 10 }) })
  )
  await page
    .findAll('button')
    .find(b => b.text() === '我的海克斯')!
    .trigger('click')
  expect(page.find('.augment-grid').text()).toContain('强化 110')
  expect(page.find('.augment-grid').text()).not.toContain('强化 122')
})
it('paginates the entire personal season and resets to the first page when it changes', async () => {
  personal.value = {
    ...personal.value!,
    games: [
      makeGame(1, '15.24', 10, false),
      ...Array.from({ length: 115 }, (_, i) => makeGame(i + 2, '16.1', 22, true))
    ]
  }
  const list = mount(MatchHistory, options)
  await flushPromises()
  const pagination = list.findComponent(NPagination)
  expect(pagination.props('pageCount')).toBe(12)
  pagination.vm.$emit('update:page', 12)
  await nextTick()
  expect(list.findAll('.list-item')).toHaveLength(5)
  selectedSeason.value = 15
  await nextTick()
  expect(pagination.props('page')).toBe(1)
  expect(list.findAll('.list-item')).toHaveLength(1)
})

it('mounts the offline records page with the archived player and season settlement', async () => {
  setActivePinia(createPinia())
  const wrapper = mount(RecordView, {
    global: {
      plugins: [naive],
      stubs: {
        WyRating: true,
        PlayerNoteBadge: true,
        UnifiedTagRow: true,
        HistorySyncStatus: true,
        RelationshipPanel: true
      }
    }
  })
  await flushPromises()
  expect(wrapper.text()).toContain('Example')
  expect(wrapper.text()).toContain('4 胜')
  expect(wrapper.text()).toContain('S16')
  expect(wrapper.findAll('.list-item')).toHaveLength(2)
  expect(wrapper.findComponent(HistoryAudit).exists()).toBe(true)
  expect(vi.mocked(invoke).mock.calls.map(c => c[0])).not.toContain('get_summoner_by_name')
  selectedSeason.value = 15
  await flushPromises()
  expect(wrapper.find('.settlement').exists()).toBe(false)
  expect(wrapper.findAll('.list-item')).toHaveLength(1)
})

it('shows the same hero in different seasons without changing the main filter or mixing modes', async () => {
  h.route.path = '/Performance'
  h.route.query = { recent: '1' }
  personal.value = {
    ...personal.value!,
    games: [
      ...personal.value!.games,
      makeGame(5, '15.24', 22, true),
      makeGame(6, '16.24', 22, true, 2410)
    ]
  }
  const page = mount(Personal, options)
  await flushPromises()
  const compare = page.get('.compare-seasons')
  await compare.trigger('click')
  const comparison = page.findAll('.comparison-row')
  expect(comparison).toHaveLength(2)
  expect(
    comparison[0]
      .findAll('td')
      .slice(0, 5)
      .map(c => c.text())
  ).toEqual(['S16', '2', '1 / 1', '50.00%', '6.00'])
  expect(
    comparison[1]
      .findAll('td')
      .slice(0, 5)
      .map(c => c.text())
  ).toEqual(['S15', '1', '1 / 0', '100.00%', '6.00'])
  expect(selectedSeasonId.value).toBe(16)
  expect(page.get('.archive-info').text()).toContain('已筛选 1 场')
  await compare.trigger('click')
  expect(page.find('.comparison-row').exists()).toBe(false)
})

it('keeps the all-heroes selection when a linked augment has no champion constraint', async () => {
  h.route.query = { champion: '0', augment: '122', season: 'current' }
  const list = mount(MatchHistory, options)
  await flushPromises()
  const champion = list
    .findAllComponents(NSelect)
    .find(s => s.classes().includes('filter-champion'))!
  expect(champion.props('value')).toBe(-1)
  expect(champion.props('options')).toContainEqual(
    expect.objectContaining({ value: -1, label: '全部英雄' })
  )
  expect(list.findAll('.list-item')).toHaveLength(2)
})

it('restores the query mode for both the list and totals without changing personal stats', async () => {
  h.route.path = '/Record'
  h.route.query = { name: 'Another#2', region: 'NJ100' }
  vi.mocked(invoke)
    .mockClear()
    .mockImplementation(async (cmd: string) => {
      if (cmd === 'get_config') return { value: 2410 }
      if (cmd === 'query_hex_history') return { games: { games: [] }, endIndex: 0 }
      return []
    })
  const view = mount(RecordView, {
    global: { plugins: [naive], stubs: { UserRecord: true, WyRating: true } }
  })
  await flushPromises()
  const requests = vi.mocked(invoke).mock.calls.filter(call => call[0] === 'query_hex_history')
  expect(requests).toHaveLength(2)
  for (const [, args] of requests) expect(args).toMatchObject({ queue: 2410, season: 16 })
  const filter = view.findAllComponents(NSelect).find(s => s.classes().includes('filter-mode'))!
  filter.vm.$emit('update:value', 2450)
  await flushPromises()
  expect(invoke).toHaveBeenCalledWith('put_config', {
    key: 'settings.user.selectMode',
    value: { value: 2450 }
  })
  expect(personalQueue.value).toBe(2400)
})
