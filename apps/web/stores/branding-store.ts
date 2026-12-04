import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { api } from '@/lib/api'

type WorkspaceBrandingResponse = {
  readonly name: string
}

interface BrandingState {
  orgName: string
  hydrateFromServer: () => Promise<void>
}

export const useBrandingStore = create<BrandingState>()(
  persist(
    (set) => ({
      orgName: 'freeframed',
      hydrateFromServer: async () => {
        try {
          const branding = await api.get<WorkspaceBrandingResponse>('/workspace')
          set({ orgName: branding.name })
        } catch {
          return
        }
      },
    }),
    {
      name: 'ff-branding',
      version: 3,
      migrate: () => ({ orgName: 'freeframed' }),
    },
  ),
)
