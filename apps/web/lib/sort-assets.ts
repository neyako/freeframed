import type { SortDirection, SortKey } from '@/stores/view-store'
import type { AssetResponse } from '@/types'

/**
 * Assets in the order the project view shows them. The grid and the review
 * screen's previous/next both sort with this, so "next" is the card to the
 * right of the one you opened.
 */
export function sortAssets<T extends Pick<AssetResponse, 'updated_at' | 'name' | 'asset_type'>>(
  assets: T[],
  sortKey: SortKey,
  sortDirection: SortDirection,
): T[] {
  const result = [...assets]

  result.sort((a, b) => {
    let cmp = 0
    if (sortKey === 'name') {
      cmp = a.name.localeCompare(b.name)
    } else if (sortKey === 'type') {
      cmp = a.asset_type.localeCompare(b.asset_type)
    } else {
      cmp = new Date(a.updated_at).getTime() - new Date(b.updated_at).getTime()
    }
    return sortDirection === 'asc' ? cmp : -cmp
  })
  return result
}
