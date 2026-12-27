import { it, expect, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import MayhemRecommendations from '../MayhemRecommendations.vue'
import { invoke } from '@tauri-apps/api/core'
import { mayhemData } from '@renderer/services/mayhem'
import type { Details } from '@renderer/services/mayhemStats'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@renderer/services/http', () => ({ assetPrefix: '/asset' }))
vi.mock('@renderer/services/ipc', () => ({ getAssetDetailsByIpc: async () => [] }))
const page = (championId: number, provider: Details['provider']): Details => ({
  mode: 'aram-mayhem',
  provider,
  championId,
  patch: '16.24',
  fetchedAt: Date.now() / 1000,
  source: 'test',
  stale: false,
  rows:
    provider === 'opgg'
      ? [
          {
            id: 100,
            tier: 0,
            name: championId === 526 ? '上个英雄的强化' : '当前英雄的强化',
            rarity: 4,
            desc: '测试描述'
          },
          { id: 1374, tier: 5, popular: 0, performance: 0 }
        ]
      : [{ id: 100, winRate: championId === 526 ? 0.66 : 0.51, games: 200 }]
})
it('ignores previous requests across champion changes and leaves out empty unrated placeholders', async () => {
  mayhemData.value = {
    champions: [
      { id: 526, champion_id: 526, key: 'rell', name: '芮尔', tier: 2, rank: 26 },
      { id: 910, champion_id: 910, key: 'hwei', name: '彗', tier: 2, rank: 27 }
    ],
    patch: '16.24',
    source: 'test',
    stale: false,
    augments: [],
    fetchedAt: Date.now() / 1000
  }
  const delayed: (() => void)[] = []
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    if (cmd !== 'get_mayhem_augments') throw Error(cmd)
    const { championId, provider } = args as { championId: number; provider: Details['provider'] }
    if (championId === 526) await new Promise<void>(resolve => delayed.push(resolve))
    return page(championId, provider)
  })
  const wrapper = mount(MayhemRecommendations, { props: { championId: 526, detailed: true } })
  await flushPromises()
  expect(delayed).toHaveLength(2)
  await wrapper.setProps({ championId: 910 })
  await flushPromises()
  for (const f of delayed) f()
  await flushPromises()
  expect(wrapper.text()).toContain('当前英雄的强化')
  expect(wrapper.text()).toContain('51.0%')
  expect(wrapper.text()).not.toContain('上个英雄的强化')
  expect(wrapper.text()).not.toContain('66.0%')
  expect(wrapper.text()).not.toContain('#1374')
  expect(wrapper.findAll('article')).toHaveLength(1)
  wrapper.unmount()
})
