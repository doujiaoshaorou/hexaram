<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { hexModes, selectHexGames } from '@renderer/services/hexaram'
import {
  seasonBreakdown,
  seasonGames,
  selectedSeasonId,
  seasonLabel,
  currentSeason,
  seasonChoice
} from '@renderer/services/personalSeason'
import { auditHistory, isEarlyEnd } from '@renderer/services/historyAudit'
const props = withDefaults(defineProps<{ queue?: number }>(), { queue: 0 })
const mode = computed(() => hexModes.find(o => o.value === props.queue)?.label)
const opened = ref(false),
  selected = ref('')
const rows = computed(() =>
  auditHistory(selectHexGames(seasonGames.value, props.queue, 0, 0, 0, true))
)
const seasons = computed(() => seasonBreakdown(props.queue))
watch([selectedSeasonId, () => props.queue], () => {
  selected.value = ''
})
const early = computed(() => rows.value.reduce((n, r) => n + r.early, 0))
const normal = computed(() => rows.value.reduce((n, r) => n + r.completed, 0))
const details = computed(
  () => rows.value.find(r => r.season === selected.value)?.games.filter(isEarlyEnd) || []
)
</script>
<template>
  <div class="audit-entry">
    <p>{{ mode }} · 已排除 {{ early }} 场重开局</p>
    <n-button size="small" @click="opened = true">按赛季核对场数</n-button>
  </div>
  <n-modal
    v-model:show="opened"
    preset="card"
    title="历史场数核对"
    style="width: min(900px, 94vw); max-height: 85vh; overflow: auto"
  >
    <p>{{ mode }} · 各赛季归档明细。选择赛季可在下方查看赛段和重开局。</p>
    <div style="overflow-x: auto">
      <table>
        <thead>
          <tr>
            <th>赛季</th>
            <th>正常场数</th>
            <th>胜 / 负</th>
            <th>胜率</th>
            <th>重开</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="s in seasons" :key="s.id">
            <td>
              <n-button
                size="small"
                :type="s.id === selectedSeasonId ? 'primary' : 'default'"
                @click="seasonChoice = s.id === currentSeason && s.id > 0 ? 'current' : s.id"
                >{{ s.label }}</n-button
              >
            </td>
            <td>{{ s.games }}</td>
            <td>{{ s.wins }} / {{ s.losses }}</td>
            <td>{{ s.winRate === null ? '—' : (s.winRate * 100).toFixed(2) + '%' }}</td>
            <td>{{ s.early }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <h3>{{ seasonLabel }} · {{ normal }} 场正常对局</h3>
    <div style="overflow-x: auto">
      <table>
        <thead>
          <tr>
            <th>赛段</th>
            <th>正常对局</th>
            <th>普通 / 巅峰 / 经典</th>
            <th>重开局（不计统计）</th>
            <th>原始记录</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in rows" :key="r.season">
            <td>{{ r.season }}</td>
            <td>
              <strong>{{ r.completed }}</strong>
            </td>
            <td>{{ r.ordinary }} / {{ r.peak }} / {{ r.classic }}</td>
            <td>
              <n-button text @click="selected = r.season">{{ r.early }} · 明细</n-button>
            </td>
            <td>{{ r.total }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <p>以上统计只包含本机有明细的对局。重开以客户端提前结束标记为准，不按时长推断。</p>
    <details>
      <summary>赛段依据</summary>
      <p>
        按对局游戏版本区分赛季。S15 第三赛段为 15.17–15.24。S16 三个赛段依次为
        16.1–16.8、16.9–16.14、16.15–16.24。无法识别的版本单列。
      </p>
    </details>
    <section v-if="selected">
      <h3>{{ selected }} · 重开局</h3>
      <p v-if="!details.length">无重开局</p>
      <div v-for="g in details" :key="g.gameId" class="early-row">
        {{ new Date(g.gameCreationDate).toLocaleString() }} ·
        {{ Math.floor(g.gameDuration / 60) }}分{{ g.gameDuration % 60 }}秒 · 对局 {{ g.gameId }}
      </div>
    </section>
  </n-modal>
</template>
<style scoped>
.audit-entry p {
  font-size: 12px;
  color: var(--text-secondary);
}
table {
  width: 100%;
  border-collapse: collapse;
}
th,
td {
  padding: 12px 8px;
  text-align: left;
  border-bottom: 1px solid #4445;
}
strong {
  color: var(--primary-color);
}
p,
.early-row {
  line-height: 1.7;
}
.early-row {
  padding: 8px;
  border-bottom: 1px solid #4444;
}
</style>
