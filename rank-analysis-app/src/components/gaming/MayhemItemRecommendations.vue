<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { openUrl } from '@tauri-apps/plugin-opener'
import { assetPrefix } from '@renderer/services/http'
import { mayhemData } from '@renderer/services/mayhem'
import { getMayhemItems, type MayhemItemBuild } from '@renderer/services/mayhemItems'

const props = defineProps<{ championId: number; detailed?: boolean }>()
const expanded = ref(false)
const build = ref<MayhemItemBuild | null>(null)
const loading = ref(false),
  error = ref('')
let request = 0
async function load(force = false) {
  const id = props.championId,
    token = ++request
  if (build.value?.championId !== id) build.value = null
  error.value = ''
  expanded.value = false
  if (!id) {
    loading.value = false
    return
  }
  loading.value = true
  try {
    const data = await getMayhemItems(id, force)
    if (token === request) build.value = data
  } catch {
    if (token === request) {
      if (build.value) build.value = { ...build.value, stale: true }
      else error.value = '暂时无法加载装备推荐，请重试'
    }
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
const differentPatch = computed(
  () => !!build.value && !!mayhemData.value?.patch && build.value.patch !== mayhemData.value.patch
)
const recommendations = computed(() => {
  const seen = new Set<number>()
  // A build combination's win rate cannot be assigned to its individual items.
  return (build.value?.groups.find(group => group.key === 'items')?.rows || []).filter(row => {
    if (row.items.length !== 1 || seen.has(row.items[0].id)) return false
    seen.add(row.items[0].id)
    return true
  })
})
const shown = computed(() =>
  props.detailed && !expanded.value ? recommendations.value.slice(0, 6) : recommendations.value
)
const percent = (v: number | null) => (v === null ? '暂无数据' : `${(v * 100).toFixed(2)}%`)
const sample = (n: number | null) => (n === null ? '样本未知' : `${n.toLocaleString('zh-CN')} 场`)
async function openSource() {
  if (
    build.value &&
    /^https:\/\/op\.gg\/zh-cn\/lol\/modes\/aram-mayhem\/[a-z0-9-]+\/items$/.test(build.value.source)
  )
    await openUrl(build.value.source)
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
    <p v-if="build && (build.stale || differentPatch)" class="item-notice" role="status">
      {{ differentPatch ? '装备与英雄榜版本不同，数据仅供参考。' : '当前显示上次保存的出装。' }}
      <button type="button" class="retry-items" :disabled="loading" @click="load(true)">
        {{ loading ? '正在更新…' : '重新获取' }}
      </button>
    </p>
    <p v-if="!championId">选定英雄后自动显示对应装备推荐</p>
    <p v-else-if="loading && !build" role="status">正在获取装备推荐…</p>
    <p v-else-if="error" role="alert">
      {{ error }} <button type="button" @click="load(true)">重试</button>
    </p>
    <div v-else-if="build" class="item-strip" :class="{ detail: detailed }" aria-label="装备胜率">
      <article
        v-for="row in shown"
        :key="row.items[0].id"
        class="item-card"
        :title="row.items[0].name || `装备 ${row.items[0].id}`"
      >
        <img
          :src="assetPrefix + '/item/' + row.items[0].id"
          :alt="row.items[0].name || `装备 ${row.items[0].id}`"
        />
        <div>
          <b v-if="detailed" class="item-label">{{
            row.items[0].name || '装备 #' + row.items[0].id
          }}</b>
          <strong class="item-winrate">{{ percent(row.winRate) }}</strong
          ><small>{{ sample(row.play) }}</small>
        </div>
      </article>
      <p v-if="!recommendations.length">该英雄暂无单件装备推荐数据</p>
    </div>
    <button
      v-if="detailed && recommendations.length > 6"
      class="more-items"
      type="button"
      @click="expanded = !expanded"
    >
      {{ expanded ? '收起装备' : '查看全部 ' + recommendations.length + ' 件装备' }}
    </button>
  </section>
</template>

<style scoped>
.item-panel {
  container-type: inline-size;
  color: var(--text-primary);
  min-width: 0;
  margin-bottom: 12px;
  padding: 16px;
  background: var(--bg-elevated);
  border: 1px solid var(--glass-border);
  border-radius: 10px;
}
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}
.item-notice {
  font-size: 12px;
  color: var(--text-secondary);
}
.retry-items {
  margin-left: 5px;
  color: var(--semantic-win-bright);
}
.retry-items,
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
.detail {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 7px;
}
.detail .item-card {
  min-width: 0;
  padding: 9px;
  gap: 8px;
}
.detail .item-card > div {
  min-width: 0;
}
.item-label {
  display: block;
  font-size: 12px;
  overflow-wrap: anywhere;
  line-height: 1.35;
  margin-bottom: 3px;
}
.detail .item-card small {
  margin-top: 1px;
}
.more-items {
  display: block;
  font-size: 12px;
  color: var(--semantic-win-bright);
  margin: 8px auto 0;
  border: 0;
  cursor: pointer;
  background: none;
}
@container (max-width:475px) {
  .detail {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@container (max-width:265px) {
  .detail {
    grid-template-columns: 1fr;
  }
}
</style>
