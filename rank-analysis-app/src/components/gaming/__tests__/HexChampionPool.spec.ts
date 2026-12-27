import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { ref } from 'vue'
import { publicRates } from '@renderer/services/mayhemStats'
import { mayhemData } from '@renderer/services/mayhem'
import HexChampionPool from '../HexChampionPool.vue'
const mock = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: mock.invoke }))
vi.mock('@renderer/services/http', () => ({ assetPrefix: 'asset://test' }))
vi.mock('@renderer/services/ai/champion-names', () => ({
  championOptions: ref({}),
  loadChampionNames: async () => {},
  getChampionName: (id: number) => 'Hero' + id
}))
vi.mock('@renderer/services/hexaram', () => ({
  personal: ref({ games: [] }),
  hexModes: [],
  selectHexGames: () => [],
  championStats: () => [
    { id: 222, games: 18, wins: 12, losses: 6, winRate: 2 / 3, kda: 3 },
    { id: 145, games: 28, wins: 9, losses: 19, winRate: 9 / 28, kda: 3 },
    { id: 19, games: 2, wins: 2, losses: 0, winRate: 1, kda: 4 },
    { id: 999, games: 100, wins: 99, losses: 1, winRate: 0.99, kda: 9 }
  ]
}))
const options = {
  global: {
    stubs: {
      NCard: { template: '<div><slot name="header-extra"/><slot/></div>' },
      NSelect: true,
      MayhemChampionDrawer: {
        props: ['championId'],
        template: '<div class="test-drawer">{{championId}}</div>'
      }
    }
  }
}
let wrapper: ReturnType<typeof mount> | undefined
beforeEach(() => {
  vi.useFakeTimers()
  publicRates.value = null
  mayhemData.value = null
  mock.invoke
    .mockReset()
    .mockResolvedValue({
      phase: 'ChampSelect',
      queue: 2400,
      current: 222,
      bench: [19, 145],
      allies: [86]
    })
})
afterEach(() => {
  wrapper?.unmount()
  vi.useRealTimers()
})
describe('Mayhem bench recommendations', () => {
  it('restricts recommendations to current and bench heroes, not a high-win unavailable hero', async () => {
    wrapper = mount(HexChampionPool, options)
    await flushPromises()
    expect(wrapper.findAll('.pool-available span')).toHaveLength(3)
    expect(wrapper.find('.pool-groups').text()).not.toContain('Hero999')
    expect(wrapper.find('.pool-groups').text()).not.toContain('Hero86')
    expect(wrapper.text()).toContain('需要对方同意交换')
    expect(wrapper.findAll('section')[1].text()).not.toContain('Hero19')
    expect(wrapper.findAll('section')[2].text()).toContain('Hero145')
  })
  it('removes stale bench heroes on the next refresh', async () => {
    wrapper = mount(HexChampionPool, options)
    await flushPromises()
    mock.invoke.mockResolvedValue({
      phase: 'ChampSelect',
      queue: 2400,
      current: 222,
      bench: [19],
      allies: []
    })
    await vi.advanceTimersByTimeAsync(5000)
    await flushPromises()
    expect(wrapper.find('.pool-groups').text()).not.toContain('Hero145')
    expect(wrapper.findAll('.pool-available span')).toHaveLength(2)
  })
  it('does not label historical recommendations as an available bench after leaving champ select', async () => {
    wrapper = mount(HexChampionPool, options)
    await flushPromises()
    mock.invoke.mockResolvedValue({
      phase: 'InProgress',
      queue: 2400,
      current: 0,
      bench: [],
      allies: []
    })
    await vi.advanceTimersByTimeAsync(5000)
    await flushPromises()
    expect(wrapper.find('.pool-available').exists()).toBe(false)
    expect(wrapper.text()).toContain('现在展示所选模式个人历史')
  })

  it('shows ranked picks from the live pool, explains both rates and ignores an occupied ally', async () => {
    vi.setSystemTime(Date.now() + 120000)
    mock.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_hex_champion_pool')
        return {
          phase: 'ChampSelect',
          queue: 2400,
          current: 222,
          bench: [19, 145, 86, 19, 0],
          allies: [86]
        }
      if (cmd === 'get_mayhem_data')
        return {
          champions: [
            { champion_id: 222, key: 'jinx', rank: 18, tier: 1 },
            { champion_id: 145, key: 'kaisa', rank: 24, tier: 2 },
            { champion_id: 19, key: 'warwick', rank: 101, tier: 3 }
          ],
          augments: [],
          patch: '16.24',
          fetchedAt: Date.now() / 1000
        }
      if (cmd === 'get_mayhem_rates')
        return {
          championId: 0,
          provider: 'luandou',
          mode: 'aram-mayhem',
          rows: [
            {
              id: 222,
              key: 'jinx',
              name: '暴走萝莉',
              title: '金克丝',
              rank: 2,
              tier: 'S',
              games: 15000,
              winRate: 0.55
            }
          ],
          patch: '16.24',
          fetchedAt: Date.now() / 1000
        }
      return []
    })
    wrapper = mount(HexChampionPool, options)
    await flushPromises()
    const picks = wrapper.findAll('.pick-card')
    expect(picks.map(p => p.attributes('data-id'))).toEqual(['222', '19', '145'])
    expect(picks[0].text()).toContain('66.7%')
    expect(picks[0].text()).toContain('55.0%')
    expect(picks[0].text()).toContain('T1')
    expect(picks[1].text()).toContain('低样本')
    expect(picks[1].text()).toContain('共享池')
    await picks[0].trigger('click')
    expect(wrapper.get('.test-drawer').text()).toContain('222')
    mock.invoke.mockResolvedValue({
      phase: 'EndOfGame',
      queue: 2400,
      current: 222,
      bench: [19, 145],
      allies: [86]
    })
    await vi.advanceTimersByTimeAsync(5000)
    await flushPromises()
    expect(wrapper.find('.pick-card').exists()).toBe(false)
    expect(wrapper.find('.test-drawer').exists()).toBe(false)
  })
  it('does not recommend a previous pool after a failed client read', async () => {
    wrapper = mount(HexChampionPool, options)
    await flushPromises()
    expect(wrapper.find('.pick-card').exists()).toBe(true)
    mock.invoke.mockRejectedValue(Error('client gone'))
    await vi.advanceTimersByTimeAsync(5000)
    await flushPromises()
    expect(wrapper.find('.pick-card').exists()).toBe(false)
    expect(wrapper.find('.pool-available').exists()).toBe(false)
  })
})
