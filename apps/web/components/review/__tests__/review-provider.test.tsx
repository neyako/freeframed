import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { openClip } from '@/lib/clip-transition'
import { useReviewStore } from '@/stores/review-store'
import type { AssetResponse, AssetVersion } from '@/types'
import { ReviewProvider, useReview } from '../review-provider'

const version = (n: number) =>
  ({ id: `v${n}`, asset_id: 'a1', version_number: n, processing_status: 'ready', files: [] }) as unknown as AssetVersion
const clip = (n: number) =>
  ({ id: 'a1', name: 'Clip', asset_type: 'video', latest_version: version(n) }) as unknown as AssetResponse

function Probe() {
  const { asset, error } = useReview()
  const current = useReviewStore((s) => s.currentVersion)
  return <p>{error ?? `${asset?.name} ${current?.id}`}</p>
}

beforeEach(() => openClip(clip(1), () => undefined))
afterEach(() => vi.restoreAllMocks())

it('moves from the clip the wall knew to a newer version once it loads', async () => {
  vi.spyOn(api, 'get').mockImplementation(async (path: string) =>
    (path.endsWith('/versions') ? [version(1), version(2)] : clip(2)) as never,
  )
  render(<ReviewProvider assetId="a1"><Probe /></ReviewProvider>)

  expect(screen.getByText('Clip v1')).toBeInTheDocument()
  await waitFor(() => expect(screen.getByText('Clip v2')).toBeInTheDocument())
})

it('reports a failed first load instead of keeping the clip the wall knew', async () => {
  vi.spyOn(api, 'get').mockRejectedValue(new TypeError('Failed to fetch'))
  render(<ReviewProvider assetId="a1"><Probe /></ReviewProvider>)

  await waitFor(() => expect(screen.getByText('Failed to fetch')).toBeInTheDocument())
})
