import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api', () => {
  class ApiError extends Error {
    status: number
    detail: string
    constructor(status: number, detail: string) {
      super(detail)
      this.status = status
      this.detail = detail
    }
  }
  return { api: { post: vi.fn(), get: vi.fn() }, ApiError }
})

import { api } from '@/lib/api'
import { uploadAllParts } from '../upload-store'

// What each PUT answers, in order: an HTTP status, or 'network' for a dropped connection.
let puts: Array<number | 'network'>
let sent: number

class FakeXHR {
  status = 0
  statusText = ''
  upload: { onprogress: null | ((e: unknown) => void) } = { onprogress: null }
  onload: null | (() => void) = null
  onerror: null | (() => void) = null
  onabort: null | (() => void) = null
  open() {}
  setRequestHeader() {}
  getResponseHeader() {
    return '"etag"'
  }
  abort() {
    this.onabort?.()
  }
  send() {
    sent += 1
    const next = puts.shift() ?? 200
    queueMicrotask(() => {
      if (next === 'network') return this.onerror?.()
      this.status = next
      this.statusText = String(next)
      this.onload?.()
    })
  }
}

// uploadAllParts only reads size and slices; single 5 MB part for retry count assertions,
// plus a 2-part file for batch presign + concurrent upload ordering.
const singlePartFile = { size: 5 * 1024 * 1024, slice: () => new Blob(['x']) } as unknown as File
const twoPartFile = { size: 12 * 1024 * 1024, slice: () => new Blob(['x']) } as unknown as File

function upload(controller = new AbortController(), file: File = twoPartFile) {
  return uploadAllParts(file, 'raw/key', 'upload-1', controller, () => {})
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('XMLHttpRequest', FakeXHR)
  vi.mocked(api.post).mockImplementation(async (path: string, body?: unknown) => {
    if (path === '/upload/presign-parts') {
      const partNumbers = (body as { part_numbers: number[] }).part_numbers
      return {
        parts: partNumbers.map((part_number) => ({
          part_number,
          presigned_url: `https://s3.test/part-${part_number}`,
        })),
      }
    }
    return { presigned_url: 'https://s3.test/part' }
  })
  sent = 0
  puts = []
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('uploadAllParts retries', () => {
  it('batch-presigns multi-part uploads and retries transient failures with fresh URLs', async () => {
    puts = [503, 'network']
    const done = upload()
    await vi.advanceTimersByTimeAsync(60_000)
    await expect(done).resolves.toEqual([
      { PartNumber: 1, ETag: '"etag"' },
      { PartNumber: 2, ETag: '"etag"' },
    ])
    expect(sent).toBe(4)
    expect(api.post).toHaveBeenCalledWith('/upload/presign-parts', {
      s3_key: 'raw/key',
      upload_id: 'upload-1',
      part_numbers: [1, 2],
    })
    const retryPresigns = vi
      .mocked(api.post)
      .mock.calls.filter(([path]) => path === '/upload/presign-part')
    expect(retryPresigns).toHaveLength(2)
  })

  it('recovers with a fresh single-part URL when a pre-fetched batch URL expires with 403', async () => {
    puts = [403, 200, 200]
    const done = upload()
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(done).resolves.toEqual([
      { PartNumber: 1, ETag: '"etag"' },
      { PartNumber: 2, ETag: '"etag"' },
    ])
    expect(sent).toBe(3)
    const freshPresigns = vi
      .mocked(api.post)
      .mock.calls.filter(([path]) => path === '/upload/presign-part')
    expect(freshPresigns.length).toBeGreaterThanOrEqual(1)
  })

  it('does not retry a rejected request', async () => {
    puts = [403]
    await expect(upload(new AbortController(), singlePartFile)).rejects.toThrow('Part failed: 403')
    expect(sent).toBe(1)
  })

  it('gives up after 8 attempts on a part that keeps failing', async () => {
    puts = Array(20).fill(500)
    const done = upload(new AbortController(), singlePartFile)
    const settled = expect(done).rejects.toThrow('Part failed: 500')
    await vi.advanceTimersByTimeAsync(600_000)
    await settled
    expect(sent).toBe(8)
  })

  it('never retries a cancel', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(upload(controller)).rejects.toMatchObject({ name: 'AbortError' })
    expect(sent).toBe(0)
  })
})
