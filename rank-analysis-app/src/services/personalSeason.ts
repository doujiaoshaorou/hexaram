import { computed } from 'vue'
import type { Game } from '@renderer/types/domain/match'
import { isHex, personal, selectHexGames, summary } from './hexaram'
import { isEarlyEnd } from './historyAudit'
import {
  ALL_SEASONS,
  UNKNOWN_SEASON,
  activeVersion,
  selectedSeason,
  seasonFor,
  type SeasonChoice
} from './historySeason'

const index = computed(() => {
  const rows = (personal.value?.games || []).filter(g => isHex(g.queueId))
  const seasons = new Map<number, Game[]>()
  for (const game of rows) {
    const season = seasonFor(game.gameDetail?.gameVersion)
    const list = seasons.get(season)
    if (list) list.push(game)
    else seasons.set(season, [game])
  }
  const ids = [...seasons.keys()].filter(id => id > 0).sort((a, b) => b - a)
  return { rows, seasons, ids }
})

export const currentSeason = computed(() => {
  const client = seasonFor(activeVersion.value)
  return client > 0 ? client : (index.value.ids[0] ?? UNKNOWN_SEASON)
})

export const seasonOptions = computed(() => {
  const current = currentSeason.value
  const options: { value: SeasonChoice; label: string }[] = []
  if (current > 0 || !index.value.rows.length)
    options.push({ value: 'current', label: current > 0 ? `当前赛季 · S${current}` : '当前赛季' })
  for (const id of index.value.ids) {
    if (id !== current) options.push({ value: id, label: `S${id} 赛季` })
  }
  options.push({ value: ALL_SEASONS, label: '全部赛季' })
  if (index.value.seasons.has(UNKNOWN_SEASON))
    options.push({ value: UNKNOWN_SEASON, label: '版本未知' })
  return options
})

// Historical choices survive page changes. Do not borrow a different account's season.
export const seasonChoice = computed<SeasonChoice>({
  get() {
    if (seasonOptions.value.some(o => o.value === selectedSeason.value)) return selectedSeason.value
    return currentSeason.value > 0 || !index.value.rows.length ? 'current' : UNKNOWN_SEASON
  },
  set(value) {
    selectedSeason.value = value
  }
})

export const selectedSeasonId = computed(() =>
  seasonChoice.value === 'current' ? currentSeason.value : seasonChoice.value
)
export const seasonLabel = computed(
  () => seasonOptions.value.find(o => o.value === seasonChoice.value)?.label ?? '当前赛季'
)
export const seasonGames = computed(() =>
  selectedSeasonId.value === ALL_SEASONS
    ? index.value.rows
    : (index.value.seasons.get(selectedSeasonId.value) ?? [])
)

// Use full seasons for comparisons, even if the main table shows only a recent window.
export function seasonBreakdown(queue: number, champion = 0) {
  const seasons = new Set(index.value.seasons.keys())
  if (currentSeason.value > 0) seasons.add(currentSeason.value)
  return [...seasons]
    .sort((a, b) => b - a)
    .map(id => {
      const games = selectHexGames(index.value.seasons.get(id) || [], queue, champion, 0, 0, true)
      return {
        id,
        label: id > 0 ? 'S' + id : '版本未知',
        ...summary(games),
        early: games.filter(isEarlyEnd).length
      }
    })
}
