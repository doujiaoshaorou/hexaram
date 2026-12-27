<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import router from '../router'
import LoadingComponent from '../components/LoadingComponent.vue'
import { useGameState } from '../composables/useGameState'
import { useLeagueLauncher } from '../composables/useLeagueLauncher'
import { isWindows } from '../services/platform'
import { isLivePhase } from '../services/gamePhase'

const { reasonCode, reasonMessage, isConnected, summoner, currentPhase } = useGameState()

// 连接事件可能早于本页挂载。在这里统一决定首屏，避免覆盖选人或对局页。
watch(
  [isConnected, () => !!summoner.value, currentPhase],
  ([connected, , phase]) => {
    const player = summoner.value
    if (!connected || !player) return
    if (isLivePhase(phase)) {
      void router.push('/Gaming')
      return
    }
    void router.push({
      path: '/MyRecords',
      query: { name: `${player.gameName}#${player.tagLine}` }
    })
  },
  { immediate: true }
)

/** 检测到客户端但无权读取（典型：游戏以管理员身份运行，本工具没有）。 */
const isAccessDenied = computed(() => reasonCode.value === 'ACCESS_DENIED')

/**
 * Windows 专属能力门控。
 *
 * 「一键启动游戏」（`launch_league`，依赖腾讯登录客户端目录布局）与「以管理员身份
 * 重启」（`relaunch_as_admin`，依赖 UAC）在非 Windows 平台后端直接返回错误。若不门控，
 * macOS 用户会看到点了必失败的死按钮，且「请以管理员身份运行」在 macOS 上并无对应操作。
 */
const canLaunchGame = computed(() => isWindows())
const canRelaunchAsAdmin = computed(() => isWindows())

const mainText = computed(() => {
  if (!isAccessDenied.value) return '等待连接客户端...'
  return canRelaunchAsAdmin.value ? '需要管理员权限' : '无法读取客户端信息'
})

const { launching, launchError, launchLeague } = useLeagueLauncher()

/** 副提示：权限不足给权限说明；启动失败给失败原因；否则用默认文案。 */
const hint = computed(() => {
  if (isAccessDenied.value) {
    // 非 Windows 没有「以管理员身份运行」这一说，给平台适用的引导
    if (!canRelaunchAsAdmin.value) return '请确认本工具与游戏客户端以同一用户身份运行。'
    return reasonMessage.value ?? '请以管理员身份运行本工具'
  }
  if (launchError.value) return launchError.value
  return undefined
})

const relaunching = ref(false)

async function relaunchAsAdmin() {
  if (relaunching.value) return
  relaunching.value = true
  try {
    await invoke('relaunch_as_admin')
  } catch (e) {
    console.error('以管理员身份重启失败:', e)
    relaunching.value = false
  }
}

/**
 * 免 WeGame 一键启动游戏。
 *
 * 拉起成功后保持"正在启动"，等 game_state_monitor 感知连接后自动跳转 Record；
 * 若 30s 内仍未连上（如用户关掉了登录窗），恢复按钮允许重试（连接成功会跳走，
 * 本组件卸载后该超时自然失效）。
 */
</script>

<template>
  <LoadingComponent :hint="hint">
    {{ mainText }}
    <template #action>
      <button
        v-if="isAccessDenied && canRelaunchAsAdmin"
        class="admin-btn"
        :disabled="relaunching"
        @click="relaunchAsAdmin"
      >
        {{ relaunching ? '正在重启...' : '以管理员身份重启' }}
      </button>
      <button
        v-else-if="!isAccessDenied && canLaunchGame"
        class="admin-btn"
        :disabled="launching"
        @click="launchLeague"
      >
        {{ launching ? '正在启动游戏...' : '一键启动游戏' }}
      </button>
    </template>
  </LoadingComponent>
</template>

<style scoped>
.admin-btn {
  margin-top: var(--space-12, 12px);
  padding: var(--space-6) var(--space-16);
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
  color: #fff;
  background: var(--semantic-win, #3d9b7a);
  border: none;
  border-radius: var(--radius-md);
  cursor: pointer;
  transition:
    filter 0.15s ease,
    opacity 0.15s ease;
}

.admin-btn:hover:not(:disabled) {
  filter: brightness(1.08);
}

.admin-btn:disabled {
  opacity: 0.6;
  cursor: default;
}
</style>
