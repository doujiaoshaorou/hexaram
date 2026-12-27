<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import SeasonPicker from '../record/SeasonPicker.vue'
import MayhemChampionDrawer from '../champions/MayhemChampionDrawer.vue'
import { seasonGames, seasonLabel } from '@renderer/services/personalSeason'
import { championStats, selectHexGames, hexModes } from '@renderer/services/hexaram'
import { assetPrefix } from '@renderer/services/http'
import { loadChampionNames, getChampionName } from '@renderer/services/ai/champion-names'
import { getMayhem, mayhemData } from '@renderer/services/mayhem'
import { getRates, publicRates } from '@renderer/services/mayhemStats'
import { heroes, heroIndex, samePatch, winPercent } from '@renderer/services/mayhemBoard'
import { recommendPicks } from '@renderer/services/mayhemGuide'

interface Pool {
  phase: string
  queue: number
  current: number
  bench: number[]
  allies: number[]
}
const pool = ref<Pool | null>(null),
  error = ref(''),
  queue = ref(2400),
  selected = ref(0)
const namesReady = ref(false)
const live = computed(
  () => pool.value?.phase === 'ChampSelect' && [2400, 2410, 2450].includes(pool.value.queue)
)
let timer: ReturnType<typeof setTimeout> | undefined,
  disposed = false
async function refresh() {
  try {
    const v = await invoke<Pool>('get_hex_champion_pool')
    if (!disposed) {
      pool.value = v
      error.value = ''
      if (live.value) queue.value = v.queue
    }
  } catch {
    if (!disposed) {
      pool.value = null
      error.value = '当前未读取到选人英雄池，以下展示个人历史表现'
    }
  } finally {
    if (!disposed) timer = setTimeout(refresh, live.value ? 2500 : 5000)
  }
}
onMounted(() => {
  void loadChampionNames().then(() => {
    if (!disposed) namesReady.value = true
  })
  void refresh()
})
onUnmounted(() => {
  disposed = true
  clearTimeout(timer)
})
watch(live, active => {
  if (active) void Promise.allSettled([getMayhem(), getRates()])
})
const available = computed(() => {
  const p = pool.value
  if (!live.value || !p) return []
  const occupied = new Set(p.allies)
  return [...new Set([p.current, ...p.bench])].filter(
    id => Number.isInteger(id) && id > 0 && (p.current === id || !occupied.has(id))
  )
})
watch(available, ids => {
  if (!ids.includes(selected.value)) selected.value = 0
})

const stats = computed(() => championStats(selectHexGames(seasonGames.value, queue.value)))
const rows = computed(() =>
  live.value
    ? available.value.map(
        id =>
          stats.value.find(h => h.id === id) || {
            id,
            games: 0,
            wins: 0,
            losses: 0,
            winRate: null,
            kda: 0
          }
      )
    : stats.value
)
// Do not mix different balance patches. Use the fresh source if the other
// board is stale. Keep the selected season/mode for personal samples.
const usableHeroes = computed(() => {
  if (samePatch.value) return heroes.value
  const useRates = mayhemData.value?.stale && !publicRates.value?.stale
  return heroes.value.map(h =>
    useRates ? { ...h, tier: undefined, rank: undefined } : { ...h, rate: undefined }
  )
})
const picks = computed(() =>
  recommendPicks(available.value, stats.value, usableHeroes.value).slice(0, 3)
)
const groups = computed(() => [
  {
    label: live.value ? '池内常用英雄' : '我的常用英雄',
    rows: [...rows.value].sort((a, b) => b.games - a.games).slice(0, 5)
  },
  {
    label: '高胜率 · 至少 5 场',
    rows: rows.value
      .filter(h => h.games >= 5 && (h.winRate || 0) >= 0.5)
      .sort((a, b) => (b.winRate || 0) - (a.winRate || 0) || b.games - a.games)
      .slice(0, 5)
  },
  {
    label: '低胜率 · 至少 5 场',
    rows: rows.value
      .filter(h => h.games >= 5 && h.winRate !== null && h.winRate < 0.5)
      .sort((a, b) => (a.winRate || 0) - (b.winRate || 0) || b.games - a.games)
      .slice(0, 5)
  }
])
const name = (id: number) =>
  heroIndex.value.get(id)?.name || (namesReady.value ? getChampionName(id) : '英雄 ' + id)
</script>
<template>
  <n-card class="pool-panel" title="推荐英雄" size="small">
    <template #header-extra
      ><div class="pool-filters">
        <SeasonPicker />
        <n-select
          v-model:value="queue"
          :options="hexModes"
          :disabled="live"
          size="small"
          style="width: 135px"
        /></div
    ></template>
    <template v-if="live">
      <div class="pick-list" aria-label="本局选人推荐">
        <button
          v-for="(p, i) in picks"
          :key="p.id"
          type="button"
          :data-id="p.id"
          class="pick-card"
          @click="selected = p.id"
        >
          <img :src="assetPrefix + '/champion/' + p.id" alt="" width="44" height="44" />
          <div class="pick-main">
            <div class="pick-title">
              <span class="order">{{ i === 0 ? '首选' : '备选 ' + (i + 1) }}</span
              ><b>{{ name(p.id) }}</b
              ><small>{{ p.id === pool?.current ? '当前英雄' : '共享池' }}</small>
            </div>
            <div class="pick-stats">
              <strong v-if="p.hero?.tier !== undefined">T{{ p.hero.tier }}</strong>
              <span
                v-if="p.hero?.rate"
                :title="'乱斗网 · ' + p.hero.rate.games.toLocaleString('zh-CN') + ' 场'"
                >公开 {{ winPercent(p.hero.rate.winRate) }}</span
              >
            </div>
            <small v-if="p.games"
              >个人 {{ winPercent(p.wins / p.games) }} · {{ p.games }} 场{{
                !p.usedPersonal ? ' · 低样本' : ''
              }}</small
            >
            <small v-else>暂无个人样本</small>
          </div>
        </button>
      </div>
      <p v-if="!picks.length">等待英雄池和推荐数据，个人样本不足时将参考公开榜单。</p>
      <div class="pool-available">
        <button
          v-for="id in available"
          :key="id"
          type="button"
          @click="selected = id"
          :class="{ current: id === pool?.current }"
        >
          <img :src="assetPrefix + '/champion/' + id" alt="" /><span
            >{{ name(id) }}{{ id === pool?.current ? ' · 当前' : '' }}</span
          >
        </button>
      </div>
      <details class="pick-info">
        <summary>排名依据 · {{ seasonLabel }} · {{ available.length }} 位可选英雄</summary>
        <p>当前英雄和共享池每 2.5 秒更新。点击英雄可查看装备和海克斯，换人请在游戏客户端操作。</p>
        <p>
          个人至少 5 场正常对局后纳入胜率，场数越多权重越高。20 场时与公开胜率等权，最高占
          65%。OP.GG 的 T 级越高越优先。此排序仅供参考。
        </p>
        <p v-if="mayhemData">
          OP.GG {{ mayhemData.patch }} · 海克斯 T 级{{ mayhemData.stale ? ' · 过期缓存' : '' }}
        </p>
        <p v-if="publicRates">
          乱斗网 {{ publicRates.patch }} · 海克斯总体胜率{{
            publicRates.stale ? ' · 过期缓存' : ''
          }}。公开数据没有按你的赛季和子模式拆分。
        </p>
      </details>
      <p v-if="!samePatch">
        两站版本不同，本次只采用{{
          mayhemData?.stale && !publicRates?.stale ? '乱斗网胜率' : 'OP.GG 评级'
        }}作为公开参考。
      </p>
      <p v-if="pool?.allies.length">
        队友当前英雄（需要对方同意交换） · {{ pool.allies.map(name).join('、') }}
      </p>
    </template>
    <p v-else>
      {{ error || '进入海克斯选人阶段后，将自动显示当前英雄池。现在展示所选模式个人历史。' }}
    </p>
    <details :open="!live" class="more-stats">
      <summary v-if="live">池内英雄的个人历史表现</summary>
      <div class="pool-groups">
        <section v-for="group in groups" :key="group.label">
          <h4>{{ group.label }}</h4>
          <div v-for="h in group.rows" :key="h.id" class="pool-row">
            <img :src="assetPrefix + '/champion/' + h.id" :alt="name(h.id)" />
            <div>
              <b>{{ name(h.id) }}</b
              ><small
                >{{ h.games }} 场 · {{ h.winRate === null ? '暂无胜率' : winPercent(h.winRate)
                }}{{ h.games < 5 ? ' · 低样本' : '' }}</small
              >
            </div>
          </div>
          <p v-if="!group.rows.length">暂无符合条件的样本</p>
        </section>
      </div>
      <small>{{ seasonLabel }} · 仅统计本人已归档的正常对局。高低胜率仅代表历史样本。</small>
    </details>
    <MayhemChampionDrawer v-if="selected" :champion-id="selected" @close="selected = 0" />
  </n-card>
</template>
<style scoped>
.pool-panel {
  margin-bottom: 14px;
  container-type: inline-size;
}
.pool-filters,
.pool-available,
.pick-title,
.pick-stats,
.pool-row,
.pool-available button,
.pick-card {
  display: flex;
  align-items: center;
  gap: 8px;
}
.pool-filters,
.pool-available,
.pick-title,
.pick-stats {
  flex-wrap: wrap;
}
.pool-filters {
  justify-content: flex-end;
}
.pool-panel p,
.pool-panel small,
.pool-panel summary {
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.6;
}
.pool-panel p {
  margin: 6px 0;
}
.pick-list,
.pool-groups {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
.pick-card,
.pool-available button {
  font: inherit;
  text-align: left;
  background: var(--bg-elevated);
  border: 1px solid var(--glass-border);
  border-radius: 10px;
  padding: 12px;
  color: var(--text-primary);
  cursor: pointer;
}
.pick-card:first-child {
  border-color: color-mix(in srgb, var(--semantic-win-bright) 50%, transparent);
  background: linear-gradient(
    110deg,
    color-mix(in srgb, var(--semantic-win) 16%, var(--bg-elevated)),
    var(--bg-elevated)
  );
}
.pick-card:hover,
.pool-available button:hover {
  border-color: var(--semantic-win-bright);
}
.pool-panel img {
  border-radius: 7px;
  object-fit: cover;
}
.pick-main {
  min-width: 0;
  display: grid;
  gap: 3px;
}
.order {
  color: var(--text-secondary);
  font-size: 11px;
}
.pick-card:first-child .order {
  color: var(--semantic-win-bright);
  font-weight: 700;
}
.pick-title b {
  font-size: 15px;
}
.pick-stats {
  font-size: 12px;
}
.pick-stats strong {
  color: var(--accent-gold);
}
.pick-stats:empty {
  display: none;
}
.pool-available {
  gap: 5px;
  margin: 10px 0;
}
.pool-available button {
  padding: 4px 7px;
  font-size: 12px;
  gap: 5px;
  border-radius: 7px;
}
.pool-available .current {
  color: var(--semantic-win-bright);
}
.pool-available img {
  width: 23px;
  height: 23px;
  border-radius: 5px;
}
.pool-panel summary {
  cursor: pointer;
  margin: 4px 0;
  width: fit-content;
}
.pool-panel summary:hover {
  color: var(--text-primary);
}
.pool-groups {
  margin-block: 8px;
}
.pool-groups section {
  background: var(--bg-elevated);
  border-radius: 9px;
  padding: 12px;
}
h4 {
  margin: 0 0 12px;
}
.pool-row {
  margin: 10px 0;
}
.pool-row img {
  width: 32px;
  height: 32px;
}
.pool-row small {
  display: block;
}
@container (max-width:690px) {
  .pick-card {
    padding: 8px;
    gap: 6px;
  }
  .pick-card img {
    height: 32px;
    width: 32px;
  }
  .pick-title {
    gap: 4px;
  }
  .pick-title b {
    font-size: 13px;
  }
}
@container (max-width:530px) {
  .pick-list,
  .pool-groups {
    grid-template-columns: 1fr;
  }
}
</style>
