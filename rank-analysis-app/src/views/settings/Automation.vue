<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { getConfigByIpc, putConfigByIpc } from '@renderer/services/ipc'
import { useMessage } from 'naive-ui'
import HexChampionPool from '@renderer/components/gaming/HexChampionPool.vue'

const options = [
  { key: 'acceptMatchSwitch', label: '自动接受对局' },
  { key: 'startMatchSwitch', label: '自动开始匹配' }
] as const
type Key = (typeof options)[number]['key']
const enabled = reactive({ acceptMatchSwitch: false, startMatchSwitch: false })
const saving = reactive({ acceptMatchSwitch: false, startMatchSwitch: false })
const loading = ref(true)
const failed = ref(false)
const message = useMessage()

async function load() {
  loading.value = true
  failed.value = false
  try {
    const values = await Promise.all(
      options.map(({ key }) => getConfigByIpc<boolean>('settings.auto.' + key))
    )
    options.forEach(({ key }, i) => {
      enabled[key] = values[i] === true
    })
  } catch {
    failed.value = true
  } finally {
    loading.value = false
  }
}

async function save(key: Key, value: boolean) {
  if (loading.value || failed.value || saving[key] || enabled[key] === value) return
  saving[key] = true
  try {
    await putConfigByIpc('settings.auto.' + key, value)
    enabled[key] = value
    message.success('已保存')
  } catch {
    message.error('保存失败，已保留原设置')
  } finally {
    saving[key] = false
  }
}
onMounted(load)
</script>

<template>
  <n-space vertical>
    <n-card title="匹配设置">
      <n-flex v-if="failed" align="center" role="alert">
        无法读取匹配设置
        <n-button size="small" @click="load">重试</n-button>
      </n-flex>
      <n-space v-else vertical size="large">
        <n-flex v-for="{ key, label } in options" :key="key" justify="space-between">
          <span>{{ label }}</span>
          <n-switch
            :aria-label="label"
            :value="enabled[key]"
            :disabled="loading || saving[key]"
            :loading="loading || saving[key]"
            @update:value="(v: boolean) => save(key, v)"
          />
        </n-flex>
        <n-text depth="3">按需开启，默认关闭。英雄选择和交换由你在游戏客户端操作。</n-text>
      </n-space>
    </n-card>
    <HexChampionPool />
  </n-space>
</template>
