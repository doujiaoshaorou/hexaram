// The Champions route is a Mayhem board. Keep lane/ranked sorting tests on
// ChampionTierTable, and test real Mayhem datasets at this page boundary.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import naive from 'naive-ui'
import { invoke } from '@tauri-apps/api/core'
import { mayhemData, mayhemError } from '@renderer/services/mayhem'
import { publicRates } from '@renderer/services/mayhemStats'
import { championOptions } from '@renderer/services/ai/champion-names'
import Champions from '../Champions.vue'
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }))
vi.mock('@renderer/services/http', () => ({ assetPrefix: '/assets' }))

const page = () =>
  mount(Champions, {
    global: {
      plugins: [naive],
      stubs: {
        Drawer: { props: ['show'], template: '<aside v-if="show"><slot/></aside>' },
        DrawerContent: { template: '<div><slot name="header"/><slot/></div>' }
      }
    }
  })
const champions = [
  { champion_id: 526, id: 526, key: 'rell', tier: 2, rank: 5, name: '镕铁少女' },
  { champion_id: 910, id: 910, key: 'hwei', tier: 2, rank: 4, name: '异画师' },
  { champion_id: 4, id: 4, key: 'twistedfate', tier: 0, rank: 1, name: '卡牌大师' }
]
const board = () => ({
  champions,
  augments: [],
  stale: false,
  source: 'test',
  patch: '16.24',
  fetchedAt: Date.now() / 1000
})
const rates = () => ({
  championId: 0,
  mode: 'aram-mayhem' as const,
  provider: 'luandou' as const,
  patch: '16.24',
  source: 'test',
  fetchedAt: Date.now() / 1000,
  stale: false,
  rows: champions.map((c, i) => ({
    ...c,
    title: ['芮尔', '彗', '崔斯特'][i],
    tier: ['S', 'A', 'S'][i],
    games: 500,
    winRate: [0.57, 0.51, 0.54][i]
  }))
})
enableAutoUnmount(afterEach)
beforeEach(() => {
  mayhemError.value = ''
  mayhemData.value = board()
  publicRates.value = rates()
  championOptions.value = { 910: { value: 910, realName: '彗', label: '异画师', nickname: '画家' } }
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async (cmd, args) => {
      const p = args as Record<string, unknown>
      if (cmd === 'get_mayhem_data') return board()
      if (cmd === 'get_mayhem_rates') return rates()
      if (cmd === 'get_mayhem_items')
        return {
          championId: p.championId,
          mode: 'aram-mayhem',
          patch: '16.24',
          fetchedAt: Date.now() / 1000,
          groups: [
            {
              key: 'items',
              rows: [{ items: [{ id: 1, name: '测试装备' }], play: 250, winRate: 0.6 }]
            }
          ]
        }
      if (cmd === 'get_mayhem_augments')
        return {
          ...rates(),
          championId: p.championId,
          provider: p.provider,
          rows: Array.from({ length: 75 }, (_, i) => ({
            id: i + 1,
            name: '测试海克斯' + i,
            desc: '技能说明',
            tier: i % 4,
            rarity: i % 2 ? 1 : 4,
            games: 222,
            winRate: 0.552
          }))
        }
      if (cmd === 'get_asset_details') return []
      throw Error('Unexpected command ' + cmd)
    })
})
it('shows only tier groups in strength order and each hero once in rank order', async () => {
  const w = page()
  await flushPromises()
  expect(w.findAll('.tier-group').map(g => g.attributes('data-tier'))).toEqual(['T0', 'T2'])
  expect(w.findAll('.hero-tile').map(g => g.attributes('data-id'))).toEqual(['4', '910', '526'])
  expect(w.findAll('.hero-tile img')).toHaveLength(3)
  expect(invoke).not.toHaveBeenCalledWith('get_mayhem_augments', expect.anything())
})
it('selects one tier and can return to all champions', async () => {
  const w = page()
  await flushPromises()
  await w.get('[data-filter="T2"]').trigger('click')
  expect(w.findAll('.hero-tile')).toHaveLength(2)
  await w.get('[data-filter="all"]').trigger('click')
  expect(w.findAll('.hero-tile')).toHaveLength(3)
})
it('keeps distinct T0, T1, and empty T0 states as data changes', async () => {
  const w = page()
  await flushPromises()
  mayhemData.value = { ...board(), champions: champions.map(c => ({ ...c, tier: 1 })) }
  await flushPromises()
  expect(w.find('.tier-group[data-tier="T0"]').exists()).toBe(false)
  expect(w.get('.tier-group[data-tier="T1"]').findAll('button')).toHaveLength(3)
  expect(w.text()).toContain('本期暂无')
})
it('switches to the independent rate board without relabeling the OP tier', async () => {
  const w = page()
  await flushPromises()
  await w.get('[data-source="luandou"]').trigger('click')
  expect(w.get('.tier-group').attributes('data-tier')).toBe('S')
  expect(w.findAll('.hero-tile').map(g => g.attributes('data-id'))).toEqual(['526', '4', '910'])
  expect(w.get('.hero-tile').text()).toContain('57.0%')
})
it('preserves search across providers and starts with a usable alternative when OP.GG fails', async () => {
  mayhemData.value = null
  vi.mocked(invoke).mockRejectedValue(Error('offline'))
  const w = page()
  await flushPromises()
  expect(w.get('.tier-group').attributes('data-tier')).toBe('S')
  await w.get('input').setValue('画家')
  expect(w.findAll('.hero-tile')).toHaveLength(1)
  mayhemData.value = board()
  await flushPromises()
  await w.get('[data-source="opgg"]').trigger('click')
  expect(w.get('.hero-tile').attributes('data-id')).toBe('910')
})
it('opens the selected champion, requests equipment plus both augment pages, and searches past the first screen', async () => {
  const w = page()
  await flushPromises()
  await w.get('.hero-tile[data-id="526"]').trigger('click')
  await flushPromises()
  expect(w.get('aside').text()).toContain('芮尔')
  expect(w.get('aside').text()).toContain('测试装备')
  expect(w.get('aside').text()).toContain('测试海克斯')
  expect(w.get('aside').text()).toContain('55.2%')
  expect(invoke).toHaveBeenCalledWith('get_mayhem_items', { championId: 526 })
  for (const provider of ['opgg', 'luandou'])
    expect(invoke).toHaveBeenCalledWith(
      'get_mayhem_augments',
      expect.objectContaining({ championId: 526, key: 'rell', provider })
    )
  await w.get('aside input').setValue('测试海克斯74')
  expect(w.get('aside').text()).toContain('测试海克斯74')
  expect(w.findAll('aside .augment-list article')).toHaveLength(1)
})
it('uses a readable text placeholder if the portrait cannot load', async () => {
  const w = page()
  await flushPromises()
  await w.get('.hero-tile img').trigger('error')
  expect(w.get('.hero-tile').text()).toContain('崔斯特')
  expect(w.get('.hero-tile').find('.portrait-fallback').exists()).toBe(true)
})
it('clears an invalidated tier after refresh without unnecessarily clearing search', async () => {
  const w = page()
  await flushPromises()
  await w.get('[data-filter="T2"]').trigger('click')
  await w.get('input').setValue('芮尔')
  mayhemData.value = { ...board(), champions: champions.map(c => ({ ...c, tier: 3 })) }
  await flushPromises()
  expect(w.get('.tier-group').attributes('data-tier')).toBe('T3')
  expect(w.findAll('.hero-tile')).toHaveLength(1)
})
