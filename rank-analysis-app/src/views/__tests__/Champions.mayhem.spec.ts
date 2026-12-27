import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import naive from 'naive-ui'
import { invoke } from '@tauri-apps/api/core'
import { mayhemData, mayhemError } from '@renderer/services/mayhem'
import Champions from '../Champions.vue'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }))
vi.mock('@renderer/services/http', () => ({ assetPrefix: '' }))
enableAutoUnmount(afterEach)
const mountPage = () =>
  mount(Champions, {
    global: {
      plugins: [naive],
      stubs: {
        Drawer: { props: ['show'], template: '<aside v-if="show"><slot/></aside>' },
        DrawerContent: { template: '<div><slot/></div>' },
        MayhemItemRecommendations: true
      }
    }
  })
function snapshot(patch = '16.18') {
  return {
    champions: [
      { id: 1, champion_id: 86, key: 'Garen', name: '盖伦', tier: 2, rank: 5 },
      { id: 2, champion_id: 157, key: 'Yasuo', name: '亚索', tier: 1, rank: 2 }
    ],
    augments: [],
    fetchedAt: Date.now() / 1000,
    patch,
    stale: false,
    source: 'test'
  }
}
beforeEach(() => {
  mayhemData.value = null
  mayhemError.value = ''
  vi.mocked(invoke)
    .mockReset()
    .mockImplementation(async (cmd, args) => {
      if (cmd === 'get_champion_options')
        return [
          { label: '德玛西亚之力', realName: '盖伦', nickname: '大宝剑 (Garen)', value: 86 },
          { label: '疾风剑豪', realName: '亚索', nickname: '快乐风男 (Yasuo)', value: 157 }
        ]
      if (cmd === 'get_mayhem_data')
        return snapshot(args && 'force' in args && args.force ? '16.19' : '16.18')
      throw Error('Unexpected command ' + cmd)
    })
})
it('orders by Mayhem rank and supports names, titles and case-insensitive aliases', async () => {
  const w = mountPage()
  await flushPromises()
  expect(w.findAll('.hero-tile').map(x => x.attributes('data-id'))).toEqual(['157', '86'])
  for (const term of ['疾风', '亚索', '快乐风男', ' yAsUo ']) {
    await w.get('input').setValue(term)
    expect(w.findAll('.hero-tile')).toHaveLength(1)
    expect(w.get('.hero-tile').text()).toContain('亚索')
  }
  await w.get('input').setValue('无此英雄')
  expect(w.findAll('.hero-tile')).toHaveLength(0)
  await w.get('input').setValue('')
  expect(w.findAll('.hero-tile')).toHaveLength(2)
})
it('the refresh button requests a fresh snapshot and keeps the current filter', async () => {
  const w = mountPage()
  await flushPromises()
  await w.get('input').setValue('盖伦')
  await w.get('.refresh-board').trigger('click')
  await flushPromises()
  expect(w.text()).toContain('16.19')
  expect(w.findAll('.hero-tile')).toHaveLength(1)
  expect(w.get('.hero-tile').text()).toContain('盖伦')
})
it('does not clear cached results on a failed refresh and accepts a later retry', async () => {
  const w = mountPage()
  await flushPromises()
  vi.mocked(invoke).mockRejectedValueOnce(Error('offline'))
  await w.get('.refresh-board').trigger('click')
  await flushPromises()
  expect(w.findAll('.hero-tile')).toHaveLength(2)
  expect(w.text()).toContain('暂时无法')
  await w.get('.refresh-board').trigger('click')
  await flushPromises()
  expect(w.text()).toContain('16.19')
  expect(w.text()).not.toContain('暂时无法')
})
it('shows a retryable empty state until the existing background refresh succeeds', async () => {
  vi.mocked(invoke).mockRejectedValue(Error('offline'))
  const w = mountPage()
  await flushPromises()
  expect(w.find('.tier-group').exists()).toBe(false)
  expect(w.text()).toContain('数据未就绪')
  mayhemData.value = snapshot('16.20')
  await flushPromises()
  expect(w.text()).toContain('16.20')
  expect(w.findAll('.hero-tile')).toHaveLength(2)
})

it('renders per-champion top five augments and replaces them on background refresh', async () => {
  const withAugments = (name: string) => ({
    ...snapshot(),
    augments: [1, 2, 3, 4, 5, 6].map(n => ({
      id: n,
      name: name + n,
      desc: '',
      smallIcon: '',
      rarity: 4,
      tier: 1,
      champion_ids: [],
      champions: [{ id: 86, tier: n === 1 ? 0 : 2, performance: n, popular: 1 }]
    }))
  })
  mayhemData.value = withAugments('旧')
  const w = mountPage()
  await flushPromises()
  await w.get('.hero-tile[data-id="86"]').trigger('click')
  await flushPromises()
  expect(
    w
      .findAll('aside .augment-list img')
      .map(el => el.attributes('alt'))
      .slice(0, 5)
  ).toEqual(['旧1', '旧6', '旧5', '旧4', '旧3'])
  mayhemData.value = withAugments('新')
  await flushPromises()
  expect(w.text()).not.toContain('旧1')
  expect(w.text()).toContain('新1')
})
