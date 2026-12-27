<script setup lang="ts">
import { seasonGames, seasonLabel } from '@renderer/services/personalSeason'
import HistorySyncStatus from './HistorySyncStatus.vue'
import HistoryAudit from './HistoryAudit.vue'
import WyRating from './WyRating.vue'
import { computed } from 'vue'
import {
  usePersonalHistory,
  selectHexGames,
  summary,
  championStats,
  personalQueue
} from '@renderer/services/hexaram'
const { syncing, recovering, canSync, sync, recover } = usePersonalHistory()
const games = computed(() => selectHexGames(seasonGames.value, personalQueue.value))
const total = computed(() => summary(games.value))
const heroes = computed(() => championStats(games.value).length)
</script>
<template>
  <n-card :title="seasonLabel + ' · 归档表现'" size="small" :bordered="false" class="totals-card"
    ><div class="totals-grid">
      <span
        >已归档正常对局<b>{{ total.games }}</b></span
      ><span
        >胜率<b>{{
          total.winRate === null ? '—' : (total.winRate * 100).toFixed(2) + '%'
        }}</b></span
      ><span
        >综合 KDA<b>{{ total.kda.toFixed(2) }}</b></span
      ><span
        >使用英雄<b>{{ heroes }}</b></span
      >
    </div>
    <p>{{ total.wins }} 胜 / {{ total.losses }} 负 · 与右侧模式一致</p>
    <HistoryAudit :queue="personalQueue" />
    <HistorySyncStatus />
    <div class="sync-actions">
      <n-button size="small" :disabled="!canSync || recovering" :loading="syncing" @click="sync">{{
        syncing ? '正在同步' : '更新战绩'
      }}</n-button>
      <n-button size="small" :disabled="!canSync || syncing" :loading="recovering" @click="recover"
        >核对并补齐历史</n-button
      >
    </div>
  </n-card>
  <WyRating :games="seasonGames" :queue="personalQueue" />
</template>
<style scoped>
.totals-card {
  margin-top: 12px;
}
.sync-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.totals-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
}
.totals-grid span {
  color: var(--text-secondary);
}
b {
  display: block;
  font-size: 22px;
  color: var(--primary-color, #80d9b8);
  margin-top: 4px;
}
p {
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.6;
}
</style>
