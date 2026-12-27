<template>
  <n-skeleton v-if="!queryReady" text :repeat="5" />
  <n-layout v-else class="record-page" has-sider style="height: 100%" :collapsed="isMobile">
    <n-layout-sider
      :collapsed-width="isMobile ? '100%' : undefined"
      :width="isMobile ? '100%' : undefined"
    >
      <n-button
        v-if="!isMine && (route.query.name || aiQuery)"
        aria-label="关闭查询"
        style="margin: 12px"
        @click="closeQuery"
        >× 关闭查询</n-button
      >
      <SeasonPicker v-if="isMobile && (isMine || route.query.name)" />
      <UserRecord v-if="isMine || route.query.name">
        <template v-if="isMine" #season
          ><ClientTotals :queue="personalQueue"
        /></template> </UserRecord
      ><PersonalTotals v-if="isMine" /><QueryTotals v-else-if="route.query.name" />
    </n-layout-sider>
    <Transition name="slide-fade" mode="out-in">
      <n-layout-content v-if="!isMobile" class="record-content" style="flex: 3">
        <div class="record-content-inner">
          <!-- aiq 存在 = AI 自然语言搜索结果视图;key 含 t,同句重搜也能重建组件重跑管线 -->
          <AiSearchResults v-if="aiQuery" :key="`${aiQuery}|${searchStamp}`" />
          <MatchHistory v-else-if="isMine || route.query.name" /><n-empty
            v-else
            description="在顶部输入其他玩家的召唤师名#编号，查询海克斯战绩"
            style="padding: 80px 20px"
          />
        </div>
      </n-layout-content>
    </Transition>
  </n-layout>
</template>
<script lang="ts" setup>
import { computed, provide, ref } from 'vue'
import { hexModes, personalQueue } from '@renderer/services/hexaram'
import { getConfigByIpc, putConfigByIpc } from '@renderer/services/ipc'
import { useMessage } from 'naive-ui'
import { selectedSeasonId, currentSeason } from '@renderer/services/personalSeason'
import ClientTotals from '../components/record/ClientTotals.vue'
import SeasonPicker from '../components/record/SeasonPicker.vue'
import QueryTotals from '../components/record/QueryTotals.vue'
import { useRoute, useRouter } from 'vue-router'
import { clearQuery, queryPages } from '../services/queryState'
import MatchHistory from '../components/record/MatchHistory.vue'
import AiSearchResults from '../components/record/AiSearchResults.vue'
import UserRecord from '../components/record/UserRecord.vue'
import PersonalTotals from '../components/record/PersonalTotals.vue'
import { useBreakpoint } from '@renderer/composables/useBreakpoint'
import { firstQueryValue } from '@renderer/utils/navigation'

const { isMobile } = useBreakpoint()

const route = useRoute()
const router = useRouter()
function closeQuery() {
  clearQuery()
  void router.replace({ path: '/Record', query: {} })
}
const isMine = computed(() => route.path === '/MyRecords')
const recordSeason = computed(() =>
  !isMine.value && currentSeason.value < 0 ? 0 : selectedSeasonId.value
)
provide('recordSeason', recordSeason)

// Wait for a saved query preference before starting both the list and the totals.
// Personal pages have a separate session filter and never inherit this setting.
const queryReady = ref(true)
const queryMode = ref(0)
const message = useMessage()
if (!isMine.value && route.query.name) {
  const key = JSON.stringify([
    String(route.query.name),
    String(route.query.region || ''),
    recordSeason.value
  ])
  const cached = queryPages.get(key)
  if (cached) queryMode.value = cached.queue
  else {
    queryReady.value = false
    void getConfigByIpc<number>('settings.user.selectMode')
      .then(value => {
        if (value !== undefined && hexModes.some(m => m.value === value)) queryMode.value = value
      })
      .catch(() => {
        /* The all-mode query also works without a saved preference. */
      })
      .finally(() => {
        queryReady.value = true
      })
  }
}
provide(
  'queryQueue',
  computed({
    get: () => queryMode.value,
    set: (value: number) => {
      if (value === queryMode.value || isMine.value) return
      queryMode.value = value
      void putConfigByIpc('settings.user.selectMode', value).catch(() =>
        message.error('模式保存失败')
      )
    }
  })
)
/** AI 自然语言搜索原文(Header 超级搜索的 AI 行跳转带入) */
const aiQuery = computed(() => firstQueryValue(route.query.aiq))
/** 每次搜索的时间戳,进 key 使「重复搜同一句」也触发重跑 */
const searchStamp = computed(() => firstQueryValue(route.query.t))
</script>
<style scoped>
/* 整页 token 覆盖:所有子组件 var(--font-size-*) 自动跟随 viewport 缩放 (1100→2200) */
.record-page {
  --font-size-2xs: clamp(10px, calc(10px + (100vw - 1100px) * 2 / 1100), 12px);
  --font-size-xs: clamp(11px, calc(11px + (100vw - 1100px) * 2 / 1100), 13px);
  --font-size-sm: clamp(12px, calc(12px + (100vw - 1100px) * 2 / 1100), 14px);
  --font-size-base: clamp(13px, calc(13px + (100vw - 1100px) * 3 / 1100), 16px);
  --font-size-md: clamp(14px, calc(14px + (100vw - 1100px) * 4 / 1100), 18px);
  --font-size-lg: clamp(16px, calc(16px + (100vw - 1100px) * 4 / 1100), 20px);
  --font-size-xl: clamp(18px, calc(18px + (100vw - 1100px) * 5 / 1100), 23px);
}

.record-content {
  padding: var(--space-20);
  padding-top: var(--space-16);
}

/* 宽屏 (>1400) 时内容居中,上限 1280 防过宽稀疏 */
.record-content-inner {
  max-width: 1280px;
  margin: 0 auto;
}

/* 战绩列表滚动条细化：6px 圆角细条替代系统默认宽条（与详情页一致） */
.record-content :deep(.n-layout-scroll-container)::-webkit-scrollbar {
  width: 6px;
}

.record-content :deep(.n-layout-scroll-container)::-webkit-scrollbar-thumb {
  border-radius: var(--radius-xs);
  background: color-mix(in srgb, var(--text-tertiary) 35%, transparent);
}

.record-content :deep(.n-layout-scroll-container)::-webkit-scrollbar-thumb:hover {
  background: color-mix(in srgb, var(--text-tertiary) 55%, transparent);
}

.record-content :deep(.n-layout-scroll-container)::-webkit-scrollbar-track {
  background: transparent;
}

/* UserRecord 面板隐藏滚动条 */
:deep(.n-layout-sider .n-layout-scroll-container),
:deep(.n-layout-sider .n-scrollbar-container) {
  scrollbar-width: none;
}

:deep(.n-layout-sider .n-layout-scroll-container::-webkit-scrollbar),
:deep(.n-layout-sider .n-scrollbar-container::-webkit-scrollbar) {
  display: none;
}

/* 内容区切换动画：右侧 MatchHistory 在断点切换时滑入/淡出 */
.slide-fade-enter-active,
.slide-fade-leave-active {
  transition:
    opacity var(--dur-normal) var(--ease-expo),
    transform var(--dur-normal) var(--ease-expo);
}
.slide-fade-enter-from,
.slide-fade-leave-to {
  opacity: 0;
  transform: translateX(16px);
}

/* sider 宽度过渡（手机/桌面之间的展开/收起动画） */
:deep(.n-layout-sider) {
  transition: width var(--dur-spring) var(--ease-expo);
}
</style>
