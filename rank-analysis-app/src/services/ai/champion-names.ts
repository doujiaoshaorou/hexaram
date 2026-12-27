/**
 * 英雄 ID → 中文名映射的懒加载缓存
 */

import { shallowRef } from 'vue'

interface ChampionOption {
  value: number
  label: string
  realName?: string
  nickname?: string
}
export const championOptions = shallowRef<Record<number, ChampionOption>>({})

export async function loadChampionNames(): Promise<void> {
  if (Object.keys(championOptions.value).length > 0) return

  try {
    const { invoke } = await import('@tauri-apps/api/core')
    const champions = await invoke<ChampionOption[]>('get_champion_options')

    championOptions.value = Object.fromEntries(champions.map(c => [c.value, c]))
  } catch (e) {
    console.error('Failed to load champion names:', e)
  }
}

export function getChampionName(id: number): string {
  return championOptions.value[id]?.label || `英雄${id}`
}
