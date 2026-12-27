import { expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import MayhemItemRecommendations from '../MayhemItemRecommendations.vue'
import { getMayhemItems, type MayhemItemBuild } from '@renderer/services/mayhemItems'
vi.mock('@renderer/services/mayhemItems', () => ({ getMayhemItems: vi.fn() }))
vi.mock('@renderer/services/mayhem', async () => ({ mayhemData: (await import('vue')).ref(null) }))
vi.mock('@renderer/services/http', () => ({ assetPrefix: '/asset' }))
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }))
const build = (id: number, winRate: number | null): MayhemItemBuild => ({
  championId: id,
  mode: 'aram-mayhem',
  region: 'global',
  patch: '16.20',
  fetchedAt: 0,
  stale: false,
  source: 'https://op.gg',
  groups: [
    {
      key: 'core',
      title: '核心装备',
      rows: [
        {
          items: [
            { id: 3085, name: '卢安娜的飓风' },
            { id: 3031, name: '无尽之刃' }
          ],
          play: 120,
          pickRate: 0.2,
          winRate: 0.99
        }
      ]
    },
    {
      key: 'items',
      title: '装备',
      rows: [{ items: [{ id: 3031, name: '无尽之刃' }], play: 120, pickRate: 0.2, winRate }]
    }
  ]
})
it('shows mode, patch, sample and real percentages; unknown stats do not become zero', async () => {
  vi.mocked(getMayhemItems)
    .mockResolvedValueOnce(build(222, 0.6012))
    .mockResolvedValueOnce(build(1, null))
  const wrapper = mount(MayhemItemRecommendations, { props: { championId: 222 } })
  await flushPromises()
  expect(wrapper.text()).toContain('装备推荐')
  expect(wrapper.text()).toContain('16.20')
  expect(wrapper.text()).toContain('60.12%')
  expect(wrapper.text()).toContain('120 场')
  expect(wrapper.findAll('.item-card')).toHaveLength(1)
  expect(wrapper.findAll('img').map(image => image.attributes('alt'))).toEqual(['无尽之刃'])
  expect(wrapper.text()).not.toContain('99.00%')
  expect(wrapper.text()).not.toContain('核心装备')
  expect(wrapper.text()).not.toContain('出门装')
  await wrapper.setProps({ championId: 1 })
  await flushPromises()
  expect(wrapper.find('.item-winrate').text()).toBe('暂无数据')
  wrapper.unmount()
})
it('does not display a late response for the previous champion', async () => {
  let finish!: (v: MayhemItemBuild) => void
  vi.mocked(getMayhemItems)
    .mockReturnValueOnce(
      new Promise(r => {
        finish = r
      })
    )
    .mockResolvedValueOnce(build(1, 0.45))
  const wrapper = mount(MayhemItemRecommendations, { props: { championId: 222 } })
  await wrapper.setProps({ championId: 1 })
  await flushPromises()
  finish(build(222, 0.99))
  await flushPromises()
  expect(wrapper.text()).toContain('45.00%')
  expect(wrapper.text()).not.toContain('99.00%')
  await wrapper.setProps({ championId: 0 })
  await flushPromises()
  expect(wrapper.text()).toContain('选定英雄')
  expect(wrapper.find('.item-card').exists()).toBe(false)
  wrapper.unmount()
})

it('flags stale equipment and allows retry without dropping the current hero', async () => {
  vi.mocked(getMayhemItems)
    .mockReset()
    .mockResolvedValueOnce({ ...build(910, 0.45), stale: true })
    .mockResolvedValueOnce({ ...build(910, 0.51), patch: '16.24' })
  const wrapper = mount(MayhemItemRecommendations, { props: { championId: 910, detailed: true } })
  await flushPromises()
  expect(wrapper.text()).toContain('过期缓存')
  await wrapper.get('.retry-items').trigger('click')
  await flushPromises()
  expect(getMayhemItems).toHaveBeenLastCalledWith(910, true)
  expect(wrapper.text()).toContain('51.00%')
  expect(wrapper.text()).toContain('16.24')
  expect(wrapper.text()).not.toContain('过期缓存')
  wrapper.unmount()
})
