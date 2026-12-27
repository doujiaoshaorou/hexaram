import { expect, it, vi } from 'vitest'
import { useLeagueLauncher } from './useLeagueLauncher'
import { launchLeagueByIpc } from '@renderer/services/ipc'
vi.mock('@renderer/services/ipc', () => ({ launchLeagueByIpc: vi.fn() }))
it('shares launch state across routes, prevents duplicate starts and permits retry', async () => {
  vi.useFakeTimers()
  const first = useLeagueLauncher(),
    second = useLeagueLauncher()
  vi.mocked(launchLeagueByIpc)
    .mockResolvedValueOnce(undefined as never)
    .mockRejectedValueOnce('启动失败')
  await first.launchLeague()
  expect(second.launching.value).toBe(true)
  await second.launchLeague()
  expect(launchLeagueByIpc).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(30000)
  await second.launchLeague()
  expect(first.launchError.value).toBe('启动失败')
  first.connected()
  expect(second.launchError.value).toBeNull()
  vi.useRealTimers()
})
