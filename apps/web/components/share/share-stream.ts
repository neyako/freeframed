export interface ShareStreamInfo {
  readonly url: string
  readonly asset_type?: string
  readonly name?: string
  readonly version_id?: string | null
  readonly thumbnail_url?: string | null
  readonly duration_seconds?: number | null
}

export const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'

function parseShareStreamInfo(value: unknown): ShareStreamInfo {
  if (typeof value !== 'object' || value === null || !('url' in value) || typeof value.url !== 'string') {
    throw new Error('Invalid stream info')
  }

  return {
    url: value.url,
    asset_type: 'asset_type' in value && typeof value.asset_type === 'string' ? value.asset_type : undefined,
    name: 'name' in value && typeof value.name === 'string' ? value.name : undefined,
    version_id: 'version_id' in value && (typeof value.version_id === 'string' || value.version_id === null)
      ? value.version_id
      : undefined,
    thumbnail_url: 'thumbnail_url' in value && (typeof value.thumbnail_url === 'string' || value.thumbnail_url === null)
      ? value.thumbnail_url
      : undefined,
    duration_seconds: 'duration_seconds' in value && (typeof value.duration_seconds === 'number' || value.duration_seconds === null)
      ? value.duration_seconds
      : undefined,
  }
}

export async function fetchShareStreamInfo(
  token: string,
  assetId: string,
  opts: { readonly versionId?: string | null; readonly shareSession?: string | null } = {},
): Promise<ShareStreamInfo> {
  const params = new URLSearchParams()
  if (opts.versionId) params.set('version_id', opts.versionId)
  if (opts.shareSession) params.set('share_session', opts.shareSession)
  const qs = params.toString() ? `?${params.toString()}` : ''
  const res = await fetch(`${API_URL}/share/${token}/stream/${assetId}${qs}`, {
    credentials: 'include',
  })
  if (!res.ok) throw new Error('Failed to load stream info')
  return parseShareStreamInfo(await res.json())
}

export function resolveStreamUrl(url: string): string {
  if (!url.startsWith('/')) return url
  // Idempotent: with a path-relative API_URL (e.g. "/api"), a second resolve
  // would otherwise produce "/api/api/..."
  if (url.startsWith(`${API_URL}/`)) return url
  return `${API_URL}${url}`
}

export function triggerDownload(url: string): void {
  // Let the server's Content-Disposition filename win — don't set `a.download`,
  // since it would strip the extension the backend appended.
  const a = document.createElement('a')
  a.href = url
  a.rel = 'noopener noreferrer'
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  setTimeout(() => a.remove(), 1000)
}

export interface RateLimitRetryOptions {
  readonly maxRetries?: number
  readonly sleep?: (ms: number) => Promise<void>
}

const DEFAULT_RETRY_AFTER_MS = 2_000
const MIN_RETRY_AFTER_MS = 1_000
const MAX_RETRY_AFTER_MS = 65_000

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function parseRetryAfterMs(
  headerValue: string | null | undefined,
  fallbackMs = DEFAULT_RETRY_AFTER_MS,
): number {
  if (!headerValue) return fallbackMs
  const trimmed = headerValue.trim()
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed)
    if (Number.isFinite(seconds)) {
      return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, Math.ceil(seconds * 1000)))
    }
  }
  const dateMs = Date.parse(trimmed)
  if (!Number.isNaN(dateMs)) {
    const delta = dateMs - Date.now()
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, delta))
  }
  return fallbackMs
}

export async function fetchWithRateLimitRetry(
  input: string,
  init?: RequestInit,
  opts: RateLimitRetryOptions = {},
): Promise<Response> {
  const maxRetries = opts.maxRetries ?? 5
  const sleep = opts.sleep ?? defaultSleep

  for (let attempt = 0; ; attempt++) {
    const response = await fetch(input, init)
    if (response.status !== 429 || attempt >= maxRetries) {
      return response
    }
    const retryAfter = response.headers?.get?.('Retry-After') ?? null
    await sleep(parseRetryAfterMs(retryAfter))
  }
}

export async function fetchDownloadUrl(
  token: string,
  assetId: string,
  shareSession?: string | null,
  versionId?: string,
  retryOpts?: RateLimitRetryOptions,
): Promise<string | null> {
  const sp = shareSession ? `&share_session=${encodeURIComponent(shareSession)}` : ''
  const vp = versionId ? `&version_id=${versionId}` : ''
  try {
    const response = await fetchWithRateLimitRetry(
      `${API_URL}/share/${token}/stream/${assetId}?download=true${vp}${sp}`,
      { credentials: 'include' },
      retryOpts,
    )
    if (!response.ok) return null
    const data = await response.json()
    return data?.url ?? null
  } catch {
    return null
  }
}

export async function handleDownload(
  token: string,
  assetId: string,
  shareSession?: string | null,
  versionId?: string,
): Promise<void> {
  const url = await fetchDownloadUrl(token, assetId, shareSession, versionId)
  if (url) triggerDownload(url)
}
