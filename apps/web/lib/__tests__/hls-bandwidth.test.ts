import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  hlsStartConfig,
  pickLevelForPreference,
  savedBandwidth,
  saveBandwidth,
  savedQualityPreference,
  saveQualityPreference,
} from '../hls-bandwidth'

const NOW = 1_800_000_000_000
const DAY = 24 * 60 * 60 * 1000
const originalConnection = Object.getOwnPropertyDescriptor(navigator, 'connection')

beforeEach(() => {
  window.localStorage.clear()
  Object.defineProperty(navigator, 'connection', { configurable: true, value: undefined })
})

afterEach(() => {
  if (originalConnection) {
    Object.defineProperty(navigator, 'connection', originalConnection)
  } else {
    delete (navigator as Navigator & { connection?: unknown }).connection
  }
})

describe('saved bandwidth', () => {
  it('round-trips a measurement', () => {
    saveBandwidth(8_000_000, NOW)
    expect(savedBandwidth(NOW + 1000)).toBe(8_000_000)
  })

  it('caps very fast measurements to 60 Mbps for 4K headroom', () => {
    saveBandwidth(900_000_000, NOW)
    expect(savedBandwidth(NOW)).toBe(60_000_000)
  })

  it('ignores a measurement older than a day, or one stamped in the future', () => {
    saveBandwidth(8_000_000, NOW)
    expect(savedBandwidth(NOW + DAY + 1)).toBeUndefined()
    saveBandwidth(8_000_000, NOW + 10 * 60 * 1000)
    expect(savedBandwidth(NOW)).toBeUndefined()
  })

  it('refuses to save nonsense and survives corrupt storage', () => {
    saveBandwidth(0, NOW)
    saveBandwidth(Number.NaN, NOW)
    expect(savedBandwidth(NOW)).toBeUndefined()
    window.localStorage.setItem('ff-hls-bandwidth', '{not json')
    expect(savedBandwidth(NOW)).toBeUndefined()
  })

  it('uses saved bandwidth, falls back to navigator.connection.downlink, else leaves hls.js untouched', () => {
    expect(hlsStartConfig()).toEqual({})

    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: { downlink: 10 },
    })
    expect(hlsStartConfig()).toEqual({ abrEwmaDefaultEstimate: 10_000_000 })

    saveBandwidth(18_000_000)
    expect(hlsStartConfig()).toEqual({ abrEwmaDefaultEstimate: 18_000_000 })
  })

  it('respects browser saveData mode when no saved bandwidth exists', () => {
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: { downlink: 50, saveData: true },
    })
    expect(hlsStartConfig()).toEqual({ abrEwmaDefaultEstimate: 500_000 })
  })
})

describe('quality preference', () => {
  it('persists manual resolution choices and clears on Auto', () => {
    expect(savedQualityPreference()).toBeNull()
    saveQualityPreference(1080)
    expect(savedQualityPreference()).toBe(1080)
    saveQualityPreference(null)
    expect(savedQualityPreference()).toBeNull()
  })

  it('matches exact resolution or falls back to closest rung', () => {
    const levels = [
      { index: 0, width: 640, height: 360 },
      { index: 1, width: 1280, height: 720 },
      { index: 2, width: 1920, height: 1080 },
    ]
    expect(pickLevelForPreference(levels, null)).toBe(-1)
    expect(pickLevelForPreference(levels, 1080)).toBe(2)
    expect(pickLevelForPreference(levels, 2160)).toBe(2)
    expect(pickLevelForPreference(levels, 480)).toBe(0)
  })
})
