import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { ref } from 'vue'
import naive from 'naive-ui'
import { usePersonalHistory } from '@renderer/services/hexaram'
import PersonalTotals from '../PersonalTotals.vue'

vi.mock('@renderer/services/hexaram', async importOriginal => ({
  ...(await importOriginal<typeof import('@renderer/services/hexaram')>()),
  usePersonalHistory: vi.fn()
}))

enableAutoUnmount(afterEach)
const canSync = ref(true)
const checkedAt = ref<number | null>(null)
const warning = ref('')
const data = ref({
  games: [],
  sync: { at: 1700000000, coverage: 'available-window', warning: '' },
  recovery: { added: 0, recoveredTotal: 6, retryCount: 0, failures: 4 }
})
const mountTotals = () =>
  mount(PersonalTotals, {
    global: { plugins: [naive], stubs: { ClientTotals: true, HistoryAudit: true, WyRating: true } }
  })
beforeEach(() => {
  checkedAt.value = null
  canSync.value = true
  data.value.sync.warning = ''
  data.value.recovery.retryCount = 0
  vi.mocked(usePersonalHistory).mockReturnValue({
    personal: data,
    canSync,
    lastCheckedAt: checkedAt,
    syncError: warning,
    sync: vi.fn(),
    recover: vi.fn(),
    syncing: ref(false),
    recovering: ref(false),
    recoveryProgress: ref(null)
  } as unknown as ReturnType<typeof usePersonalHistory>)
})
it('keeps archive totals visible offline and disables both client actions', () => {
  canSync.value = false
  const w = mountTotals()
  expect(w.text()).toContain('离线')
  expect(w.text()).toContain('已补录 6 场')
  expect(w.findAll('button')).toHaveLength(2)
  for (const b of w.findAll('button')) expect(b.attributes('disabled')).toBeDefined()
})
it('distinguishes the last check from the saved snapshot and hides obsolete failures', () => {
  checkedAt.value = Date.now()
  const w = mountTotals()
  expect(w.text()).toContain('最近检查')
  expect(w.text()).not.toContain('读取失败')
  expect(w.text()).not.toContain('待重试')
})
it('shows pending log lookups separately from server failures', () => {
  data.value.recovery.retryCount = 3
  data.value.sync.warning = '服务暂不可用'
  const w = mountTotals()
  expect(w.text()).toContain('3 条日志待重试')
  expect(w.text()).toContain('服务暂不可用')
  expect(w.text()).not.toContain('最近检查')
})
