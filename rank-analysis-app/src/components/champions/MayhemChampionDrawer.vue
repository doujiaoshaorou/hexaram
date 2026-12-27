<script setup lang="ts">
import { computed } from 'vue'
import { NDrawer, NDrawerContent } from 'naive-ui'
import { assetPrefix } from '@renderer/services/http'
import { heroIndex, winPercent } from '@renderer/services/mayhemBoard'
import { mayhemData } from '@renderer/services/mayhem'
import { publicRates } from '@renderer/services/mayhemStats'
import MayhemItemRecommendations from '../gaming/MayhemItemRecommendations.vue'
import MayhemRecommendations from '../gaming/MayhemRecommendations.vue'
const props = defineProps<{ championId: number }>()
defineEmits<{ close: [] }>()
const hero = computed(() => heroIndex.value.get(props.championId))
</script>
<template>
  <n-drawer
    :show="true"
    width="min(660px, 96vw)"
    @update:show="
      show => {
        if (!show) $emit('close')
      }
    "
  >
    <n-drawer-content
      closable
      :native-scrollbar="false"
      :body-content-style="{ padding: '14px 18px 18px' }"
    >
      <template #header>
        <div class="champ-summary">
          <img :src="assetPrefix + '/champion/' + championId" alt="" width="46" height="46" />
          <div>
            <div class="champ-title">
              <b>{{ hero?.name || '英雄 ' + championId }}</b
              ><span>{{ hero?.title }}</span>
            </div>
            <div class="strength">
              <span v-if="hero?.tier !== undefined"
                >OP.GG {{ mayhemData?.patch }} · <b>T{{ hero.tier }}</b> · 第
                {{ hero.rank }} 名</span
              >
              <span v-if="hero?.rate"
                >乱斗网 {{ publicRates?.patch }} · <b>{{ hero.rate.tier }} 档</b> · 胜率
                {{ winPercent(hero.rate.winRate) }} ·
                {{ hero.rate.games.toLocaleString('zh-CN') }} 场</span
              >
            </div>
          </div>
        </div>
      </template>
      <MayhemItemRecommendations detailed :champion-id="championId" />
      <MayhemRecommendations detailed :champion-id="championId" />
    </n-drawer-content>
  </n-drawer>
</template>
<style scoped>
.champ-summary,
.strength,
.champ-title {
  display: flex;
  align-items: center;
  gap: 5px 12px;
}
.champ-summary img {
  border-radius: 10px;
}
.strength,
.champ-title {
  flex-wrap: wrap;
}
.champ-title b {
  font-size: 20px;
  color: var(--text-primary);
}
.champ-title span,
.strength {
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 400;
}
.strength {
  margin-top: 4px;
  font-size: 11px;
}
.strength b {
  color: var(--semantic-win-bright);
  font-size: 12px;
}
</style>
