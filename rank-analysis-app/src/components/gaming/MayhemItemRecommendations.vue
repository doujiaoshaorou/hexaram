<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { openUrl } from '@tauri-apps/plugin-opener'
import { assetPrefix } from '@renderer/services/http'
import { mayhemData } from '@renderer/services/mayhem'
import { getMayhemItems, type MayhemItemBuild } from '@renderer/services/mayhemItems'

const props = defineProps<{ championId: number }>()
const build = ref<MayhemItemBuild | null>(null)
const loading = ref(false),
  error = ref('')
let request = 0
async function load() {
  const id = props.championId,
    token = ++request
  build.value = null
  error.value = ''
  if (!id) {
    loading.value = false
    return
  }
  loading.value = true
  try {
    const data = await getMayhemItems(id)
    if (token === request) build.value = data
  } catch {
    if (token === request) error.value = '暂时无法加载装备推荐，请重试'
  } finally {
    if (token === request) loading.value = false
  }
}
watch(
  () => [props.championId, mayhemData.value?.fetchedAt],
  () => void load(),
  { immediate: true }
)
onUnmounted(() => {
  request++
})
const recommendations = computed(() => {
  const seen = new Set<number>()
  // A build combination's win rate cannot be assigned to its individual items.
  return (build.value?.groups.find(group => group.key === 'items')?.rows || []).filter(row => {
    if (row.items.length !== 1 || seen.has(row.items[0].id)) return false
    seen.add(row.items[0].id)
    return true
  })
})
const percent = (v: number | null) => (v === null ? '暂无数据' : `${(v * 100).toFixed(2)}%`)
const sample = (n: number | null) => (n === null ? '样本未知' : `${n.toLocaleString('zh-CN')} 场`)
async function openSource() {
  if (build.value) await openUrl(build.value.source)
}
</script>

<template>
  <section class="item-panel">
    <header>
      <strong>装备推荐</strong>
      <button v-if="build" type="button" class="item-source" @click="openSource">
        OP.GG · {{ build.patch || '版本未知' }}{{ build.stale ? ' · 过期缓存' : '' }} ↗
      </button>
    </header>
    <p v-if="!championId">选定英雄后自动显示对应装备推荐</p>
    <p v-else-if="loading" role="status">正在获取装备推荐…</p>
    <p v-else-if="error" role="alert">
      {{ error }} <button type="button" @click="load">重试</button>
    </p>
    <div v-else-if="build" class="item-strip" aria-label="装备胜率">
      <article
        v-for="row in recommendations"
        :key="row.items[0].id"
        class="item-card"
        :title="row.items[0].name || `装备 ${row.items[0].id}`"
      >
        <img
          :src="assetPrefix + '/item/' + row.items[0].id"
          :alt="row.items[0].name || `装备 ${row.items[0].id}`"
        />
        <div>
          <strong class="item-winrate">{{ percent(row.winRate) }}</strong
          ><small>{{ sample(row.play) }}</small>
        </div>
      </article>
      <p v-if="!recommendations.length">该英雄暂无单件装备推荐数据</p>
    </div>
  </section>
</template>

<style scoped>
.item-panel {
  min-width: 0;
  margin-bottom: 12px;
  padding: 16px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-color);
  border-radius: 10px;
}
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}
.item-source {
  padding: 0;
  border: 0;
  color: var(--text-secondary);
  background: transparent;
  font-size: 12px;
  cursor: pointer;
}
.item-strip {
  display: flex;
  gap: 10px;
  max-width: 100%;
  overflow-x: auto;
  padding-bottom: 4px;
}
.item-card {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 8px;
  min-width: 112px;
  padding: 10px;
  background: var(--surface-sunken);
  border-radius: 8px;
}
.item-card img {
  width: 36px;
  height: 36px;
  border-radius: 5px;
}
.item-winrate {
  color: var(--accent-sky, #72b7ff);
  font-size: 14px;
  font-variant-numeric: tabular-nums;
}
.item-card small {
  display: block;
  margin-top: 4px;
  color: var(--text-secondary);
  font-size: 11px;
}
</style>
