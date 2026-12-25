import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useKeyboardViewport } from '../use-keyboard-viewport'

const root = document.documentElement
const height = () => root.style.getPropertyValue('--keyboard-height')

afterEach(() => {
  vi.unstubAllGlobals()
  Reflect.deleteProperty(root, 'clientHeight')
})

it('fits the page above the keyboard, ignores pinch zoom, and restores on close', () => {
  const viewport = Object.assign(new EventTarget(), { height: 740, offsetTop: 0, scale: 1 })
  vi.stubGlobal('visualViewport', viewport)
  Object.defineProperty(root, 'clientHeight', { configurable: true, value: 740 })
  const change = (next: Partial<typeof viewport>) =>
    act(() => { Object.assign(viewport, next).dispatchEvent(new Event('resize')) })
  const { unmount } = renderHook(() => useKeyboardViewport())

  change({ height: 370, scale: 2 })
  expect(height()).toBe('')

  change({ height: 410, offsetTop: 300, scale: 1 })
  expect(height()).toBe('410px')
  expect(root.style.getPropertyValue('--keyboard-top')).toBe('300px')

  change({ height: 740, offsetTop: 0 })
  expect(height()).toBe('')
  expect(root.dataset.keyboard).toBeUndefined()

  change({ height: 410 })
  unmount()
  expect(height()).toBe('')
})
