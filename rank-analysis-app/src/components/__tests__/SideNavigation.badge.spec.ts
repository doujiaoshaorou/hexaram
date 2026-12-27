/**
 * SideNavigation「设置」导航项 · 云端配置待裁决角标回归测试
 *
 * 背景：云端配置拉取裁决弹窗（CloudConfigPullDialog）不再自动弹出，改成被动
 * 角标引导——待裁决时左侧导航「设置」项挂一枚绿色呼吸角标，裁决完（
 * pendingCloudConfig 归 null）立即消失。角标本体（颜色/呼吸动效）在
 * global.css 的 .pending-badge-dot，本文件只验证显隐逻辑接线正确。
 *
 * @module components/SideNavigation
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import type { Ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import naive from 'naive-ui'

const h = vi.hoisted(() => ({
  phase: null as unknown as Ref<string | null>,
  summoner: null as unknown as Ref<Record<string, unknown> | null>
}))
vi.mock('@renderer/composables/useGameState', async () => {
  const { ref } = await import('vue')
  h.summoner = ref(null)
  const currentPhase = (h.phase = ref<string | null>(null))
  return { useGameState: () => ({ summoner: h.summoner, currentPhase }) }
})

vi.mock('@renderer/services/ipc', () => ({
  getConfigByIpc: vi.fn(),
  putConfigByIpc: vi.fn(() => Promise.resolve()),
  launchLeagueByIpc: vi.fn(() => Promise.resolve())
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(() => Promise.resolve(() => {}))
}))
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: vi.fn(() => ({ label: 'main' }))
}))

import { useCloudSyncStore } from '@renderer/pinia/cloudSync'
import SideNavigation from '../SideNavigation.vue'
import router from '../../router'
import { launchLeagueByIpc } from '@renderer/services/ipc'

describe('SideNavigation 设置导航项的待裁决角标', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    h.summoner.value = null
    h.phase.value = null
  })
  it('turns off the blue in-game indicator on the scoreboard while staying connected', async () => {
    h.summoner.value = { puuid: 'test', gameName: '测试', tagLine: 'QA' }
    const wrapper = mount(SideNavigation, { global: { plugins: [naive] } })
    for (const phase of [
      'ChampSelect',
      'GameStart',
      'InProgress',
      'Reconnect',
      'WaitingForStats',
      'PreEndOfGame',
      'EndOfGame',
      'Lobby'
    ]) {
      h.phase.value = phase
      await wrapper.vm.$nextTick()
      expect(wrapper.find('.status-dot--blue').exists()).toBe(
        ['ChampSelect', 'GameStart', 'InProgress', 'Reconnect'].includes(phase)
      )
    }
    wrapper.unmount()
  })

  it('keeps the client launcher visible on each offline menu page', async () => {
    const wrapper = mount(SideNavigation, { global: { plugins: [naive] } })
    const previous = router.currentRoute.value
    for (const path of ['/MyRecords', '/Performance', '/Champions', '/Settings/General']) {
      router.currentRoute.value = { ...previous, path }
      await wrapper.vm.$nextTick()
      expect(wrapper.find('.status-icons [aria-label="启动客户端"]').exists()).toBe(true)
      expect(wrapper.find('.nav-items').text()).not.toContain('启动客户端')
    }
    router.currentRoute.value = previous
    const button = wrapper.find('.status-icons [aria-label="启动客户端"]')
    expect(button.attributes('disabled')).toBeUndefined()
    await button.trigger('click')
    await flushPromises()
    expect(launchLeagueByIpc).toHaveBeenCalledTimes(1)
    expect(button.attributes('disabled')).toBeDefined()
    expect(button.attributes('aria-label')).toBe('正在启动客户端…')
    h.summoner.value = { gameName: '玩家', tagLine: '123', puuid: 'me' }
    await flushPromises()
    expect(button.classes()).toContain('status-icon-btn--on')
    expect(button.attributes('disabled')).toBeUndefined()
    const push = vi.spyOn(router, 'push').mockResolvedValue(undefined)
    await button.trigger('click')
    expect(push).toHaveBeenCalledWith({ path: '/MyRecords' })
    expect(launchLeagueByIpc).toHaveBeenCalledTimes(1)
    push.mockRestore()
    wrapper.unmount()
  })

  it('pendingCloudConfig 有值时展示角标', async () => {
    const store = useCloudSyncStore()
    store.pendingCloudConfig = { updatedAt: 1, config: {} }
    const w = mount(SideNavigation, { global: { plugins: [naive] } })
    await w.vm.$nextTick()
    expect(w.find('.pending-badge-dot').exists()).toBe(true)
    w.unmount()
  })

  it('无待裁决配置时不展示角标', async () => {
    const w = mount(SideNavigation, { global: { plugins: [naive] } })
    await w.vm.$nextTick()
    expect(w.find('.pending-badge-dot').exists()).toBe(false)
    w.unmount()
  })

  it('裁决后（pendingCloudConfig 归 null）角标立即消失', async () => {
    const store = useCloudSyncStore()
    store.pendingCloudConfig = { updatedAt: 1, config: {} }
    const w = mount(SideNavigation, { global: { plugins: [naive] } })
    await w.vm.$nextTick()
    expect(w.find('.pending-badge-dot').exists()).toBe(true)

    store.pendingCloudConfig = null
    await w.vm.$nextTick()
    expect(w.find('.pending-badge-dot').exists()).toBe(false)
    w.unmount()
  })
})
