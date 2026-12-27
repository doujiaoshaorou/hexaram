<template>
  <div v-if="!summaryOnly || overflowCount" class="unified-tag-row">
    <!-- 备注 chip：有备注时排最前，hover 显示完整「[色档] 备注全文」 -->
    <n-popover v-if="note && !summaryOnly" trigger="hover">
      <template #trigger>
        <n-tag data-test="note-chip" size="small" round :type="noteMeta.naiveType">
          ✎ {{ note.note ? truncated(note.note) : noteMeta.text }}
        </n-tag>
      </template>
      <span>[{{ noteMeta.text }}] {{ note.note || '（未填写文字）' }}</span>
    </n-popover>

    <!-- 系统标签 chips：bad 前 good 后，超出 maxVisible 的收进 +N -->
    <UnifiedTagChip
      v-for="tag in visibleTags"
      :key="tag.tagName"
      :tag="tag"
      @solidify="solidifyTag"
    />
    <n-popover
      v-if="overflowCount"
      v-model:show="overflowOpen"
      trigger="click"
      placement="bottom-start"
    >
      <template #trigger>
        <button
          v-if="summaryOnly"
          type="button"
          class="tag-summary"
          :aria-expanded="overflowOpen"
          @keydown.esc="overflowOpen = false"
        >
          标签 {{ overflowCount }}
        </button>
        <n-tag
          v-else
          data-test="overflow-chip"
          size="small"
          round
          :bordered="false"
          class="overflow-chip"
        >
          +{{ overflowCount }}
        </n-tag>
      </template>
      <div class="overflow-list" @keydown.esc="overflowOpen = false">
        <div v-if="summaryOnly && note" class="note-detail">
          <n-tag size="small" round :type="noteMeta.naiveType">{{ noteMeta.text }}</n-tag>
          <span v-if="note.note">{{ note.note }}</span>
        </div>
        <UnifiedTagChip
          v-for="tag in overflowTags"
          :key="tag.tagName"
          :tag="tag"
          @solidify="solidifyTag"
        />
      </div>
    </n-popover>
  </div>
</template>

<script setup lang="ts">
/**
 * 统一标签行：系统标签 + 手动备注同排展示，并支持一键固化
 *
 * - 备注 chip（有备注时排最前）：色档颜色 + 文本截断，hover 看全文
 * - 系统标签 chips（good 绿 / bad 红）：hover 看 tagDesc，点击可把该标签
 *   「固化」为对该玩家的持久备注（追加文本、保留已有色档）
 *
 * 数据走 {@link usePlayerNotesStore}，组件不直接碰 IPC。props 保持通用
 * （puuid + 名字 + 标签数组），不依赖 session 特有结构，供玩家卡 /
 * 战绩页 / 对局详情三处复用。
 *
 * @see issue #67（手动打备注费劲 → 系统先算标签、用户点一下固化）
 */
import { computed, ref, watch } from 'vue'
import { NPopover, NTag, useMessage } from 'naive-ui'
import { usePlayerNotesStore } from '@renderer/pinia/playerNotes'
import { getNoteLabelMeta } from '@renderer/types/domain/playerNote'
import type { RankTag } from '@renderer/types/domain/analysis'
import { orderTags, splitVisible } from './unifiedTagRow'
import UnifiedTagChip from './UnifiedTagChip.vue'

/**
 * 组件属性
 * @property tags - 系统计算出的标签列表（后端 camelCase: tagName/tagDesc/good）
 * @property puuid - 玩家唯一标识（备注存取的 key）
 * @property gameName - 游戏名（固化备注时冗余写入，供设置列表展示）
 * @property tagLine - 标签行
 * @property maxVisible - 最多可见系统标签数，超出收进 +N；不传 = 不限（战绩页/详情页行为不变）
 * @property summaryOnly - 对局卡只展示标签总数，手动备注计为一条，点击后看全文
 */
interface Props {
  tags: RankTag[]
  puuid: string
  gameName: string
  tagLine: string
  maxVisible?: number
  summaryOnly?: boolean
}
const props = defineProps<Props>()

const store = usePlayerNotesStore()
const message = useMessage()

/** 当前玩家已保存的备注（响应式跟随 store） */
const note = computed(() => store.getNote(props.puuid))
/** 备注色档元信息（无备注时回退 normal，仅在 note 存在时被渲染使用） */
const noteMeta = computed(() => getNoteLabelMeta(note.value?.label ?? 'normal'))

/** 排序后的系统标签（bad 前 good 后，稳定） */
const orderedTags = computed(() => orderTags(props.tags))
const split = computed(() =>
  splitVisible(orderedTags.value, props.summaryOnly ? 0 : props.maxVisible)
)
const visibleTags = computed(() => split.value.visible)
const overflowTags = computed(() => split.value.overflow)
const overflowCount = computed(
  () => overflowTags.value.length + (props.summaryOnly && note.value ? 1 : 0)
)

// 卡片切换玩家或标签清空后，不能沿用上一位玩家的展开状态。
const overflowOpen = ref(false)
watch([() => props.puuid, () => overflowCount.value > 0], () => {
  overflowOpen.value = false
})

/** 备注 chip 文本最多展示的字符数（全文放 hover popover） */
const NOTE_PREVIEW_LEN = 8

/**
 * 截断备注文本用于 chip 展示
 * @param text - 备注全文
 * @returns 超过 {@link NOTE_PREVIEW_LEN} 字时截断并加省略号
 */
function truncated(text: string): string {
  const chars = Array.from(text)
  return chars.length > NOTE_PREVIEW_LEN ? chars.slice(0, NOTE_PREVIEW_LEN).join('') + '…' : text
}

/** 备注最大长度（与 PlayerNoteBadge 手动输入框的 :maxlength="100" 对齐） */
const NOTE_MAX_LEN = 100

/**
 * 把系统标签一键固化为持久备注
 *
 * - 文本行：`tagName`（tagDesc 非空则 `tagName：tagDesc`）
 * - 已有备注：文本追加（`\n` 分隔），色档保留原值
 * - 无备注：色档 = good→friendly / bad→careful
 * - 去重：已有备注按行包含完全相同的一行时不重复写入
 * - 上限：拼接后超过 {@link NOTE_MAX_LEN} 字时不写入（不截断，避免静默丢内容）
 *
 * @param tag - 要固化的系统标签
 */
async function solidifyTag(tag: RankTag): Promise<void> {
  const line = tag.tagDesc ? `${tag.tagName}：${tag.tagDesc}` : tag.tagName
  const existing = note.value
  // 按行精确匹配去重（不能用 includes 子串匹配：「专精」是「专精：xxx」的子串会误判）
  if (existing?.note?.split('\n').includes(line)) {
    message.info('该标签已在备注中')
    return
  }
  const nextNote = existing?.note ? `${existing.note}\n${line}` : line
  if (Array.from(nextNote).length > NOTE_MAX_LEN) {
    message.warning('备注已达长度上限，请先在备注面板整理')
    return
  }
  const label = existing?.label ?? (tag.good ? 'friendly' : 'careful')
  try {
    await store.setNote(props.puuid, {
      note: nextNote,
      label,
      gameName: props.gameName,
      tagLine: props.tagLine
    })
    message.success('已存为备注')
  } catch {
    message.error('保存失败')
  }
}

defineExpose({ solidifyTag })
</script>

<style scoped>
.unified-tag-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-4);
}

.overflow-chip {
  cursor: pointer;
  color: var(--text-secondary);
}

.tag-summary {
  display: inline-flex;
  align-items: center;
  gap: var(--space-4);
  height: 22px;
  padding: 0 var(--space-8);
  border: 1px solid var(--sunken-border);
  border-radius: var(--radius-pill);
  background: var(--glass-bg-mid);
  color: var(--text-secondary);
  font: inherit;
  font-size: var(--font-size-sm);
  white-space: nowrap;
  cursor: pointer;
}

.tag-summary::after {
  content: '';
  width: 4px;
  height: 4px;
  margin-top: -2px;
  border-right: 1px solid;
  border-bottom: 1px solid;
  transform: rotate(45deg);
}

.tag-summary[aria-expanded='true']::after {
  margin-top: 2px;
  transform: rotate(225deg);
}

.tag-summary[aria-expanded='true'],
.tag-summary:hover,
.tag-summary:focus-visible {
  color: var(--text-primary);
  background: var(--glass-bg-high);
}

.overflow-list {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-4);
  max-width: 240px;
  max-height: min(320px, 60vh);
  overflow-y: auto;
}

.note-detail {
  display: flex;
  align-items: flex-start;
  gap: var(--space-6);
  width: 100%;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.note-detail > :first-child {
  flex-shrink: 0;
}
</style>
