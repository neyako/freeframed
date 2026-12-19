import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { VideoPlayer } from '../video-player'

const mocks = vi.hoisted(() => ({
  togglePlay: vi.fn(),
  play: vi.fn(),
  pause: vi.fn(),
  seek: vi.fn(),
  setPlaybackRate: vi.fn(),
}))

vi.mock('@/lib/api', () => ({ api: { get: vi.fn(() => new Promise(() => {})) } }))
vi.mock('../review-provider', () => ({ useReview: () => ({ registerPauseHandler: vi.fn() }) }))
vi.mock('@/hooks/use-video-player', () => ({
  useVideoPlayer: () => ({
    videoRef: { current: null },
    isPlaying: false,
    currentTime: 8,
    duration: 48,
    buffered: 0,
    volume: 1,
    isMuted: false,
    playbackRate: 1,
    qualityLevels: [],
    currentQuality: -1,
    selectedQuality: -1,
    isLoading: false,
    isFullscreen: false,
    error: null,
    play: mocks.play,
    pause: mocks.pause,
    togglePlay: mocks.togglePlay,
    seek: mocks.seek,
    setPlaybackRate: mocks.setPlaybackRate,
    setQuality: vi.fn(),
    setVolume: vi.fn(),
    toggleMute: vi.fn(),
    toggleFullscreen: vi.fn(),
  }),
}))

describe('VideoPlayer transport', () => {
  it('switches the counter between elapsed and remaining time without seeking', () => {
    render(<VideoPlayer assetId="a1" />)
    const counter = screen.getByRole('button', { name: 'Show remaining time' })
    expect(counter).toHaveTextContent('0:08')
    fireEvent.click(counter)
    expect(screen.getByRole('button', { name: 'Show elapsed time' })).toHaveTextContent('−0:40')
    fireEvent.click(counter)
    expect(counter).toHaveTextContent('0:08')
    expect(mocks.seek).not.toHaveBeenCalled()
  })

  it('distinguishes tapping Space from holding it and restores the previous speed and pause state', () => {
    vi.useFakeTimers()
    try {
      const { container } = render(<VideoPlayer assetId="a1" />)
      container.querySelector('video')!.playbackRate = 1.5
      fireEvent.keyDown(window, { code: 'Space' })
      fireEvent.keyUp(window, { code: 'Space' })
      expect(mocks.togglePlay).toHaveBeenCalledOnce()

      fireEvent.keyDown(window, { code: 'Space' })
      fireEvent.keyDown(window, { code: 'Space', repeat: true })
      act(() => vi.advanceTimersByTime(500))
      expect(mocks.setPlaybackRate).toHaveBeenCalledWith(2)
      expect(mocks.play).toHaveBeenCalledOnce()
      fireEvent.keyUp(window, { code: 'Space' })
      expect(mocks.setPlaybackRate).toHaveBeenLastCalledWith(1.5)
      expect(mocks.pause).toHaveBeenCalledOnce()
      expect(mocks.togglePlay).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a mouse click on Play leaves focus in neither the comment box nor the button', () => {
    render(<VideoPlayer assetId="a1" />)
    const box = document.createElement('textarea')
    document.body.appendChild(box)
    box.focus()

    const pressed = !fireEvent.mouseDown(screen.getByRole('button', { name: 'Play' }))

    expect(pressed).toBe(true) // default prevented: the button doesn't take focus
    expect(document.activeElement).toBe(document.body)
    box.remove()
  })

  it('a popover trigger keeps normal focus, so Enter stays with its open popover', () => {
    const { container } = render(<VideoPlayer assetId="a1" />)
    const trigger = container.querySelector('button[aria-expanded]') as HTMLButtonElement

    expect(fireEvent.mouseDown(trigger)).toBe(true) // not prevented
  })

  it('pressing the picture to dismiss a dropdown does not also toggle playback', () => {
    mocks.togglePlay.mockClear()
    const { container } = render(<VideoPlayer assetId="a1" />)
    const stage = container.querySelector('video')!.parentElement as HTMLElement
    const press = () => {
      fireEvent.pointerDown(stage)
      fireEvent.mouseDown(stage)
      fireEvent.click(stage)
    }

    fireEvent.click(container.querySelector('button[aria-expanded]') as HTMLButtonElement)
    press() // closes the open dropdown
    expect(mocks.togglePlay).not.toHaveBeenCalled()

    press() // nothing open now: a normal click toggles playback
    expect(mocks.togglePlay).toHaveBeenCalledTimes(1)
  })
})
