import { computed } from 'vue'
import { championOptions } from './ai/champion-names'
import { mayhemData } from './mayhem'
import { publicRates } from './mayhemStats'
import { makeHeroes } from './mayhemGuide'

export const heroes = computed(() =>
  makeHeroes(
    mayhemData.value?.champions ?? [],
    publicRates.value?.rows ?? [],
    championOptions.value
  )
)
export const heroIndex = computed(() => new Map(heroes.value.map(hero => [hero.id, hero])))
export const samePatch = computed(
  () =>
    !mayhemData.value || !publicRates.value || publicRates.value.patch === mayhemData.value.patch
)
export const winPercent = (n: number) => (n * 100).toFixed(1) + '%'
