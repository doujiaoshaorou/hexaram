// “推荐英雄” uses a Mayhem queue selector. Ranked-tier persistence is
// covered on Gaming, where that selector is still part of the interface.
import { afterEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import naive, { NSelect } from 'naive-ui'
import { invoke } from '@tauri-apps/api/core'
import { putConfigByIpc } from '@renderer/services/ipc'
import Automation from '../Automation.vue'

vi.mock('@renderer/services/ipc', () => ({ getConfigByIpc: vi.fn(), putConfigByIpc: vi.fn() }))
vi.mock('@renderer/services/http', () => ({ assetPrefix: '' }))
vi.mock('naive-ui', async original => ({
  ...(await original<typeof import('naive-ui')>()),
  useMessage: () => ({ success: vi.fn(), error: vi.fn() })
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
enableAutoUnmount(afterEach)
afterEach(() => {
  vi.clearAllMocks()
})

it('selects a Mayhem queue locally without changing global ranked tier or fetching ranked data', async () => {
  vi.mocked(invoke).mockImplementation(async cmd =>
    cmd === 'get_champion_options'
      ? []
      : { phase: 'Lobby', queue: 0, current: 0, bench: [], allies: [] }
  )
  const page = mount(Automation, { global: { plugins: [naive] } })
  await flushPromises()
  const queues = page
    .findAllComponents(NSelect)
    .find(s => s.props('options')?.some(o => o.value === 2410))!
  expect(queues.props('value')).toBe(2400)
  expect(queues.props('options')?.map(o => o.value)).toEqual([2400, 2410, 2450, 0])
  queues.vm.$emit('update:value', 2410)
  await flushPromises()
  expect(queues.props('value')).toBe(2410)
  expect(putConfigByIpc).not.toHaveBeenCalled()
  expect(vi.mocked(invoke).mock.calls.map(([cmd]) => cmd)).not.toContain('update_opgg_data')
})
