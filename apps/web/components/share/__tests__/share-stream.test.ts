import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  fetchDownloadUrl,
  fetchShareStreamInfo,
  fetchWithRateLimitRetry,
  parseRetryAfterMs,
  resolveStreamUrl,
} from '../share-stream'

describe('fetchShareStreamInfo', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('calls the share stream endpoint with version and session params', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ url: '/stream/hls/master.m3u8?token=x' }),
    })
    vi.stubGlobal('fetch', fetchMock)

    await fetchShareStreamInfo('tok', 'asset-1', {
      versionId: 'v1',
      shareSession: 's1',
    })

    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:8000/share/tok/stream/asset-1?version_id=v1&share_session=s1',
      { credentials: 'include' },
    )
  })

  it('omits optional query params when not provided', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ url: '/stream/hls/master.m3u8?token=x' }),
    })
    vi.stubGlobal('fetch', fetchMock)

    await fetchShareStreamInfo('tok', 'asset-1')

    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:8000/share/tok/stream/asset-1',
      { credentials: 'include' },
    )
  })

  it('rejects when stream info cannot be loaded', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }))

    await expect(fetchShareStreamInfo('tok', 'asset-1')).rejects.toThrow(
      new Error('Failed to load stream info'),
    )
  })
})

describe('resolveStreamUrl', () => {
  it('prefixes relative stream URLs with the API origin', () => {
    expect(resolveStreamUrl('/stream/hls/master.m3u8?token=x')).toBe(
      'http://localhost:8000/stream/hls/master.m3u8?token=x',
    )
  })

  it('leaves absolute stream URLs unchanged', () => {
    expect(resolveStreamUrl('https://cdn.example.test/x.mp4')).toBe(
      'https://cdn.example.test/x.mp4',
    )
  })

  it('is idempotent — resolving twice must not double the prefix', () => {
    const once = resolveStreamUrl('/stream/hls/master.m3u8?token=x')
    expect(resolveStreamUrl(once)).toBe(once)
  })
})

describe('rate-limit retry helpers', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('parses integer Retry-After headers and clamps extremes', () => {
    expect(parseRetryAfterMs('12')).toBe(12_000)
    expect(parseRetryAfterMs('0')).toBe(1_000)
    expect(parseRetryAfterMs('999')).toBe(65_000)
    expect(parseRetryAfterMs(null, 2_500)).toBe(2_500)
  })

  it('retries 429 responses using Retry-After before succeeding', async () => {
    const sleeps: number[] = []
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response('rate limited', { status: 429, headers: { 'Retry-After': '3' } }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ url: 'https://cdn.test/file.mp4' }), { status: 200 }),
      )
    vi.stubGlobal('fetch', fetchMock)

    const url = await fetchDownloadUrl('tok', 'asset-1', null, undefined, {
      sleep: async (ms) => {
        sleeps.push(ms)
      },
    })

    expect(url).toBe('https://cdn.test/file.mp4')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(sleeps).toEqual([3_000])
  })

  it('returns the 429 response once maxRetries is exhausted', async () => {
    const sleeps: number[] = []
    const fetchMock = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(
          new Response('rate limited', { status: 429, headers: { 'Retry-After': '2' } }),
        ),
      )
    vi.stubGlobal('fetch', fetchMock)

    const res = await fetchWithRateLimitRetry(
      'http://localhost:8000/share/tok/assets',
      undefined,
      {
        maxRetries: 2,
        sleep: async (ms) => {
          sleeps.push(ms)
        },
      },
    )

    expect(res.status).toBe(429)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(sleeps).toEqual([2_000, 2_000])
  })
})
