import { ref } from 'vue'
import { launchLeagueByIpc } from '@renderer/services/ipc'

// Shared by the connection page and sidebar, including while changing routes.
const launching = ref(false)
const launchError = ref<string | null>(null)
let resetTimer: ReturnType<typeof setTimeout> | undefined

export function useLeagueLauncher() {
  async function launchLeague() {
    if (launching.value) return
    launching.value = true
    launchError.value = null
    try {
      await launchLeagueByIpc()
      resetTimer = setTimeout(() => {
        launching.value = false
      }, 30000)
    } catch (error) {
      launchError.value = typeof error === 'string' ? error : '启动失败，请重试或手动打开游戏'
      launching.value = false
    }
  }
  function connected() {
    clearTimeout(resetTimer)
    launching.value = false
    launchError.value = null
  }
  return { launching, launchError, launchLeague, connected }
}
