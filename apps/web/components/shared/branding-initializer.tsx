'use client'

import { useCallback, useEffect, useRef } from 'react'
import { useBrandingStore } from '@/stores/branding-store'

export function BrandingInitializer() {
  const lastWrittenTitle = useRef<string | null>(null)

  const syncTitle = useCallback(() => {
    const { orgName } = useBrandingStore.getState()
    // Only replace titles we own — pages like the share viewer set their own.
    if (
      document.title === 'freeframed' ||
      document.title === 'FreeFrame' ||
      document.title === lastWrittenTitle.current
    ) {
      document.title = orgName
      lastWrittenTitle.current = orgName
    }
  }, [])

  useEffect(() => {
    const unsubscribe = useBrandingStore.subscribe(syncTitle)
    syncTitle()
    void useBrandingStore.getState().hydrateFromServer()
    return unsubscribe
  }, [syncTitle])

  return null
}
