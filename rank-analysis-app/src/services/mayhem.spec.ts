import { afterEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { getMayhem, mayhemData, startMayhemRefresh } from './mayhem'
import { ensureOpggData, listChampionMetas, getOpggStatus } from './opgg'
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
afterEach(() => {
  vi.useRealTimers()
  mayhemData.value = null
  vi.clearAllMocks()
})
it('treats rejected Mayhem requests as optional data rather than unhandled rejections', async () => {
  vi.mocked(invoke).mockRejectedValue(new Error('offline'))
  expect(await ensureOpggData('mayhem')).toBeNull()
  expect(await listChampionMetas('mayhem')).toEqual([])
  expect(await getOpggStatus('mayhem')).toBeNull()
})
it('warms the shared recommendations at startup and retries after a network failure', async () => {
  vi.useFakeTimers()
  vi.mocked(invoke)
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ champions: [], augments: [], fetchedAt: Date.now() / 1000, stale: false })
  const stop = startMayhemRefresh()
  await vi.advanceTimersByTimeAsync(0)
  expect(mayhemData.value).toBeNull()
  await vi.advanceTimersByTimeAsync(60000)
  expect(mayhemData.value).not.toBeNull()
  await getMayhem()
  expect(invoke).toHaveBeenCalledTimes(2)
  stop()
  await vi.advanceTimersByTimeAsync(7200000)
  expect(invoke).toHaveBeenCalledTimes(2)
})
