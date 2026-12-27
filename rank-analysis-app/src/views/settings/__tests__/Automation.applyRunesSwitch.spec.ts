// 海克斯选人推荐为只读操作，即使升级前保留了符文配置也不能自动开启它。
import { afterEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import naive from 'naive-ui'
import { invoke } from '@tauri-apps/api/core'
import { getConfigByIpc, putConfigByIpc } from '@renderer/services/ipc'
import Automation from '../Automation.vue'
vi.mock('@renderer/services/ipc', () => ({
  getConfigByIpc: vi.fn(async (key: string) => key === 'settings.auto.applyRunesSwitch'),
  putConfigByIpc: vi.fn()
}))
vi.mock('@renderer/services/http', () => ({ assetPrefix: '' }))
vi.mock('naive-ui', async original => ({
  ...(await original<typeof import('naive-ui')>()),
  useMessage: () => ({ success: vi.fn(), error: vi.fn() })
}))
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string) =>
    cmd === 'get_champion_options'
      ? []
      : { phase: 'Lobby', queue: 0, current: 0, bench: [], allies: [] }
  )
}))
enableAutoUnmount(afterEach)
afterEach(() => {
  vi.clearAllMocks()
})

it('does not read a legacy rune automation flag into either matchmaking switch', async () => {
  const page = mount(Automation, { global: { plugins: [naive] } })
  await flushPromises()
  expect(
    vi
      .mocked(getConfigByIpc)
      .mock.calls.map(([key]) => key)
      .sort()
  ).toEqual(['settings.auto.acceptMatchSwitch', 'settings.auto.startMatchSwitch'])
  expect(page.findAll('[role=switch]').map(x => x.attributes('aria-checked'))).toEqual([
    'false',
    'false'
  ])
  expect(page.text()).not.toContain('自动应用符文')
  expect(page.text()).toContain('推荐英雄')
  expect(putConfigByIpc).not.toHaveBeenCalled()
})

it('keeps the recommendations read-only when enabling a matchmaking option', async () => {
  const page = mount(Automation, { global: { plugins: [naive] } })
  await flushPromises()
  await page.get('[role=switch]').trigger('click')
  await flushPromises()
  expect(putConfigByIpc).toHaveBeenCalledTimes(1)
  expect(putConfigByIpc).toHaveBeenCalledWith('settings.auto.acceptMatchSwitch', true)
  expect(vi.mocked(invoke).mock.calls.map(([cmd]) => cmd)).toContain('get_hex_champion_pool')
  expect(
    vi
      .mocked(invoke)
      .mock.calls.map(([cmd]) => cmd)
      .some(cmd => /rune|swap|pick_champion/.test(cmd))
  ).toBe(false)
})
