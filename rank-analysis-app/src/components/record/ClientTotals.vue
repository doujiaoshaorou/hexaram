<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { personal, hexModes } from '@renderer/services/hexaram'
import { reviewSettlements } from '@renderer/services/settlementReview'
import SettlementReview from './SettlementReview.vue'
import { seasonGames, selectedSeasonId } from '@renderer/services/personalSeason'

const props = defineProps<{ queue: number }>()
const opened = ref(false)
watch(
  [
    selectedSeasonId,
    () => props.queue,
    () => personal.value?.account.puuid,
    () => personal.value?.account.region
  ],
  () => {
    opened.value = false
  }
)
const review = computed(() => {
  const doc = personal.value
  if (!doc) return null
  const counters = Object.values(doc.clientSummaries ?? {})
  if (doc.clientSummary) counters.push(doc.clientSummary)
  return reviewSettlements(
    counters,
    doc.clientChecks,
    seasonGames.value,
    selectedSeasonId.value,
    props.queue
  )
})
const counter = computed(() => review.value?.counter)
const mode = computed(() => hexModes.find(m => m.value === props.queue)?.label)
const kickoff = computed(() => {
  if (!counter.value) return ''
  return new Date(counter.value.gameCreation).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  })
})
const difference = computed(() => {
  const c = counter.value
  if (!c) return ''
  const w = c.wins - c.archived.wins,
    l = c.losses - c.archived.losses
  if (!w && !l) return '胜负与同期归档一致'
  if (w >= 0 && l >= 0) return `相差 ${w + l} 场 · 客户端多 ${w} 胜、${l} 负`
  if (w <= 0 && l <= 0) return `相差 ${-w - l} 场 · 客户端少 ${-w} 胜、${-l} 负`
  return `客户端${w > 0 ? '多' : '少'} ${Math.abs(w)} 胜、${l > 0 ? '多' : '少'} ${Math.abs(l)} 负`
})
</script>
<template>
  <section v-if="counter" class="settlement" aria-label="客户端赛季结算">
    <div class="settlement-header">
      <b>S{{ selectedSeasonId }} · {{ mode }}</b>
      <span
        >客户端结算<template v-if="counter.fromLog"> · 历史记录</template
        ><b v-if="counter.moreRecent" class="pending"> · 待更新</b></span
      >
    </div>
    <div class="settlement-score">
      <strong class="win">{{ counter.wins }} 胜</strong>
      <span>/</span>
      <strong class="loss">{{ counter.losses }} 负</strong>
      <b>{{ ((counter.wins / counter.total) * 100).toFixed(2) }}%</b>
    </div>
    <div class="settlement-detail">
      <span>共 {{ counter.total }} 场 · 同期归档 {{ counter.archived.games }} 场</span>
      <span>{{ difference }}</span>
      <n-button text size="small" type="primary" @click="opened = true">{{
        counter.wins !== counter.archived.wins || counter.losses !== counter.archived.losses
          ? '查看差额'
          : '核对结算'
      }}</n-button>
    </div>
    <details>
      <summary>
        {{ kickoff }} 开局
        <span v-if="counter.moreRecent"> · 此后新增 {{ counter.moreRecent }} 场</span>
      </summary>
      <p>
        <span v-if="counter.moreRecent">尚未取得后续对局的客户端累计胜负。</span>
        仅对比同赛季、同模式截至这次结算的记录。归档 {{ counter.archived.wins }} 胜、{{
          counter.archived.losses
        }}
        负。英雄、强化和 KDA 仅按有明细的对局统计。
      </p>
    </details>
    <n-modal
      v-model:show="opened"
      preset="card"
      title="结算与归档核对"
      style="width: min(660px, 94vw); max-height: 86vh; overflow: auto"
    >
      <SettlementReview v-if="review" :review="review" :season="selectedSeasonId" :mode="mode" />
    </n-modal>
  </section>
</template>
<style scoped>
.settlement {
  padding: 14px 16px;
  border: 1px solid color-mix(in srgb, var(--primary-color, #78dfbf) 24%, transparent);
  background:
    linear-gradient(
      120deg,
      color-mix(in srgb, var(--primary-color, #78dfbf) 8%, transparent),
      transparent 80%
    ),
    var(--bg-elevated);
  border-radius: 10px;
  font-size: 12px;
  line-height: 1.65;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}
.settlement-header,
.settlement-score,
.settlement-detail {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0 8px;
}
.settlement-header {
  justify-content: space-between;
}
.settlement-header b {
  font-size: 13px;
  color: var(--text-primary);
}
.settlement-header .pending {
  color: var(--warning-color, #d89843);
  font-size: 12px;
}
.settlement-score {
  margin: 6px 0 4px;
}
.settlement-score strong {
  font-size: 20px;
}
.settlement-score b {
  margin-left: auto;
  font-size: 15px;
  color: var(--text-primary);
}
.win {
  color: color-mix(in srgb, var(--semantic-win, #78dfbf) 60%, var(--text-primary));
}
.loss {
  color: color-mix(in srgb, var(--semantic-loss, #ed8f99) 65%, var(--text-primary));
}
.settlement-detail {
  gap: 0 18px;
}
details {
  margin-top: 5px;
}
summary {
  cursor: pointer;
}
p {
  margin: 5px 0 0;
}
@container performance (min-width: 760px) {
  .settlement {
    display: grid;
    grid-template-columns: max-content max-content 1fr;
    gap: 2px 24px;
    align-items: center;
  }
  .settlement-header,
  .settlement-score {
    grid-row: span 2;
  }
  .settlement-header {
    flex-direction: column;
    align-items: flex-start;
  }
  .settlement-score {
    gap: 10px;
    margin: 0;
  }
  details {
    margin: 0;
  }
}
</style>
