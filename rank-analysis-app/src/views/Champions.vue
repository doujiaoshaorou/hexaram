<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { NButton, NInput, NDrawer, NDrawerContent } from 'naive-ui'
import { getMayhem, mayhemData, mayhemError } from '@renderer/services/mayhem'
import { loadChampionNames, championOptions } from '@renderer/services/ai/champion-names'
import ChampionTierTable from '@renderer/components/champions/ChampionTierTable.vue'
import MayhemRecommendations from '@renderer/components/gaming/MayhemRecommendations.vue'
import type { TierRow } from '@renderer/components/champions/championTier'

const loading = ref(false)
const keyword = ref('')
const selected = ref<TierRow | null>(null)
const champions = computed(() =>
  (mayhemData.value?.champions ?? [])
    .map(c => {
      const option = championOptions.value[c.champion_id]
      const title = option?.label || c.name
      const name = option?.realName || c.name || title || `英雄${c.champion_id}`
      const display = title && name !== title ? `${title} · ${name}` : name
      return {
        championId: c.champion_id,
        name: display,
        rank: c.rank,
        tier: c.tier,
        search: [display, c.name, option?.nickname, c.key].join(' ').toLowerCase(),
        position: '',
        winRate: 0,
        pickRate: 0,
        banRate: 0,
        trend: { dir: 'none' as const, delta: 0 }
      }
    })
    .sort((a, b) => a.rank - b.rank)
)
const rows = computed(() => {
  const query = keyword.value.trim().toLowerCase()
  return query ? champions.value.filter(c => c.search.includes(query)) : champions.value
})

async function refresh(force = false) {
  if (loading.value) return
  loading.value = true
  try {
    await Promise.all([loadChampionNames(), getMayhem(force)])
  } catch {
    // The shared service keeps the last usable snapshot and reports the failure.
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
        <h1 class="champions-title">海克斯英雄强度</h1>
        <span class="champions-meta">
          OP.GG 海克斯大乱斗 · {{ mayhemData?.patch || '数据未就绪' }}
          <span v-if="mayhemData?.stale" class="toolbar-stale"> · 数据滞后</span>
          · 榜单评级不代表个人胜率
        </span>
      </div>
      <n-button :loading="loading" @click="refresh(true)">刷新</n-button>
    </header>
    <div class="champions-toolbar">
      <n-input v-model:value="keyword" clearable placeholder="搜索英雄名、称号或别名" />
      <span v-if="champions.length" class="champions-meta"
        >{{ rows.length }} / {{ champions.length }} 位英雄</span
      >
    </div>
    <div v-if="mayhemError" class="toolbar-stale" role="status">{{ mayhemError }}</div>
    <div v-if="!loading && !champions.length" class="champions-empty">
      暂无英雄榜数据，可点击刷新重试。
    </div>
    <ChampionTierTable
      v-else
      :rows="rows"
      :loading="loading && !champions.length"
      :tiers-only="true"
      @select="selected = $event"
    />
    <n-drawer
      :show="!!selected"
      :width="640"
      @update:show="
        v => {
          if (!v) selected = null
        }
      "
    >
      <n-drawer-content :title="selected?.name" closable>
        <MayhemRecommendations v-if="selected" detailed :champion-id="selected.championId" />
      </n-drawer-content>
    </n-drawer>
  </div>
</template>
<style scoped>
.champions-page {
  padding: var(--space-20) var(--space-24) 0;
  height: 100%;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  /* 宽屏下不无限拉伸：列间距过大时一行数字对不上英雄 */
  max-width: 1180px;
  margin: 0 auto;
  width: 100%;
}

.champions-header {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--space-12);
  margin-bottom: var(--space-16);
  flex: none;
}

.champions-heading {
  display: flex;
  align-items: baseline;
  gap: var(--space-12);
}

.champions-title {
  margin: 0;
  font-size: var(--font-size-2xl);
  font-weight: 700;
  letter-spacing: 0.01em;
  color: var(--text-primary);
}

.champions-meta {
  color: var(--text-tertiary);
  font-size: var(--font-size-sm);
}

.toolbar-stale {
  color: var(--semantic-loss);
}

.champions-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-12);
  margin-bottom: var(--space-16);
  flex-wrap: wrap;
  flex: none;
}

.champions-toolbar .n-input {
  flex: 1;
  min-width: 180px;
  max-width: 340px;
}
.champions-empty {
  padding: var(--space-28);
  text-align: center;
  color: var(--text-secondary);
}
</style>
