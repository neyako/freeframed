'use client'

import { useEffect } from 'react'

/**
 * Phones lay the on-screen keyboard over the page and scroll it up, which takes
 * the header and the video off screen. While it is open, size `.keyboard-fit`
 * to the part of the page that is still visible instead.
 */
export function useKeyboardViewport(enabled = true) {
  useEffect(() => {
    const viewport = window.visualViewport
    if (!viewport || !enabled) return
    const root = document.documentElement

    const clear = () => {
      delete root.dataset.keyboard
      root.style.removeProperty('--keyboard-top')
      root.style.removeProperty('--keyboard-height')
    }

    const fit = () => {
      const wasOpen = 'keyboard' in root.dataset
      // Pinch zoom shrinks the visual viewport too; browser toolbars take less than this
      const open = viewport.scale < 1.05 && root.clientHeight - viewport.height > 120
      if (!open) {
        if (wasOpen) clear()
        return
      }
      root.dataset.keyboard = ''
      root.style.setProperty('--keyboard-top', `${viewport.offsetTop}px`)
      root.style.setProperty('--keyboard-height', `${viewport.height}px`)
      // Making room may have moved the field being typed in out of its scroller
      if (!wasOpen) document.activeElement?.scrollIntoView({ block: 'nearest' })
    }

    viewport.addEventListener('resize', fit)
    viewport.addEventListener('scroll', fit)
    return () => {
      viewport.removeEventListener('resize', fit)
      viewport.removeEventListener('scroll', fit)
      clear()
    }
  }, [enabled])
}
