import type { HlsConfig } from 'hls.js'

const STORAGE_KEY = 'ff-hls-bandwidth'
const QUALITY_STORAGE_KEY = 'ff-hls-quality'
const MAX_AGE_MS = 24 * 60 * 60 * 1000
const MAX_SAVED_BPS = 60_000_000
const MAX_HINT_BPS = 25_000_000
const MIN_HINT_BPS = 500_000
const FUTURE_SKEW_MS = 60 * 1000

interface SavedEstimate {
  bps: number
  at: number
}

interface NetworkInformationLike {
  downlink?: number
  saveData?: boolean
}

function isUsable(bps: unknown): bps is number {
  return typeof bps === 'number' && Number.isFinite(bps) && bps > 0
}

export function savedBandwidth(now = Date.now()): number | undefined {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return undefined
    const saved = JSON.parse(raw) as Partial<SavedEstimate>
    if (!isUsable(saved.bps) || typeof saved.at !== 'number') return undefined
    if (saved.at > now + FUTURE_SKEW_MS) return undefined
    if (now - saved.at > MAX_AGE_MS) return undefined
    return Math.min(saved.bps, MAX_SAVED_BPS)
  } catch {
    return undefined
  }
}

export function saveBandwidth(bps: number, now = Date.now()): void {
  if (!isUsable(bps)) return
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ bps: Math.min(bps, MAX_SAVED_BPS), at: now }),
    )
  } catch {}
}

export function networkHintBandwidth(): number | undefined {
  if (typeof navigator === 'undefined') return undefined
  const conn = (navigator as Navigator & { connection?: NetworkInformationLike }).connection
  if (!conn) return undefined
  if (conn.saveData) return MIN_HINT_BPS
  if (typeof conn.downlink !== 'number' || !Number.isFinite(conn.downlink) || conn.downlink <= 0) {
    return undefined
  }
  const bps = Math.round(conn.downlink * 1_000_000)
  return Math.max(MIN_HINT_BPS, Math.min(bps, MAX_HINT_BPS))
}

export function hlsStartConfig(): Partial<HlsConfig> {
  const bps = savedBandwidth() ?? networkHintBandwidth()
  return bps !== undefined ? { abrEwmaDefaultEstimate: bps } : {}
}

export function savedQualityPreference(): number | null {
  try {
    const raw = window.localStorage.getItem(QUALITY_STORAGE_KEY)
    if (!raw || raw === 'auto') return null
    const parsed = Number(raw)
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null
  } catch {
    return null
  }
}

export function saveQualityPreference(shortEdge: number | null): void {
  try {
    if (shortEdge === null) {
      window.localStorage.removeItem(QUALITY_STORAGE_KEY)
    } else {
      window.localStorage.setItem(QUALITY_STORAGE_KEY, String(shortEdge))
    }
  } catch {}
}

export function pickLevelForPreference(
  levels: ReadonlyArray<{ index: number; width?: number; height: number }>,
  preferredShortEdge: number | null,
): number {
  if (preferredShortEdge === null || levels.length === 0) return -1
  const shortOf = (l: { width?: number; height: number }) =>
    l.height ? Math.min(l.width || l.height, l.height) : 0
  const exact = levels.find((l) => shortOf(l) === preferredShortEdge)
  if (exact) return exact.index

  let best = levels[0]
  let bestDiff = Math.abs(shortOf(best) - preferredShortEdge)
  for (let i = 1; i < levels.length; i++) {
    const diff = Math.abs(shortOf(levels[i]) - preferredShortEdge)
    if (diff < bestDiff) {
      best = levels[i]
      bestDiff = diff
    }
  }
  return best.index
}
