<script setup lang="ts">
import { computed } from 'vue'
import { usePersonalHistory } from '@renderer/services/hexaram'

const {
  personal,
  loadingArchive,
  canSync,
  lastCheckedAt,
  syncing,
  recovering,
  checkingWindow,
  recoveryProgress,
  syncError
} = usePersonalHistory()
const recovery = computed(() => personal.value?.recovery)
const retries = computed(() => recovery.value?.retryCount ?? recovery.value?.failures ?? 0)
const warning = computed(() => syncError.value || personal.value?.sync?.warning)
const audit = computed(() => personal.value?.sync?.audit)
const auditedAt = computed(() =>
  audit.value
    ? new Date(audit.value.at * 1000).toLocaleString('zh-CN', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      })
    : ''
)
const stamp = computed(() => {
  const checked = lastCheckedAt.value
  const saved = personal.value?.sync?.at
  if (checked && canSync.value && !warning.value)
    return '最近检查 ' + new Date(checked).toLocaleTimeString('zh-CN', { hour12: false })
  if (!saved) return ''
  return (
    '归档时间 ' +
    new Date(saved * 1000).toLocaleString('zh-CN', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    })
  )
})
</script>

<template>
  <div class="sync-status" role="status" aria-live="polite">
    <div class="status-line">
      <span v-if="loadingArchive">正在读取本机归档…</span>
      <span v-else-if="!canSync">{{ personal ? '离线 · 查看本机归档' : '等待客户端登录' }}</span>
      <span v-else-if="checkingWindow">正在逐页核对服务器战绩…</span>
      <span v-else-if="recovering">
        {{
          recoveryProgress
            ? `已检查 ${recoveryProgress.processed} / ${recoveryProgress.total} 条，新增 ${recoveryProgress.added} 场`
            : '正在扫描本机日志…'
        }}
      </span>
      <span v-else-if="syncing">正在检查新对局…</span>
      <span v-if="stamp && !syncing && !recovering">{{ stamp }}</span>
    </div>
    <div v-if="recovery && !recovering">
      按编号已补录 {{ recovery.recoveredTotal ?? recovery.added ?? 0 }} 场<span v-if="retries">
        · {{ retries }} 条日志待重试</span
      >
    </div>
    <div v-if="audit && !recovering">
      {{ auditedAt }} 核对服务器 {{ audit.checked }} 场，新增 {{ audit.added }} 场
    </div>
    <div v-if="warning" class="warning">{{ warning }}</div>
    <div v-if="recovery?.warning" class="warning">{{ recovery.warning }}</div>
  </div>
</template>

<style scoped>
.sync-status {
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.7;
  margin-block: 8px;
  overflow-wrap: anywhere;
}
.status-line {
  display: flex;
  flex-wrap: wrap;
  gap: 0 12px;
}
.warning {
  color: var(--warning-color, #cc8b35);
}
</style>
