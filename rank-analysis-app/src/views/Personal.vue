<template>
  <main class="personal-page">
    <header class="personal-header">
      <div class="identity">
        <img
          v-if="personal"
          :src="assetPrefix + '/profile/' + personal.account.profileIconId"
          alt="头像"
        />
        <div>
          <h1>{{ performance ? '英雄表现' : '我的战绩' }}</h1>
          <span>{{ personal?.account.riotId || '登录英雄联盟后自动加载' }}</span>
        </div>
      </div>
      <HistorySyncStatus />
      <n-button :disabled="!canSync || recovering" :loading="syncing" @click="sync">{{
        syncing ? '正在更新历史' : '更新战绩'
      }}</n-button>
    </header>
    <div class="filters main-filters">
      <SeasonPicker />
      <n-select
        v-model:value="queue"
        size="small"
        aria-label="对局模式"
        :options="hexModes"
      /><n-select
        v-model:value="days"
        size="small"
        aria-label="日期范围"
        :options="[
          { label: '全部日期', value: 0 },
          { label: '最近 30 天', value: 30 },
          { label: '最近 90 天', value: 90 },
          { label: '最近一年', value: 365 }
        ]"
      /><n-select
        v-model:value="recent"
        size="small"
        aria-label="最近场数"
        :options="[
          { label: '累计表现', value: 0 },
          { label: '最近 20 场', value: 20 },
          { label: '最近 50 场', value: 50 },
          { label: '最近 100 场', value: 100 }
        ]"
      />
    </div>
    <ClientTotals v-if="!days && !recent" :queue="queue" />
    <div v-if="personal" class="archive-info">
      <p class="notice">
        {{ seasonLabel }} · 已筛选 {{ filtered.length }} 场正常对局，以下统计基于归档明细
      </p>
      <HistoryAudit v-if="!days && !recent" :queue="queue" />
    </div>
    <div class="stat-grid">
      <article>
        <small>归档胜率</small><strong>{{ percent(total.winRate) }}</strong
        ><span>{{ total.wins }} 胜 / {{ total.losses }} 负</span>
      </article>
      <article>
        <small>正常对局场数</small><strong>{{ total.games }}</strong
        ><span>所选模式与日期</span>
      </article>
      <article>
        <small>使用英雄</small><strong>{{ heroes.length }}</strong
        ><span>每位英雄独立统计</span>
      </article>
      <article>
        <small>综合 KDA</small><strong>{{ total.kda.toFixed(2) }}</strong
        ><span>总击杀与助攻 / 总死亡</span>
      </article>
    </div>
    <details v-if="!performance" class="relations">
      <summary>近期好友 / 宿敌 · 当前模式最近 20 场</summary>
      <div class="relations-grid">
        <RelationshipPanel
          variant="friend"
          :summoners="relations.friendsSummoner"
          :is-dark="isDark"
        /><RelationshipPanel
          variant="dispute"
          :summoners="relations.disputeSummoner"
          :is-dark="isDark"
        />
      </div>
    </details>
    <template v-if="performance">
      <div class="filters">
        <n-button :type="tab === 'heroes' ? 'primary' : 'default'" @click="tab = 'heroes'"
          >英雄表现</n-button
        ><n-button :type="tab === 'augments' ? 'primary' : 'default'" @click="tab = 'augments'"
          >我的海克斯</n-button
        ><n-select v-model:value="champion" filterable :options="championOptions" /><n-input
          v-model:value="search"
          placeholder="搜索英雄或强化"
        /><n-select
          v-model:value="minimum"
          :options="[
            { label: '至少 1 场', value: 1 },
            { label: '至少 5 场', value: 5 },
            { label: '至少 10 场', value: 10 }
          ]"
        /><n-select v-model:value="sort" :options="sortOptions" />
      </div>
      <div v-if="tab === 'heroes'" class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>英雄</th>
              <th>场数</th>
              <th>胜 / 负</th>
              <th>胜率</th>
              <th>KDA</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="!heroRows.length">
              <td colspan="6" class="empty">当前条件下暂无英雄记录，可切换赛季或调整筛选。</td>
            </tr>
            <template v-for="h in heroRows" :key="h.id">
              <tr>
                <td><img :src="assetPrefix + '/champion/' + h.id" />{{ getChampionName(h.id) }}</td>
                <td>{{ h.games }}</td>
                <td>{{ h.wins }} / {{ h.losses }}</td>
                <td :class="rateClass(h.winRate)">{{ percent(h.winRate) }}</td>
                <td>{{ h.kda.toFixed(2) }}</td>
                <td>
                  <div class="hero-actions">
                    <n-button size="small" @click="showHero(h.id)">查看对局</n-button>
                    <n-button
                      size="small"
                      quaternary
                      class="compare-seasons"
                      :aria-expanded="comparedHero === h.id"
                      @click="comparedHero = comparedHero === h.id ? 0 : h.id"
                      >{{ comparedHero === h.id ? '收起对比' : '赛季对比' }}</n-button
                    >
                  </div>
                </td>
              </tr>
              <template v-if="comparedHero === h.id">
                <tr class="comparison-caption">
                  <td colspan="6">
                    {{ getChampionName(h.id) }} ·
                    {{ hexModes.find(m => m.value === queue)?.label }} ·
                    各赛季完整归档，排除重开局，不限日期和最近场数
                  </td>
                </tr>
                <tr
                  v-for="row in comparison"
                  :key="row.id"
                  class="comparison-row"
                  :class="{ 'is-selected': row.id === selectedSeasonId }"
                >
                  <td>{{ row.label }}</td>
                  <td>{{ row.games }}</td>
                  <td>{{ row.wins }} / {{ row.losses }}</td>
                  <td>{{ percent(row.winRate) }}</td>
                  <td>{{ row.games ? row.kda.toFixed(2) : '—' }}</td>
                  <td>{{ !row.games ? '暂无对局' : row.games < 10 ? '低样本' : '' }}</td>
                </tr>
              </template>
            </template>
          </tbody>
        </table>
      </div>
      <template v-else>
        <p class="notice">
          胜率差按当前筛选范围内同英雄的胜率加权比较，表示历史相关性。每场同一强化只计一次，多枚强化分别计入。少于
          10 场标记低样本。
        </p>
        <div class="augment-grid">
          <article v-for="a in augmentRows" :key="a.id" class="augment-card">
            <header>
              <img :src="assetPrefix + '/perk/' + a.id" :alt="augmentName(a.id)" />
              <div>
                <h3>{{ augmentName(a.id) }}</h3>
                <small
                  >{{ a.games }} 场 · {{ a.wins }} 胜 {{ a.losses }} 负
                  <b v-if="a.games < 10">· 低样本</b></small
                >
              </div>
            </header>
            <div class="augment-numbers">
              <strong :class="rateClass(a.winRate)">{{ percent(a.winRate) }}</strong
              ><span :class="(a.delta ?? 0) > 0 ? 'good' : 'bad'"
                >{{ difference(a.delta) }} 个百分点</span
              >
            </div>
            <small>相对当前筛选范围内同英雄胜率</small>
            <div class="used-heroes">
              <button
                v-for="h in expanded.includes(a.id) ? a.heroes : a.heroes.slice(0, 6)"
                :key="h.id"
                :title="getChampionName(h.id) + ' · ' + h.games + ' 场 · ' + percent(h.winRate)"
                @click="champion = h.id"
              >
                <img :src="assetPrefix + '/champion/' + h.id" /><span
                  >{{ getChampionName(h.id)
                  }}<small>{{ h.games }} 场 · {{ percent(h.winRate) }}</small></span
                >
              </button>
            </div>
            <n-button
              v-if="a.heroes.length > 6"
              size="small"
              quaternary
              @click="
                expanded = expanded.includes(a.id)
                  ? expanded.filter(id => id !== a.id)
                  : [...expanded, a.id]
              "
              >{{
                expanded.includes(a.id) ? '收起英雄' : '全部 ' + a.heroes.length + ' 位英雄'
              }}</n-button
            >
            <n-button size="small" @click="showAugment(a.id)">查看选择过的对局</n-button>
          </article>
        </div>
        <p v-if="!augmentRows.length" class="empty">
          当前条件下没有强化记录。可降低最少场数或调整筛选。
        </p>
      </template>
    </template>
    <template v-else>
      <div class="filters">
        <n-select v-model:value="champion" filterable :options="championOptions" /><n-button
          v-if="augment"
          @click="augment = 0"
          >清除强化筛选：{{ augmentName(augment) }}</n-button
        >
      </div>
      <div class="records">
        <RecordCard
          v-for="g in pageGames"
          :key="g.platformId + ':' + g.gameId"
          :games="g"
          @open-detail="detail = g"
        />
      </div>
      <n-pagination
        v-model:page="page"
        :page-count="Math.max(1, Math.ceil(recordGames.length / 20))"
      />
      <p v-if="!recordGames.length" class="empty">
        {{ syncing ? '正在获取战绩…' : '暂无符合条件的对局' }}
      </p>
    </template>
    <n-modal
      v-model:show="detailOpen"
      preset="card"
      title="对局详情"
      style="width: min(1500px, 96vw)"
      :content-style="{ padding: '0' }"
      ><MatchDetailModal :game="detail"
    /></n-modal>
  </main>
</template>
<script setup lang="ts">
import SeasonPicker from '@renderer/components/record/SeasonPicker.vue'
import {
  seasonGames,
  seasonBreakdown,
  seasonLabel,
  selectedSeasonId,
  seasonChoice
} from '@renderer/services/personalSeason'
import ClientTotals from '../components/record/ClientTotals.vue'
import HistoryAudit from '../components/record/HistoryAudit.vue'
import { computed, ref, watch, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { invoke } from '@tauri-apps/api/core'
import HistorySyncStatus from '@renderer/components/record/HistorySyncStatus.vue'
import RelationshipPanel from '@renderer/components/record/RelationshipPanel.vue'
import { defaultFriendAndDispute, type UserTag } from '@renderer/types/domain/analysis'
import { useTheme } from '@renderer/composables/useTheme'

import { NButton, NSelect, NInput, NPagination, NModal } from 'naive-ui'
import {
  usePersonalHistory,
  personalQueue,
  selectHexGames,
  summary,
  championStats,
  augmentStats,
  hexModes
} from '@renderer/services/hexaram'
import { assetPrefix } from '@renderer/services/http'
import { loadChampionNames, getChampionName } from '@renderer/services/ai/champion-names'
import { useRecordAssets } from '@renderer/composables/useRecordAssets'
import { getMayhem, type MayhemData } from '@renderer/services/mayhem'
import RecordCard from '@renderer/components/record/RecordCard.vue'
import MatchDetailModal from '@renderer/components/record/MatchDetailModal.vue'
import type { Game } from '@renderer/types/domain/match'
const { personal, syncing, recovering, canSync, sync } = usePersonalHistory()
const relations = ref(defaultFriendAndDispute()),
  { isDark } = useTheme()
let relationshipRequest = 0
const route = useRoute(),
  router = useRouter(),
  performance = computed(() => route.path === '/Performance')
const queue = computed({
  get: () => personalQueue.value,
  set: (value: number) => {
    personalQueue.value = value
  }
})
if (route.query.queue != null && hexModes.some(m => m.value === Number(route.query.queue)))
  personalQueue.value = Number(route.query.queue)
const days = ref(Number(route.query.days ?? 0)),
  recent = ref(Number(route.query.recent ?? 0)),
  champion = ref(Number(route.query.champion ?? 0)),
  minimum = ref(1),
  sort = ref('games'),
  search = ref(''),
  tab = ref('heroes'),
  page = ref(1),
  augment = ref(Number(route.query.augment ?? 0))
const expanded = ref<number[]>([])
const comparedHero = ref(0)
const comparison = computed(() =>
  comparedHero.value ? seasonBreakdown(queue.value, comparedHero.value) : []
)
const sortOptions = computed(() => {
  const items = [
    { label: '按场数', value: 'games' },
    { label: '按胜率', value: 'winRate' }
  ]
  if (tab.value === 'augments') items.push({ label: '按胜率差', value: 'delta' })
  return items
})
watch(tab, value => {
  if (value === 'heroes' && sort.value === 'delta') sort.value = 'games'
})
const namesLoaded = ref(false),
  mayhem = ref<MayhemData | null>(null)
watch(
  () => [personal.value?.account.puuid, queue.value, selectedSeasonId.value] as const,
  async ([puuid, mode, season]) => {
    const seq = ++relationshipRequest
    relations.value = defaultFriendAndDispute()
    if (!puuid || performance.value) return
    try {
      const tag = await invoke<UserTag>('get_user_tag_by_puuid', {
        puuid,
        mode,
        championId: null,
        season
      })
      if (seq === relationshipRequest) relations.value = tag.recentData.friendAndDispute
    } catch {
      /* Offline records are still available. */
    }
  },
  { immediate: true }
)
const filtered = computed(() =>
  selectHexGames(
    seasonGames.value,
    queue.value,
    0,
    days.value ? Date.now() - days.value * 86400000 : 0,
    recent.value
  )
)
const scoped = computed(() =>
  champion.value
    ? filtered.value.filter(g => g.participants[0].championId === champion.value)
    : filtered.value
)
const total = computed(() => summary(filtered.value)),
  heroes = computed(() => championStats(filtered.value))
const championOptions = computed(() => {
  void namesLoaded.value
  return [
    { label: '全部英雄', value: 0 },
    ...heroes.value.map(h => ({ label: getChampionName(h.id), value: h.id }))
  ]
})
const heroRows = computed(() => {
  void namesLoaded.value
  return heroes.value
    .filter(
      h =>
        h.games >= minimum.value &&
        (!champion.value || champion.value === h.id) &&
        getChampionName(h.id).includes(search.value)
    )
    .sort((a, b) =>
      sort.value === 'winRate' ? (b.winRate ?? -1) - (a.winRate ?? -1) : b.games - a.games
    )
})
const { augmentDetails, preload } = useRecordAssets()
const augmentName = (id: number) =>
  augmentDetails.value[id]?.name ||
  mayhem.value?.augments.find(a => a.id === id)?.name ||
  `强化 ${id}`
const augments = computed(() => augmentStats(scoped.value))
watch(augments, rows => preload([{ kind: 'perk', ids: rows.map(a => a.id) }]), { immediate: true })
const augmentRows = computed(() =>
  augments.value
    .filter(a => a.games >= minimum.value && augmentName(a.id).includes(search.value))
    .sort((a, b) =>
      sort.value === 'delta'
        ? (b.delta ?? -1) - (a.delta ?? -1)
        : sort.value === 'winRate'
          ? (b.winRate ?? -1) - (a.winRate ?? -1)
          : b.games - a.games
    )
)
const recordGames = computed(() =>
  scoped.value.filter(
    g =>
      !augment.value ||
      [
        g.participants[0].stats.playerAugment1,
        g.participants[0].stats.playerAugment2,
        g.participants[0].stats.playerAugment3,
        g.participants[0].stats.playerAugment4,
        g.participants[0].stats.playerAugment5,
        g.participants[0].stats.playerAugment6
      ].includes(augment.value)
  )
)
const pageGames = computed(() => recordGames.value.slice((page.value - 1) * 20, page.value * 20))
watch([queue, days, recent, champion, augment], () => (page.value = 1))
watch([selectedSeasonId, queue, days, recent, () => personal.value?.account.puuid], () => {
  page.value = 1
  expanded.value = []
  comparedHero.value = 0
  if (champion.value && !heroes.value.some(h => h.id === champion.value)) champion.value = 0
})
const percent = (n: number | null) => (n === null ? '—' : (n * 100).toFixed(2) + '%')
const difference = (n: number | null) =>
  n === null ? '—' : (n >= 0 ? '+' : '') + (n * 100).toFixed(2)
const rateClass = (n: number | null) => (n !== null && n >= 0.5 ? 'good' : 'bad')
const detail = ref<Game | null>(null),
  detailOpen = computed({
    get: () => !!detail.value,
    set: (v: boolean) => {
      if (!v) detail.value = null
    }
  })
function showHero(id: number) {
  champion.value = id
  augment.value = 0
  router.push({
    path: '/MyRecords',
    query: {
      champion: champion.value,
      augment: augment.value,
      queue: queue.value,
      season: String(seasonChoice.value),
      days: days.value,
      recent: recent.value
    }
  })
}
function showAugment(id: number) {
  augment.value = id
  router.push({
    path: '/MyRecords',
    query: {
      champion: champion.value,
      augment: augment.value,
      queue: queue.value,
      season: String(seasonChoice.value),
      days: days.value,
      recent: recent.value
    }
  })
}
onMounted(async () => {
  await loadChampionNames()
  namesLoaded.value = true
  try {
    mayhem.value = await getMayhem()
  } catch {
    /* Local stats remain usable without OP.GG. */
  }
})
</script>
<style scoped>
.relations {
  margin: 16px 0;
  padding: 14px;
  border-radius: 10px;
  background: var(--bg-elevated);
}
.relations summary {
  cursor: pointer;
}
.relations-grid {
  display: flex;
  gap: 24px;
  padding-top: 15px;
}
.personal-page {
  container: performance / inline-size;
  padding: 24px;
  max-width: 1600px;
  margin: auto;
}
.personal-header {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 18px;
}
.personal-header .sync-status {
  margin: 0 0 0 auto;
  max-width: 52%;
  text-align: right;
}
.personal-header :deep(.status-line) {
  justify-content: flex-end;
}
.archive-info,
.archive-info :deep(.audit-entry) {
  display: flex;
  gap: 6px 14px;
  align-items: center;
  flex-wrap: wrap;
}
.archive-info {
  justify-content: space-between;
  margin: 12px 0;
}
.archive-info :deep(p) {
  margin: 0;
}
.identity {
  display: flex;
  gap: 12px;
  align-items: center;
}
.identity > img {
  width: 58px;
  height: 58px;
  border-radius: 50%;
}
h1 {
  font-size: 23px;
  margin: 0 0 5px;
}
.notice {
  color: var(--text-secondary);
  line-height: 1.7;
  font-size: 12px;
}
.filters {
  display: flex;
  gap: 10px;
  margin: 14px 0;
  flex-wrap: wrap;
}
.filters > .n-select,
.filters > .n-input {
  width: 170px;
}
.main-filters {
  align-items: center;
}
.stat-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 14px;
}
.stat-grid article,
.augment-card,
.table-wrap {
  background: var(--bg-elevated);
  border: 1px solid var(--border-color);
  border-radius: 10px;
  padding: 20px;
}
.stat-grid article {
  padding: 14px 18px;
}
.stat-grid strong {
  display: block;
  font-size: 28px;
  color: color-mix(in srgb, var(--semantic-win) 60%, var(--text-primary));
  margin: 4px 0;
}
.stat-grid small,
.stat-grid span {
  color: var(--text-secondary);
}
.table-wrap {
  overflow-x: auto;
}
.hero-actions {
  display: flex;
  gap: 8px;
}
.comparison-row td,
.comparison-caption td {
  padding-block: 9px;
  background: var(--surface-sunken);
  font-variant-numeric: tabular-nums;
}
.comparison-caption td,
.comparison-row td:last-child {
  font-size: 12px;
  color: var(--text-secondary);
}
.comparison-row.is-selected td {
  background: color-mix(in srgb, var(--primary-color, #78dfbf) 9%, transparent);
}
.comparison-row td:first-child {
  padding-left: 32px;
  font-weight: 600;
}
table {
  width: 100%;
  min-width: 650px;
  border-collapse: collapse;
  text-align: left;
}
td,
th {
  padding: 14px;
  border-bottom: 1px solid var(--border-color);
}
td img {
  width: 40px;
  height: 40px;
  vertical-align: middle;
  margin-right: 12px;
  border-radius: 6px;
}
.good {
  color: #87dcb8;
}
.bad {
  color: #ed8f99;
}
.augment-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
  gap: 16px;
}
.augment-card header {
  display: flex;
  align-items: center;
  gap: 12px;
}
.augment-card header img {
  width: 48px;
  height: 48px;
}
.augment-card h3 {
  margin: 0 0 6px;
}
.augment-card small {
  color: var(--text-secondary);
}
.augment-numbers {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 18px;
}
.augment-numbers strong {
  font-size: 30px;
}
.used-heroes {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 18px 0;
}
.used-heroes button {
  display: flex;
  align-items: center;
  gap: 6px;
  color: inherit;
  background: var(--surface-sunken);
  border: 0;
  padding: 6px;
  border-radius: 6px;
  cursor: pointer;
}
.used-heroes img {
  width: 30px;
  height: 30px;
}
.used-heroes small {
  display: block;
}
.records {
  display: grid;
  gap: 10px;
  margin-bottom: 18px;
}
.empty {
  padding: 40px;
  text-align: center;
  color: var(--text-secondary);
}
@media (max-width: 900px) {
  .stat-grid {
    grid-template-columns: repeat(2, 1fr);
  }
  .personal-page {
    padding: 16px;
  }
}
</style>
