<script setup lang="ts">
import { computed } from 'vue'
import {
  augmentsByChampion,
  augmentTier,
  mayhemData as data,
  mayhemError as error
} from '@renderer/services/mayhem'
import { assetPrefix } from '@renderer/services/http'
const props = defineProps<{ championId: number }>()
const rows = computed(() => (augmentsByChampion.value.get(props.championId) || []).slice(0, 5))
const title = (
  a: (typeof rows.value)[number]
) => `${a.name} · ${augmentTier(a.champions.find(c => c.id === props.championId)?.tier ?? a.tier)} 级
${(a.desc || '').replace(/<[^>]*>/g, '')}`
</script>
<template>
  <div class="five">
    <span v-for="a in rows" :key="a.id" :title="title(a)"
      ><img :src="assetPrefix + '/perk/' + a.id" :alt="a.name" /><small>{{ a.name }}</small></span
    ><small v-if="!rows.length">{{ error ? '暂不可用' : data ? '暂无推荐' : '加载中' }}</small>
  </div>
</template>
<style scoped>
.five {
  display: flex;
  gap: 10px;
  min-width: 0;
  align-items: center;
}
.five span {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  flex: 1;
}
.five img {
  width: 32px;
  height: 32px;
  object-fit: contain;
}
.five small {
  font-size: 12px;
  line-height: 1.4;
  max-width: 70px;
  color: var(--text-secondary);
}
@media (max-width: 1200px) {
  .five span {
    flex-direction: column;
  }
  .five small {
    max-width: 58px;
    font-size: 11px;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
}
</style>
