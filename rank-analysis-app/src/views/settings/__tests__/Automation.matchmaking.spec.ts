import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import naive from 'naive-ui'
import Automation from '../Automation.vue'

const h = vi.hoisted(() => ({
  read: vi.fn(),
  save: vi.fn(),
  success: vi.fn(),
  error: vi.fn()
}))
vi.mock('@renderer/services/ipc', () => ({
  getConfigByIpc: h.read,
  putConfigByIpc: h.save
}))
vi.mock('naive-ui', async importOriginal => ({
  ...(await importOriginal<typeof import('naive-ui')>()),
  useMessage: () => h
}))
vi.mock('@renderer/components/gaming/HexChampionPool.vue', () => ({
  default: { template: '<div />' }
}))

const mountPage = () => mount(Automation, { global: { plugins: [naive] } })
let page: ReturnType<typeof mountPage>
beforeEach(() => {
  vi.resetAllMocks()
  h.read.mockImplementation(async key => key === 'settings.auto.acceptMatchSwitch')
  h.save.mockResolvedValue(undefined)
})
afterEach(() => page?.unmount())

describe('匹配设置', () => {
  it('回显两个独立的已保存状态，不写回默认值', async () => {
    page = mountPage()
    await flushPromises()
    expect(page.findAll('[role=switch]').map(x => x.attributes('aria-checked'))).toEqual([
      'true',
      'false'
    ])
    expect(h.save).not.toHaveBeenCalled()
  })
  it.each([
    [0, 'settings.auto.acceptMatchSwitch', false],
    [1, 'settings.auto.startMatchSwitch', true]
  ] as const)('只更新所点击的开关 %i', async (index, key, next) => {
    page = mountPage()
    await flushPromises()
    const toggle = page.findAll('[role=switch]')[index]
    await toggle.trigger('click')
    await flushPromises()
    expect(h.save).toHaveBeenCalledTimes(1)
    expect(h.save).toHaveBeenCalledWith(key, next)
    expect(toggle.attributes('aria-checked')).toBe(String(next))
  })
  it('配置未加载完不能切换，避免读请求覆盖刚写的值', async () => {
    let finish!: (value: boolean) => void
    h.read.mockReturnValueOnce(
      new Promise(resolve => {
        finish = resolve
      })
    )
    page = mountPage()
    const accept = page.findAll('[role=switch]')[0]
    await accept.trigger('click')
    expect(h.save).not.toHaveBeenCalled()
    finish(true)
    await flushPromises()
    expect(accept.attributes('aria-checked')).toBe('true')
  })
  it('读取失败时给出重试入口，不用默认值覆盖配置', async () => {
    h.read.mockRejectedValueOnce(Error('offline'))
    page = mountPage()
    await flushPromises()
    expect(page.text()).toContain('重试')
    await page.get('button').trigger('click')
    await flushPromises()
    expect(page.findAll('[role=switch]')[0].attributes('aria-checked')).toBe('true')
    expect(h.save).not.toHaveBeenCalled()
  })
  it('保存失败后保持原值，允许再次尝试', async () => {
    h.save.mockRejectedValueOnce(Error('disk full'))
    page = mountPage()
    await flushPromises()
    const start = page.findAll('[role=switch]')[1]
    await start.trigger('click')
    await flushPromises()
    expect(start.attributes('aria-checked')).toBe('false')
    expect(h.error).toHaveBeenCalledTimes(1)
    await start.trigger('click')
    await flushPromises()
    expect(start.attributes('aria-checked')).toBe('true')
  })
  it('保存中不重复写入，同一时刻仍可区分两个开关', async () => {
    let finish!: () => void
    h.save.mockReturnValueOnce(
      new Promise<void>(resolve => {
        finish = resolve
      })
    )
    page = mountPage()
    await flushPromises()
    const start = page.findAll('[role=switch]')[1]
    await start.trigger('click')
    await start.trigger('click')
    expect(h.save).toHaveBeenCalledTimes(1)
    finish()
    await flushPromises()
    expect(start.attributes('aria-checked')).toBe('true')
  })
})
