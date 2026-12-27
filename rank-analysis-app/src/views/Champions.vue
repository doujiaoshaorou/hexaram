<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { NButton, NInput, NIcon } from 'naive-ui'
import { SearchOutline, RefreshOutline } from '@vicons/ionicons5'
import { getMayhem, mayhemData, mayhemError } from '@renderer/services/mayhem'
import { loadChampionNames } from '@renderer/services/ai/champion-names'
import { assetPrefix } from '@renderer/services/http'
import { getRates, publicRates, type Provider } from '@renderer/services/mayhemStats'
import { groupHeroes } from '@renderer/services/mayhemGuide'
import { heroes, winPercent } from '@renderer/services/mayhemBoard'
import MayhemChampionDrawer from '@renderer/components/champions/MayhemChampionDrawer.vue'

const keyword = ref(''),
  level = ref('all'),
  preferred = ref<Provider | null>(null)
const loading = ref(false),
  selected = ref(0),
  failed = ref(new Set<number>()),
  scroller = ref<HTMLElement>()
const hasOp = computed(() => !!mayhemData.value?.champions?.length)
const hasRates = computed(() => !!publicRates.value?.rows?.length)
const source = computed<Provider>(() =>
  hasRates.value && (!hasOp.value || preferred.value === 'luandou') ? 'luandou' : 'opgg'
)
const isOp = computed(() => source.value === 'opgg')
const snapshot = computed(() => (isOp.value ? mayhemData.value : publicRates.value))
const groups = computed(() => groupHeroes(heroes.value, source.value))
const total = computed(() => groups.value.reduce((sum, g) => sum + g.members.length, 0))
const shown = computed(() => {
  const term = keyword.value.trim().toLowerCase()
  return groups.value
    .filter(g => level.value === 'all' || g.label === level.value)
    .map(g => ({
      ...g,
      members: term ? g.members.filter(h => h.search.includes(term)) : g.members
    }))
    .filter(g => g.members.length)
})
const count = computed(() => shown.value.reduce((sum, g) => sum + g.members.length, 0))
function choose(p: Provider) {
  preferred.value = p
  level.value = 'all'
}
function clearFilters() {
  keyword.value = ''
  level.value = 'all'
}
watch(groups, next => {
  if (!next.some(group => group.label === level.value)) level.value = 'all'
})
watch([source, level, keyword], () => {
  if (scroller.value) scroller.value.scrollTop = 0
})
async function refresh(force = false) {
  if (loading.value) return
  loading.value = true
  if (force) failed.value.clear()
  try {
    await Promise.allSettled([loadChampionNames(), getMayhem(force), getRates(force)])
  } finally {
    loading.value = false
  }
}
onMounted(() => refresh())
</script>
<template>
  <div class="champions-page">
    <header class="champions-header">
      <div>
        <h1>海克斯英雄强度</h1>
        <div class="meta">
          {{ isOp ? 'OP.GG' : '乱斗网' }} · {{ snapshot?.patch || '数据未就绪' }}
          <span v-if="snapshot?.stale" class="stale"> · 过期缓存</span> ·
          {{ isOp ? '同级按排名排列' : '同档按公开胜率排列' }}
        </div>
      </div>
      <div class="tools">
        <n-input
          v-model:value="keyword"
          clearable
          class="search"
          placeholder="搜索英雄名、称号或别名"
          :input-props="{ 'aria-label': '搜索英雄名、称号或别名' }"
        >
          <template #prefix
            ><n-icon><SearchOutline /></n-icon
          ></template>
        </n-input>
        <n-button class="refresh-board" :loading="loading" @click="refresh(true)"
          ><template #icon
            ><n-icon><RefreshOutline /></n-icon></template
          >刷新</n-button
        >
      </div>
    </header>
    <div class="toolbar">
      <div class="source-switch" role="group" aria-label="英雄榜来源">
        <button
          type="button"
          data-source="opgg"
          :disabled="!hasOp"
          :aria-pressed="isOp"
          @click="choose('opgg')"
        >
          T 级榜
        </button>
        <button
          type="button"
          data-source="luandou"
          :disabled="!hasRates"
          :aria-pressed="!isOp"
          @click="choose('luandou')"
        >
          胜率榜
        </button>
      </div>
      <div v-if="groups.length" class="tier-options" role="group" aria-label="按英雄等级筛选">
        <button
          type="button"
          data-filter="all"
          :aria-pressed="level === 'all'"
          @click="level = 'all'"
        >
          全部 <small>{{ total }}</small>
        </button>
        <span v-if="isOp && groups[0].label !== 'T0'" class="no-t0" title="此版本榜单没有 T0 英雄"
          >T0 本期暂无</span
        >
        <button
          v-for="g in groups"
          :key="g.label"
          type="button"
          :data-filter="g.label"
          :data-level="g.level"
          :aria-pressed="g.label === level"
          @click="level = g.label === level ? 'all' : g.label"
        >
          {{ g.label }} <small>{{ g.members.length }}</small>
        </button>
      </div>
      <span class="meta board-count" role="status">{{
        keyword.trim() || level !== 'all' ? count + ' 位英雄' : '点击头像查看出装与强化'
      }}</span>
    </div>
    <div v-if="mayhemError || (!loading && !hasRates && hasOp)" class="stale notice" role="status">
      {{ mayhemError || '乱斗网暂不可用，仍可查看 T 级榜。' }}
    </div>
    <div v-if="!groups.length" class="empty" role="status">
      {{ loading ? '正在加载英雄榜…' : '暂无英雄榜数据，可点击刷新重试。' }}
    </div>
    <div v-else-if="!shown.length" class="empty">
      没有匹配的英雄
      <n-button size="small" @click="clearFilters">清除筛选</n-button>
    </div>
    <div v-else ref="scroller" class="tier-board" :class="{ 'has-rates': !isOp }">
      <section
        v-for="g in shown"
        :key="g.label"
        class="tier-group"
        :data-level="g.level"
        :data-tier="g.label"
        :aria-label="g.label + ' · ' + g.members.length + ' 位英雄'"
      >
        <div class="tier-stripe">
          <div>
            <h2>{{ g.label }}</h2>
            <small>{{ g.members.length }} 位</small>
          </div>
        </div>
        <div class="tier-grid">
          <button
            v-for="h in g.members"
            :key="h.id"
            class="hero-tile"
            :data-id="h.id"
            type="button"
            :title="
              [h.title, h.name, g.label, '第 ' + (isOp ? h.rank : h.rate?.rank) + ' 名']
                .filter(Boolean)
                .join(' · ')
            "
            :aria-label="h.name + ' ' + h.title + ' ' + g.label + '，查看装备和海克斯推荐'"
            @click="selected = h.id"
          >
            <img
              v-if="!failed.has(h.id)"
              :src="assetPrefix + '/champion/' + h.id"
              alt=""
              loading="lazy"
              decoding="async"
              @error="failed.add(h.id)"
            />
            <span v-else class="portrait-fallback">{{ h.name.slice(0, 1) }}</span>
            <span class="tile-name">{{ h.name }}</span>
            <span v-if="!isOp && h.rate" class="tile-rate">{{ winPercent(h.rate.winRate) }}</span>
          </button>
        </div>
      </section>
    </div>
    <MayhemChampionDrawer v-if="selected" :champion-id="selected" @close="selected = 0" />
  </div>
</template>
<style scoped>
.champions-page {
  margin: auto;
  box-sizing: border-box;
  width: 100%;
  max-width: 1640px;
  min-height: 0;
  height: 100%;
  padding: 20px 22px 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  container-type: inline-size;
}
.champions-header,
.toolbar,
.tools,
.tier-options,
.source-switch,
.empty {
  display: flex;
  align-items: center;
}
.champions-header,
.toolbar {
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  flex: none;
}
.champions-header {
  margin-bottom: 15px;
}
h1 {
  margin: 0 0 3px;
  color: var(--text-primary);
  font-size: 22px;
  line-height: 1.35;
}
.tools {
  gap: 10px;
}
.search {
  width: 256px;
  max-width: 100%;
}
.toolbar {
  margin-bottom: 13px;
  justify-content: flex-start;
  gap: 10px 16px;
}
.source-switch {
  gap: 2px;
  background: var(--surface-sunken);
  border: 1px solid var(--glass-border);
  border-radius: 9px;
  padding: 3px;
}
.meta,
.stale,
.no-t0,
.tier-stripe small {
  font-size: 12px;
  color: var(--text-secondary);
}
.board-count {
  margin-left: auto;
}
.no-t0 {
  font-size: 11px;
  padding: 0 6px;
  white-space: nowrap;
}
.stale {
  color: var(--semantic-warn);
}
.notice {
  margin-bottom: 10px;
}
.tier-options {
  gap: 4px;
  flex-wrap: wrap;
}
button {
  font: inherit;
  border: 0;
  color: var(--text-secondary);
  background: transparent;
  cursor: pointer;
  padding: 0;
}
button:disabled {
  opacity: 0.45;
  cursor: default;
}
button:focus-visible {
  outline: 2px solid var(--semantic-win-bright);
  outline-offset: 1px;
}
.toolbar button {
  font-size: 13px;
  line-height: 25px;
  border-radius: 6px;
  padding: 0 11px;
  font-weight: 600;
}
.toolbar button:not(:disabled):hover {
  background: var(--glass-bg-mid);
}
.source-switch button[aria-pressed='true'] {
  color: var(--semantic-win-bright);
  background: color-mix(in srgb, var(--semantic-win) 19%, transparent);
}
.tier-options button {
  color: var(--tier, var(--text-primary));
  padding: 1px 9px;
}
.tier-options button[aria-pressed='true'] {
  background: color-mix(in srgb, var(--tier, var(--text-primary)) 11%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tier, var(--text-primary)) 21%, transparent);
}
.tier-options small {
  font-size: 11px;
  color: var(--text-secondary);
  font-weight: 500;
  margin-left: 2px;
}
.empty {
  justify-content: center;
  gap: 14px;
  color: var(--text-secondary);
  flex: 1;
}
[data-level='0'] {
  --tier: var(--accent-gold);
}
[data-level='1'] {
  --tier: var(--semantic-win-bright);
}
[data-level='2'] {
  --tier: var(--accent-blue);
}
[data-level='3'] {
  --tier: color-mix(in srgb, var(--accent-blue) 45%, var(--semantic-loss-bright));
}
[data-level='4'] {
  --tier: color-mix(in srgb, var(--semantic-warn) 55%, var(--semantic-loss-bright));
}
[data-level='5'] {
  --tier: var(--text-secondary);
}
.tier-board {
  flex: 1;
  min-height: 0;
  overflow: auto;
  scrollbar-gutter: stable;
  overscroll-behavior: contain;
  padding: 1px 5px 18px 0;
}
.tier-group {
  display: grid;
  grid-template-columns: 74px minmax(0, 1fr);
  margin-bottom: 10px;
  background: var(--surface-card);
  border: 1px solid var(--glass-border);
  border-radius: 12px;
}
.tier-stripe {
  border-radius: 11px 0 0 11px;
  text-align: center;
  box-shadow: inset 3px 0 var(--tier);
  color: var(--tier);
  background: linear-gradient(
    100deg,
    color-mix(in srgb, var(--tier) 16%, transparent),
    color-mix(in srgb, var(--tier) 5%, transparent)
  );
}
.tier-stripe > div {
  position: sticky;
  top: 0;
  padding: 20px 0 14px;
}
.tier-stripe h2 {
  font-size: 24px;
  font-weight: 750;
  letter-spacing: -0.6px;
  margin: 0;
  line-height: 1.12;
}
.tier-stripe small {
  display: block;
  margin-top: 4px;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.tier-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(60px, 1fr));
  padding: 10px 12px;
  gap: 5px 1px;
}
.hero-tile {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  min-width: 0;
  padding: 4px 1px;
  border-radius: 8px;
  transition: background 0.14s;
}
.hero-tile img,
.portrait-fallback {
  display: grid;
  place-items: center;
  border-radius: 9px;
  background: var(--surface-sunken);
  height: 46px;
  width: 46px;
  object-fit: cover;
  box-shadow: 0 0 0 1px var(--glass-border);
  transition:
    box-shadow 0.15s,
    transform 0.15s;
}
.portrait-fallback {
  font-size: 20px;
  font-weight: 700;
  color: var(--tier);
}
.hero-tile:is(:hover, :focus-visible) {
  background: color-mix(in srgb, var(--tier) 9%, transparent);
  color: var(--text-primary);
}
.hero-tile:is(:hover, :focus-visible) img {
  box-shadow: 0 0 0 2px var(--tier);
  transform: translateY(-1px);
}
.tile-name {
  font-size: 12px;
  line-height: 16px;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-primary);
}
.tile-rate {
  font-size: 11px;
  line-height: 13px;
  font-variant-numeric: tabular-nums;
  color: var(--tier);
}
@container (max-width:875px) {
  .board-count {
    display: none;
  }
  .tier-grid {
    padding: 8px;
    grid-template-columns: repeat(auto-fill, minmax(54px, 1fr));
  }
  .tier-group {
    grid-template-columns: 60px minmax(0, 1fr);
  }
  .hero-tile img,
  .portrait-fallback {
    height: 42px;
    width: 42px;
  }
  .tier-options button {
    padding: 1px 6px;
  }
}
@container (max-width:615px) {
  .tools,
  .search {
    flex: 1;
  }
  .tools {
    min-width: min(100%, 270px);
  }
  .toolbar {
    column-gap: 8px;
  }
  .tier-options {
    gap: 2px;
  }
  .tier-options small {
    display: none;
  }
  .no-t0 {
    font-size: 10px;
    padding: 0 3px;
  }
  .tier-group {
    grid-template-columns: 46px minmax(0, 1fr);
  }
  .tier-stripe h2 {
    font-size: 20px;
  }
}
</style>
