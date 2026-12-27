/** 选人期和对局中保留本局的 BP 信息。结算时清空，下一局不复用。 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import naive from 'naive-ui'
import { createRouter, createMemoryHistory } from 'vue-router'

vi.mock('@renderer/services/ipc', () => ({
  getConfigByIpc: vi.fn(),
  putConfigByIpc: vi.fn()
}))

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  Channel: class {}
}))

const eventListeners: Record<string, Array<(event: { payload: unknown }) => void>> = {}
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (name: string, cb: (event: { payload: unknown }) => void) => {
    ;(eventListeners[name] ??= []).push(cb)
    return () => {
      eventListeners[name] = (eventListeners[name] ?? []).filter(f => f !== cb)
    }
  })
}))

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ label: 'main' })
}))

vi.mock('@renderer/services/ai', () => ({
  analyzeChampSelectWithAIStream: vi.fn(),
  analyzeGameWithAIStream: vi.fn()
}))

const messageMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn()
}))
vi.mock('naive-ui', async importOriginal => {
  const actual = await importOriginal<typeof import('naive-ui')>()
  return { ...actual, useMessage: () => messageMock }
})

import { getConfigByIpc, putConfigByIpc } from '@renderer/services/ipc'
import { invoke } from '@tauri-apps/api/core'
import Gaming from '../Gaming.vue'
import type { SessionData } from '@renderer/types/domain/gaming'

const mockGetConfig = vi.mocked(getConfigByIpc)
const mockPut = vi.mocked(putConfigByIpc)
const mockInvoke = vi.mocked(invoke)

function opggStatus(mode: string, tier: string) {
  return { mode, patch: '16.12', fetchedAt: Date.now(), stale: false, championCount: 10, tier }
}

const stubs = {
  Select: {
    props: ['value', 'options'],
    emits: ['update:value'],
    template:
      '<select :value="value" @change="$emit(\'update:value\', $event.target.value)">' +
      '<option v-for="o in options" :key="o.value" :value="o.value">{{ o.label }}</option>' +
      '</select>'
  }
}

/**
 * 派发一次 session-basic-info。champSelect 缺省不传（模拟非选人期后端不下发该字段），
 * 传入时会带上结构化选人视图（stage + 双方 ban 列表）。
 */
function emitPhase(
  phase: SessionData['phase'],
  champSelect?: { stage: string; myBans: number[]; theirBans: number[] }
) {
  const payload: SessionData = {
    phase,
    type: 'RANKED_SOLO_5x5',
    typeCn: '排位赛',
    queueId: 420,
    gameMode: 'CLASSIC',
    isMultiTeam: false,
    mySubteamId: 100,
    subteams: [],
    champSelect
  }
  for (const cb of eventListeners['session-basic-info'] ?? []) cb({ payload })
}

async function flush(w: { vm: { $nextTick: () => Promise<void> } }) {
  await new Promise(r => setTimeout(r, 0))
  await w.vm.$nextTick()
}

beforeEach(() => {
  vi.clearAllMocks()
  for (const key of Object.keys(eventListeners)) delete eventListeners[key]

  mockGetConfig.mockImplementation(async (key: string) => {
    if (key === 'settings.opgg.tier') return 'emerald_plus'
    if (key === 'matchHistoryCount') return 4
    return undefined
  })
  mockPut.mockImplementation(async () => undefined)
  mockInvoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'get_mayhem_data')
      return { champions: [], augments: [], patch: '16.24', fetchedAt: Date.now() / 1000 }
    if (cmd === 'get_opgg_status') return opggStatus('ranked', 'emerald_plus')
    if (cmd === 'update_opgg_data') return opggStatus('ranked', 'emerald_plus')
    if (cmd === 'get_bp_decision') return null
    if (cmd === 'get_champion_options') return []
    return undefined
  })
})

const testRouter = createRouter({
  history: createMemoryHistory(),
  routes: [{ path: '/', component: { template: '<div />' } }]
})

describe('Gaming.vue ban 条 / 阶段 stepper 常驻（挂载真实组件）', () => {
  it('选人期有 ban 数据 → ban 条渲染', async () => {
    const w = mount(Gaming, {
      global: { plugins: [naive, testRouter], stubs }
    })

    await flush(w)
    emitPhase('ChampSelect', { stage: 'banning', myBans: [1, 2], theirBans: [3] })
    await flush(w)

    expect(w.find('.ban-bar').exists()).toBe(true)
    expect(w.findAll('.ban-icon')).toHaveLength(3)

    w.unmount()
  })

  /**
   * 核心回归点：离开选人期后端不再下发 champSelect（payload 里该字段整体缺席），
   * 但 ban 条应继续展示「最后一次选人期快照」，内容与选人期结束时一致——
   * 不是清空、也不是显示别的数据。
   */
  it('对局中保留 ban 条，结算时清空对局并展示战绩入口', async () => {
    const w = mount(Gaming, {
      global: { plugins: [naive, testRouter], stubs }
    })

    await flush(w)
    emitPhase('ChampSelect', { stage: 'finalization', myBans: [10, 11], theirBans: [20] })
    await flush(w)
    expect(w.find('.ban-bar').exists()).toBe(true)

    emitPhase('InProgress')
    await flush(w)

    expect(w.find('.ban-bar').exists()).toBe(true)
    const bans = w.findAll('.ban-icon').map(el => el.attributes('alt'))
    expect(bans).toEqual(['ban-10', 'ban-11', 'ban-20'])
    emitPhase('EndOfGame')
    await flush(w)
    expect(w.find('.gaming-page').exists()).toBe(false)
    expect(w.find('.ban-bar').exists()).toBe(false)
    expect(w.get('.game-finished').text()).toContain('查看我的战绩')

    w.unmount()
  })

  /**
   * 防脏数据核心断言：新一局进入 ChampSelect、champSelect 数据尚未到达（payload 里
   * 该字段仍缺席，只有 phase 先行更新），此时不应继续显示上一局遗留的快照 ban。
   */
  it('新一局进入 ChampSelect、champSelect 数据尚未到达 → 不再显示上一局的 ban', async () => {
    const w = mount(Gaming, {
      global: { plugins: [naive, testRouter], stubs }
    })

    await flush(w)
    emitPhase('ChampSelect', { stage: 'finalization', myBans: [10, 11], theirBans: [20] })
    await flush(w)
    emitPhase('EndOfGame')
    await flush(w)
    expect(w.find('.ban-bar').exists()).toBe(false)
    expect(w.text()).toContain('本局已结束')

    // 新一局：phase 先行推进到 ChampSelect，champSelect 字段尚未到达（缺席）。
    emitPhase('ChampSelect')
    await flush(w)

    expect(w.find('.ban-bar').exists()).toBe(false)

    w.unmount()
  })
})

it('海克斯结算保留两队十个席位时清空对局，忽略迟到的整队更新', async () => {
  const w = mount(Gaming, {
    global: {
      plugins: [naive, testRouter],
      stubs: {
        ...stubs,
        SubteamCard: {
          props: ['subteam'],
          template:
            '<section><span class="fixture-player" v-for="p in subteam.players" :key="p.championId">{{ p.summoner.gameName }}</span></section>'
        },
        MayhemRecommendations: true,
        MayhemItemRecommendations: true,
        HexChampionPool: true
      }
    }
  })
  try {
    await flush(w)
    const teams = [100, 200].map(subteamId => ({
      subteamId,
      players: Array.from({ length: 5 }, (_, i) => ({
        championId: subteamId + i,
        summoner: {
          puuid: 'fake-' + subteamId + '-' + i,
          gameName: '模拟玩家' + subteamId + '-' + i
        },
        rank: { queueMap: { RANKED_SOLO_5x5: { tier: '' }, RANKED_FLEX_SR: { tier: '' } } }
      }))
    }))
    const live = {
      sequence: 100,
      phase: 'InProgress',
      type: 'ARAM',
      typeCn: '海克斯大乱斗',
      queueId: 2400,
      gameMode: 'ARAM',
      isMultiTeam: false,
      mySubteamId: 100,
      subteams: teams
    }
    const emit = (name: string, payload: unknown) => {
      for (const cb of eventListeners[name] ?? []) cb({ payload })
    }
    emit('session-basic-info', live)
    await flush(w)
    expect(w.findAll('.fixture-player')).toHaveLength(10)
    emit('session-complete', { ...live, sequence: 101, phase: 'EndOfGame' })
    await flush(w)
    expect(w.get('.game-finished').text()).toContain('本局已结束')
    expect(w.findAll('.fixture-player')).toHaveLength(0)
    emit('session-complete', live)
    await flush(w)
    expect(w.text()).not.toContain('模拟玩家')
    expect(w.find('.gaming-grid').exists()).toBe(false)
    emit('session-basic-info', { ...live, phase: 'ChampSelect', sequence: 102, subteams: [] })
    await flush(w)
    expect(w.find('.game-finished').exists()).toBe(false)
    expect(w.find('.gaming-grid').exists()).toBe(true)
    expect(w.text()).not.toContain('模拟玩家')
  } finally {
    w.unmount()
  }
})
