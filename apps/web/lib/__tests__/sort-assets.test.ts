import { describe, expect, it } from 'vitest'
import type { AssetResponse } from '@/types'
import { sortAssets } from '../sort-assets'

type Row = Pick<AssetResponse, 'updated_at' | 'name' | 'status' | 'asset_type'>

const asset = (name: string, over: Partial<Row> = {}): Row => ({
  name,
  updated_at: '2026-01-01T00:00:00Z',
  status: 'draft',
  asset_type: 'video',
  ...over,
})

const names = (list: Row[]) => list.map((a) => a.name)

describe('sortAssets', () => {
  it('sorts by name in both directions', () => {
    const list = [asset('b'), asset('c'), asset('a')]
    expect(names(sortAssets(list, 'name', 'asc'))).toEqual(['a', 'b', 'c'])
    expect(names(sortAssets(list, 'name', 'desc'))).toEqual(['c', 'b', 'a'])
  })

  it('sorts by last update, newest first when descending', () => {
    const list = [
      asset('old', { updated_at: '2026-01-01T00:00:00Z' }),
      asset('new', { updated_at: '2026-03-01T00:00:00Z' }),
      asset('mid', { updated_at: '2026-02-01T00:00:00Z' }),
    ]
    expect(names(sortAssets(list, 'date', 'desc'))).toEqual(['new', 'mid', 'old'])
  })

  it('sorts by media type and never mutates its input', () => {
    const list = [
      asset('clip', { asset_type: 'video' }),
      asset('still', { asset_type: 'image' }),
      asset('track', { asset_type: 'audio' }),
    ]
    expect(names(sortAssets(list, 'type', 'asc'))).toEqual(['track', 'still', 'clip'])
    expect(names(list)).toEqual(['clip', 'still', 'track'])
  })
})
