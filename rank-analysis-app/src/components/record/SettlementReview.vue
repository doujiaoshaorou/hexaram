<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { isEarlyEnd } from '@renderer/services/historyAudit'
import { getChampionName, loadChampionNames } from '@renderer/services/ai/champion-names'
import type { SettlementReview } from '@renderer/services/settlementReview'
import type { Game } from '@renderer/types/domain/match'

const props = defineProps<{ review: SettlementReview; season: number; mode?: string }>()
onMounted(() => void loadChampionNames())
const format = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
})
const time = (value: number | string) => format.format(new Date(value))
const signed = (n: number) => (n > 0 ? '+' + n : String(n))
const difference = (w: number, l: number) =>
  [w ? '胜 ' + signed(w) : '', l ? '负 ' + signed(l) : ''].filter(Boolean).join(' · ') || '一致'
const duration = (g: Game) =>
  g.gameDuration ? Math.floor(g.gameDuration / 60) + '分' + (g.gameDuration % 60) + '秒' : ''
const describe = (g: Game) =>
  [
    getChampionName(g.participants[0].championId),
    isEarlyEnd(g) ? '重开' : '正常',
    g.participants[0].stats.win ? '胜' : '负',
    duration(g)
  ]
    .filter(Boolean)
    .join(' · ')
const score = computed(() => props.review.counter)
</script>

<template>
  <section class="review" aria-label="客户端结算差额核对">
    <div class="eyebrow">S{{ season }} · {{ mode }} · {{ review.observations }} 条有效结算记录</div>
    <div class="totals">
      <div>
        <span>客户端累计</span><b>{{ score.wins }} 胜 {{ score.losses }} 负</b>
      </div>
      <div>
        <span>归档正常对局</span><b>{{ score.archived.wins }} 胜 {{ score.archived.losses }} 负</b>
      </div>
      <div>
        <span>客户端减归档</span
        ><b>{{
          difference(score.wins - score.archived.wins, score.losses - score.archived.losses)
        }}</b>
      </div>
    </div>
    <p>
      截至 {{ time(score.gameCreation) }} 开局。重开局保留明细，不计入英雄、强化和
      KDA。累计胜负变化与正常对局数可能不同，差额不能直接当作漏录场数。
    </p>
    <div class="first">
      <span>首条结算 · {{ time(review.first.time) }}</span>
      <b>{{ difference(review.first.wins, review.first.losses) }}</b>
    </div>
    <p v-if="review.first.wins || review.first.losses">
      首条可核实的结算已经存在差额。更早的记录无法逐场核对。
    </p>
    <template v-if="review.changes.length">
      <h3>
        差额变化 <span>共 {{ review.changes.length }} 次</span>
      </h3>
      <p>只列出差额发生变化的时间段。展开可查看对局编号，多场区间无法单独归因。</p>
      <details v-for="row in review.changes" :key="row.games[0].gameId" class="change">
        <summary>
          <span class="interval">
            <strong
              >{{ time(row.games[0].gameCreationDate)
              }}<template v-if="row.games.length > 1">
                至 {{ time(row.games[row.games.length - 1].gameCreationDate) }}</template
              ></strong
            >
            <span v-if="row.games.length === 1">{{ describe(row.games[0]) }}</span>
            <span v-else>区间 {{ row.games.length }} 场，含 {{ row.remakes }} 场重开</span>
          </span>
          <span class="result">
            <b>{{ difference(row.wins, row.losses) }}</b>
            <span
              >{{ row.before.wins }} / {{ row.before.losses }} → {{ row.after.wins }} /
              {{ row.after.losses }}</span
            >
          </span>
        </summary>
        <div class="rows">
          <div v-for="g in row.games" :key="g.gameId">
            <span>{{ time(g.gameCreationDate) }} · {{ describe(g) }}</span
            ><span>对局 {{ g.gameId }}</span>
          </div>
        </div>
      </details>
    </template>
    <p v-else-if="review.observations === 1">
      只有一次有效结算。后续取得更多记录后，可以对照每次变化。
    </p>
    <p v-else>从首条结算至今，已核对的各次结算差额没有变化。</p>
    <p class="hint">怀疑有遗漏时，在「我的战绩」点击「核对并补齐历史」。只补入能核实的完整战绩。</p>
  </section>
</template>

<style scoped>
.review {
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.6;
  font-variant-numeric: tabular-nums;
}
.eyebrow,
.hint {
  font-size: 12px;
}
.totals {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
  margin: 12px 0;
}
.totals > div {
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--bg-elevated);
}
.totals b {
  display: block;
  font-size: 16px;
}
.totals > div:last-child {
  background: color-mix(in srgb, var(--primary-color, #78dfbf) 10%, transparent);
}
.totals > div:last-child b,
.first b,
.result b {
  color: var(--primary-color, #78dfbf);
}
strong,
b,
h3 {
  color: var(--text-primary);
  font-weight: 600;
}
p {
  margin: 8px 0;
}
.first,
summary,
.rows > div,
h3 {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
  flex-wrap: wrap;
}
.first {
  padding: 10px 0 0;
  color: var(--text-primary);
}
h3 {
  font-size: 15px;
  margin: 16px 0 2px;
}
h3 span {
  font-size: 12px;
  font-weight: 400;
  color: var(--text-secondary);
}
.change {
  border-top: 1px solid color-mix(in srgb, currentColor 18%, transparent);
}
summary {
  cursor: pointer;
  padding: 10px 0;
  list-style: none;
}
summary::-webkit-details-marker {
  display: none;
}
summary::before {
  content: '›';
  font-size: 18px;
  line-height: 1;
}
details[open] summary::before {
  transform: rotate(90deg);
}
.interval,
.result {
  display: grid;
  gap: 2px;
}
.interval {
  flex: 1;
  min-width: 182px;
}
.result {
  margin-left: auto;
  text-align: right;
}
.result span,
.interval span {
  font-size: 12px;
}
.rows {
  padding: 8px 10px;
  margin-bottom: 10px;
  border-radius: 6px;
  background: var(--bg-elevated);
  user-select: text;
}
.rows > div {
  padding: 4px 0;
}
.hint {
  margin: 14px 0 0;
}
@media (max-width: 620px) {
  .totals {
    grid-template-columns: 1fr;
  }
  .totals > div {
    display: flex;
    justify-content: space-between;
    flex-wrap: wrap;
  }
  .totals b {
    font-size: 13px;
  }
}
</style>
