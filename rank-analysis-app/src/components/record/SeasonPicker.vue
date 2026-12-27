<script setup lang="ts">
import { computed } from 'vue'
import { NSelect } from 'naive-ui'
import { seasonChoice, seasonOptions, currentSeason } from '@renderer/services/personalSeason'
import { activeVersion, seasonFor } from '@renderer/services/historySeason'

const hint = computed(() =>
  seasonFor(activeVersion.value) > 0
    ? '按对局主版本划分赛季，当前版本 ' + activeVersion.value
    : currentSeason.value > 0
      ? '客户端版本不可用，按最近归档版本推定当前赛季'
      : '读取游戏版本后可按赛季查看'
)
</script>
<template>
  <n-select
    v-model:value="seasonChoice"
    :options="seasonOptions"
    :title="hint"
    aria-label="选择赛季"
    class="season-picker"
    size="small"
  />
</template>
<style scoped>
.season-picker {
  width: 152px;
  min-width: 138px;
}
</style>
