import type { AssetResponse } from '@/types'

/** Width / height of the asset's media, for the justified grid. Unknown sizes
 * (audio, not yet processed) use the fallback; extremes are clamped so a panorama
 * or a thin strip can't blow up a row. */
export function mediaAspect(asset: Pick<AssetResponse, 'latest_version'>, fallback = 16 / 9): number {
  const file = asset.latest_version?.files?.find((f) => f.width && f.height)
  const ratio = file ? (file.width as number) / (file.height as number) : fallback
  return Math.min(Math.max(ratio, 0.5), 2.4)
}
