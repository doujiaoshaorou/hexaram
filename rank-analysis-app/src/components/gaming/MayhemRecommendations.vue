<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { assetPrefix } from '@renderer/services/http'
import { augmentTier } from '@renderer/services/mayhem'
import { winPercent } from '@renderer/services/mayhemBoard'
import { useMayhemAugments } from '@renderer/composables/useMayhemAugments'
import { openUrl } from '@tauri-apps/plugin-opener'

const props = defineProps<{ championId: number; detailed?: boolean }>()
const { rows, combined, loading, refresh, key } = useMayhemAugments(() => props.championId)
const expanded = ref(false),
  keyword = ref(''),
  filter = ref(0),
  sort = ref('tier'),
  limit = ref(12)
const detailed = computed(() => props.detailed || expanded.value)
const labels: Record<number, string> = { 0: '全部', 1: '白银', 2: '白银', 4: '黄金', 8: '棱彩' }
const plain = (s: string) =>
  s
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .trim()
const visible = computed(() => {
  const search = keyword.value.trim().toLowerCase()
  return rows.value
    .filter(
      a =>
        (filter.value === 0 || labels[a.rarity] === labels[filter.value]) &&
        (!search ||
          a.name.toLowerCase().includes(search) ||
          plain(a.desc).toLowerCase().includes(search) ||
          String(a.id) === search)
    )
    .sort((a, b) => {
      if (sort.value === 'wins') {
        const d = (b.winRate ?? -1) - (a.winRate ?? -1)
        if (d) return d
      }
      if (sort.value === 'games' || (!combined.value.rated && combined.value.rates)) {
        const d = (b.games ?? 0) - (a.games ?? 0)
        if (d) return d
      }
      return (
        (a.tier ?? 6) - (b.tier ?? 6) ||
        (b.popular ?? 0) - (a.popular ?? 0) ||
        (b.performance ?? 0) - (a.performance ?? 0) ||
        (b.games ?? 0) - (a.games ?? 0) ||
        a.id - b.id
      )
    })
})
const showing = computed(() => visible.value.slice(0, detailed.value ? limit.value : 9))
const statsCount = computed(() => rows.value.filter(row => row.winRate != null).length)
watch([filter, keyword, sort], () => {
  limit.value = 12
})
watch(
  () => props.championId,
  () => {
    filter.value = 0
    keyword.value = ''
    expanded.value = false
    sort.value = 'tier'
    limit.value = 12
  }
)
const message = computed(() => {
  const { rated, rates, mismatch } = combined.value
  if (mismatch) return '两站版本不同，只展示 ' + (rated ? 'OP.GG' : '乱斗网') + ' 的数据'
  if (loading.value) return rows.value.length ? '正在补充强化数据…' : '正在获取推荐…'
  if (!rated && !rates)
    return rows.value.length ? '英雄专页暂不可用，仅显示总榜关联项' : '该英雄暂无强化推荐数据'
  if (!rated) return 'OP.GG 专页暂不可用，按乱斗网场数推荐'
  if (!rates) return '乱斗网暂不可用，仅显示 OP.GG 评级'
  return ''
})
function openPage(site: 'opgg' | 'luandou') {
  if (!/^[a-z0-9-]{1,40}$/.test(key.value)) return
  void openUrl(
    site === 'opgg'
      ? 'https://op.gg/zh-cn/lol/modes/aram-mayhem/' + key.value + '/augments'
      : 'https://luandouwang.com/champions/' + key.value
  )
}
</script>
<template>
  <section class="mayhem-panel">
    <header>
      <strong
        >海克斯强化推荐 <small v-if="rows.length">{{ rows.length }} 个</small></strong
      >
      <div class="controls">
        <button
          v-if="!props.detailed && rows.length"
          type="button"
          class="expand"
          @click="expanded = !expanded"
        >
          {{ expanded ? '收起' : '查看全部' }}
        </button>
        <button v-if="!loading && championId" type="button" @click="refresh(true)">
          {{ message ? '重试' : '刷新' }}
        </button>
      </div>
    </header>
    <p v-if="!championId">选定英雄后显示对应强化推荐</p>
    <template v-else>
      <div class="sources">
        <button
          v-if="combined.rated || (!combined.rates && combined.patch)"
          type="button"
          @click="openPage('opgg')"
        >
          OP.GG {{ combined.patch }} · {{ combined.rated ? '评级' : '总榜'
          }}{{ combined.rated?.stale ? ' · 过期缓存' : '' }} ↗
        </button>
        <button v-if="combined.rates" type="button" @click="openPage('luandou')">
          乱斗网 {{ combined.rates.patch }} · {{ statsCount }} 项胜率{{
            combined.rates.stale ? ' · 过期缓存' : ''
          }}
          ↗
        </button>
      </div>
      <p v-if="message" role="status">{{ message }}</p>
      <div v-if="detailed && rows.length" class="augment-filters">
        <div role="group" aria-label="强化稀有度">
          <button
            v-for="r in [0, 1, 4, 8]"
            :key="r"
            type="button"
            :aria-pressed="filter === r"
            @click="filter = r"
          >
            {{ labels[r] }}
          </button>
        </div>
        <input
          v-model="keyword"
          type="search"
          aria-label="搜索强化名称或效果"
          placeholder="搜索名称或效果"
        />
        <select v-model="sort" aria-label="强化排序">
          <option value="tier">推荐顺序</option>
          <option value="wins" :disabled="!statsCount">胜率优先</option>
          <option value="games" :disabled="!statsCount">场数优先</option>
        </select>
      </div>
      <div v-if="showing.length" class="augment-strip" :class="{ 'augment-list': detailed }">
        <article v-for="a in showing" :key="a.id" :title="plain(a.desc)">
          <img loading="lazy" :src="assetPrefix + '/perk/' + a.id" :alt="a.name" />
          <div class="copy">
            <div class="aug-title">
              <b>{{ a.name }}</b>
              <span v-if="a.tier !== undefined && a.tier < 5" class="grade" :data-tier="a.tier">{{
                augmentTier(a.tier)
              }}</span>
              <small v-if="labels[a.rarity] && a.rarity" :data-rarity="a.rarity">{{
                labels[a.rarity]
              }}</small>
            </div>
            <p v-if="detailed" class="augment-description">{{ plain(a.desc) || '暂无强化说明' }}</p>
            <small v-if="!detailed && a.winRate != null"
              >胜率 {{ winPercent(a.winRate) }} · {{ a.games?.toLocaleString('zh-CN') }} 场</small
            >
          </div>
          <div v-if="detailed" class="results">
            <b v-if="a.winRate != null">{{ winPercent(a.winRate) }}</b>
            <small>{{ a.games ? a.games.toLocaleString('zh-CN') + ' 场' : '暂无胜率' }}</small>
          </div>
        </article>
      </div>
      <p v-else-if="rows.length">没有符合筛选条件的强化</p>
      <button
        v-if="detailed && visible.length > limit"
        class="show-more"
        type="button"
        @click="limit += 24"
      >
        显示更多 · {{ limit }} / {{ visible.length }}
      </button>
      <small v-if="detailed && rows.length" class="explanation"
        >评级与胜率来自公开榜单。胜率受阵容和选择时机影响，建议结合样本场数判断。</small
      >
    </template>
  </section>
</template>
<style scoped>
.mayhem-panel {
  color: var(--text-primary);
  min-width: 0;
  padding: 15px;
  background: var(--bg-elevated);
  border: 1px solid var(--glass-border);
  border-radius: 12px;
  margin-bottom: 12px;
  container-type: inline-size;
}
header,
.controls,
.sources,
.aug-title,
.augment-filters,
.augment-filters > div {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
header {
  justify-content: space-between;
}
header strong,
.copy b {
  font-size: 14px;
}
.sources {
  gap: 6px 14px;
  margin-top: 5px;
}
small,
button,
p,
.results {
  font-size: 12px;
  color: var(--text-secondary);
}
small {
  font-weight: 400;
}
button {
  border: none;
  background: none;
  cursor: pointer;
  padding: 0;
  font-family: inherit;
}
button:hover,
.expand,
.show-more {
  color: var(--semantic-win-bright);
}
.augment-filters {
  gap: 10px;
  margin-top: 14px;
}
.augment-filters > div {
  gap: 1px;
  border-radius: 8px;
  padding: 3px;
  background: var(--surface-sunken);
}
.augment-filters button {
  padding: 5px 9px;
  border-radius: 6px;
}
.augment-filters button[aria-pressed='true'] {
  color: var(--semantic-win-bright);
  background: color-mix(in srgb, var(--semantic-win) 18%, transparent);
}
.augment-filters input,
.augment-filters select {
  min-width: 94px;
  border-radius: 7px;
  font: inherit;
  font-size: 12px;
  height: 32px;
  padding: 0 8px;
  color: var(--text-primary);
  background: var(--bg-surface);
  border: 1px solid var(--glass-border);
}
.augment-filters input {
  flex: 1;
}
select option {
  background: var(--bg-surface);
}
.augment-strip {
  margin-top: 12px;
  display: flex;
  gap: 7px;
  overflow-x: auto;
  padding-bottom: 4px;
}
.augment-strip article {
  flex-shrink: 0;
  display: flex;
  gap: 9px;
  align-items: center;
  background: var(--surface-sunken);
  border-radius: 8px;
  padding: 10px;
}
.augment-strip img {
  height: 36px;
  width: 36px;
  object-fit: contain;
  background: #202833; /* theme-fixed: client pictograms use white with transparent edges */
  border-radius: 8px;
  padding: 2px;
  box-sizing: border-box;
}
.augment-list {
  flex-direction: column;
  overflow: visible;
}
.augment-list article {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr) 88px;
  align-items: start;
  padding: 12px;
}
.augment-list img {
  height: 40px;
  width: 40px;
}
.aug-title {
  gap: 6px;
}
.grade {
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 700;
  border: 1px solid currentColor;
  border-radius: 5px;
  line-height: 16px;
  padding: 0 4px;
}
.grade[data-tier='0'],
[data-rarity='4'] {
  color: var(--accent-gold);
}
.grade[data-tier='1'] {
  color: var(--semantic-win-bright);
}
[data-rarity='8'] {
  color: var(--accent-blue);
}
.augment-description {
  white-space: pre-line;
  margin: 5px 0 0;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.results {
  display: grid;
  gap: 4px;
  align-self: center;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.results b {
  font-size: 15px;
  color: var(--text-primary);
}
.results small {
  font-size: 11px;
}
.show-more {
  display: block;
  margin: 10px auto;
  padding: 6px;
}
.explanation {
  display: block;
  line-height: 1.6;
  margin-top: 10px;
}
@container (max-width:440px) {
  .augment-list article {
    grid-template-columns: 32px minmax(0, 1fr);
    padding: 9px;
  }
  .augment-list img {
    height: 32px;
    width: 32px;
  }
  .results {
    grid-column: 2;
    display: flex;
    align-items: center;
    gap: 10px;
  }
}
</style>
