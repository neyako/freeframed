'use client'

import { useEffect } from 'react'
import { applyThemeToDOM, useThemeStore } from '@/stores/theme-store'

export function ThemeInitializer() {
  const theme = useThemeStore((s) => s.theme)

  useEffect(() => {
    applyThemeToDOM(theme)
  }, [theme])

  useEffect(() => {
    if (theme !== 'system') return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const handler = () => applyThemeToDOM('system')
    mq.addEventListener('change', handler)
    return () => mq.removeEventListener('change', handler)
  }, [theme])

  return null
}
