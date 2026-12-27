import { computed, onUnmounted, shallowRef, ref, watch } from 'vue'
import { augmentsByChampion, getMayhem, mayhemData } from '@renderer/services/mayhem'
import { getAssetDetailsByIpc, type AssetDetail } from '@renderer/services/ipc'
import { combineAugments } from '@renderer/services/mayhemGuide'
import {
  fetchDetails,
  getRates,
  publicRates,
  type Details,
  type Provider
} from '@renderer/services/mayhemStats'

export function useMayhemAugments(championId: () => number) {
  const op = shallowRef<Details | null>(null),
    ld = shallowRef<Details | null>(null)
  const active = ref(0),
    metadata = shallowRef<Record<number, AssetDetail>>({})
  const key = computed(() =>
    (
      mayhemData.value?.champions?.find(c => c.champion_id === championId())?.key ||
      publicRates.value?.rows.find(c => c.id === championId())?.key ||
      ''
    ).toLowerCase()
  )
  const combined = computed(() =>
    combineAugments(
      championId(),
      op.value,
      ld.value,
      augmentsByChampion.value.get(championId()) ?? [],
      mayhemData.value?.patch ?? ''
    )
  )
  let request = 0,
    detailsRequest = 0
  async function refresh(force = false) {
    const id = championId(),
      alias = key.value,
      seq = ++request
    if (!force) {
      op.value = null
      ld.value = null
    }
    active.value = 0
    if (!id) return
    if (!alias) {
      active.value = 1
      await Promise.allSettled([getMayhem(force), getRates(force)])
      if (seq === request) active.value = 0
      return
    }
    active.value = 2
    async function load(provider: Provider) {
      const result = await fetchDetails(id, alias, provider, force).catch(() => null)
      if (seq !== request) return
      const target = provider === 'opgg' ? op : ld
      if (result) target.value = result
      else if (target.value) target.value = { ...target.value, stale: true }
      active.value--
    }
    await Promise.all([load('opgg'), load('luandou')])
  }
  watch([championId, key], () => void refresh(), { immediate: true })
  // Only reload a still-open page if its source actually moves to another patch.
  watch([() => mayhemData.value?.patch, () => publicRates.value?.patch], ([a, b], [oldA, oldB]) => {
    if ((oldA && a && oldA !== a) || (oldB && b && oldB !== b)) void refresh(true)
  })
  const info = computed(() => new Map((mayhemData.value?.augments ?? []).map(a => [a.id, a])))
  watch(
    () => combined.value.rows,
    async rows => {
      const version = ++detailsRequest
      const missing = rows
        .filter(r => !metadata.value[r.id] && (!r.desc || !r.name || !r.rarity))
        .map(r => r.id)
      if (!missing.length) return
      try {
        const details = await getAssetDetailsByIpc('perk', missing)
        if (version === detailsRequest && Array.isArray(details)) {
          metadata.value = { ...metadata.value, ...Object.fromEntries(details.map(d => [d.id, d])) }
        }
      } catch {
        /* Client metadata is optional. Keep the source data. */
      }
    },
    { immediate: true }
  )
  onUnmounted(() => {
    ++request
    ++detailsRequest
  })
  const rows = computed(() =>
    combined.value.rows
      .filter(
        r =>
          r.name ||
          metadata.value[r.id]?.name ||
          info.value.get(r.id)?.name ||
          r.winRate != null ||
          (r.tier != null && r.tier < 5) ||
          r.performance ||
          r.popular
      )
      .map(r => {
        const local = metadata.value[r.id],
          common = info.value.get(r.id)
        return {
          ...r,
          name: r.name || local?.name || common?.name || '海克斯 #' + r.id,
          desc: r.desc || local?.description || common?.desc || '',
          rarity:
            r.rarity ||
            common?.rarity ||
            ({ kSilver: 1, kGold: 4, kPrismatic: 8 } as Record<string, number>)[
              local?.rarity ?? ''
            ] ||
            0
        }
      })
  )
  return { rows, combined, loading: computed(() => active.value > 0), refresh, key }
}
