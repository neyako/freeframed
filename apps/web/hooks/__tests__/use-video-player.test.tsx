import { describe, it, expect } from 'vitest'
import { render, renderHook, act } from '@testing-library/react'
import { useReviewStore } from '@/stores/review-store'
import { useVideoPlayer } from '../use-video-player'

describe('useVideoPlayer', () => {
  it('seeks back 5s when the browser reports no duration', () => {
    const { result } = renderHook(() => useVideoPlayer(null))
    const video = document.createElement('video')
    Object.defineProperty(video, 'duration', { value: NaN })
    let time = 30
    Object.defineProperty(video, 'currentTime', { get: () => time, set: (t: number) => { time = t } })
    ;(result.current.videoRef as { current: HTMLVideoElement }).current = video

    act(() => result.current.seek(25))

    expect(time).toBe(25)
  })

  it('syncs playhead immediately on seeked and paused timeupdate without 200ms throttle lag', () => {
    useReviewStore.getState().setPlayheadTime(0)
    let videoEl: HTMLVideoElement | null = null
    function Harness() {
      const player = useVideoPlayer('http://example.test/video.mp4')
      return (
        <video
          ref={(el) => {
            ;(player.videoRef as { current: HTMLVideoElement | null }).current = el
            videoEl = el
          }}
        />
      )
    }
    render(<Harness />)
    expect(videoEl).not.toBeNull()

    Object.defineProperty(videoEl!, 'paused', { configurable: true, get: () => true })
    let current = 1.04
    Object.defineProperty(videoEl!, 'currentTime', { configurable: true, get: () => current })

    act(() => {
      videoEl!.dispatchEvent(new Event('timeupdate'))
    })
    expect(useReviewStore.getState().playheadTime).toBe(1.04)

    current = 1.08
    act(() => {
      videoEl!.dispatchEvent(new Event('seeked'))
    })
    expect(useReviewStore.getState().playheadTime).toBe(1.08)
  })
})
