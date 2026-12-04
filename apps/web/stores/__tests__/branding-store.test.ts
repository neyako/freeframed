import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useBrandingStore } from '../branding-store'

vi.mock('@/lib/api', () => ({
  api: {
    get: vi.fn(),
  },
}))

import { api } from '@/lib/api'

describe('Branding store', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useBrandingStore.setState({ orgName: 'freeframed' })
  })

  it('hydrates workspace name from server', async () => {
    vi.mocked(api.get).mockResolvedValue({ name: 'Acme Studio' })

    await useBrandingStore.getState().hydrateFromServer()

    expect(api.get).toHaveBeenCalledWith('/workspace')
    expect(useBrandingStore.getState().orgName).toBe('Acme Studio')
  })

  it('keeps cached workspace name when hydration fails', async () => {
    useBrandingStore.setState({ orgName: 'Cached Studio' })
    vi.mocked(api.get).mockRejectedValue(new Error('offline'))

    await expect(useBrandingStore.getState().hydrateFromServer()).resolves.toBeUndefined()

    expect(useBrandingStore.getState().orgName).toBe('Cached Studio')
  })
})
