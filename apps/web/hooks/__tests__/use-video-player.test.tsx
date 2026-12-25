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

  it('keeps the requested time and asks again when an interrupted seek falls back', () => {
    let video: HTMLVideoElement
    function Harness() {
      const player = useVideoPlayer('http://example.test/video.mp4')
      return <video ref={(el) => {
        ;(player.videoRef as { current: HTMLVideoElement | null }).current = el
        if (el) video = el
      }} />
    }
    render(<Harness />)
    const requests: number[] = []
    let at = 75
    let seeking = false
    Object.defineProperties(video!, {
      duration: { get: () => 180 },
      paused: { get: () => true },
      seeking: { get: () => seeking },
      currentTime: { get: () => at, set: (t: number) => { requests.push(t); seeking = true } },
    })
    const emit = (name: string) => act(() => { video.dispatchEvent(new Event(name)) })
    const playhead = () => useReviewStore.getState().playheadTime

    act(() => useReviewStore.getState().seekTo(32, true))
    emit('seeking')
    seeking = false // dropped: still at 1:15
    emit('timeupdate')
    emit('seeked')
    expect(playhead()).toBe(32)
    expect(requests).toEqual([32, 32])

    at = 32
    seeking = false
    emit('seeked')
    expect(playhead()).toBe(32)

    at = 40 // moving on its own again
    emit('timeupdate')
    expect(playhead()).toBe(40)
    expect(requests).toHaveLength(2)

    act(() => useReviewStore.getState().seekTo(40.3, true)) // a short scrub
    seeking = false // dropped too, right next to the target
    emit('seeked')
    expect(playhead()).toBe(40.3)
    expect(requests.slice(2)).toEqual([40.3, 40.3])

    at = 40.3
    seeking = false
    emit('seeked')
    at = 40.1 // landed, so nothing pulls it back
    emit('timeupdate')
    expect(playhead()).toBe(40.1)
    expect(requests).toHaveLength(4)
  })
})
