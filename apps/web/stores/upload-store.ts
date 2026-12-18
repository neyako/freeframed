import { create, type StateCreator } from 'zustand'
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware'
import { api, ApiError } from '@/lib/api'
import type { AssetResponse } from '@/types'

const SMALL_CHUNK_SIZE = 10 * 1024 * 1024
const LARGE_CHUNK_SIZE = 32 * 1024 * 1024
const LARGE_FILE_THRESHOLD = 200 * 1024 * 1024
const UPLOAD_CONCURRENCY = 4
const PRESIGN_BATCH_SIZE = 32
const PRESIGN_MAX_AGE_MS = 45 * 60 * 1000

function chunkSizeForFile(fileSize: number): number {
  return fileSize > LARGE_FILE_THRESHOLD ? LARGE_CHUNK_SIZE : SMALL_CHUNK_SIZE
}

interface PutPartResult {
  etag: string
}

/**
 * A failure that repeating cannot fix: a 4xx from storage means the request
 * itself was rejected (bad signature, expired URL, wrong length) and every
 * further attempt is rejected the same way. 408 and 429 invite a retry.
 */
interface PartUploadError extends Error {
  permanent?: boolean
}

function isPermanentStatus(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 429
}

/**
 * PUT a single multipart chunk (or a whole small file) with byte-level progress.
 * `onProgress` receives the fraction (0..1) of THIS body uploaded so far.
 * Pass `contentType` when the presigned URL signs it.
 */
export function putPartWithProgress(
  url: string,
  chunk: Blob,
  signal: AbortSignal,
  onProgress: (fraction: number) => void,
  contentType?: string,
): Promise<PutPartResult> {
  return new Promise<PutPartResult>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Upload cancelled', 'AbortError'))
      return
    }
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', url)
    if (contentType) xhr.setRequestHeader('Content-Type', contentType)
    const onAbort = () => xhr.abort()
    signal.addEventListener('abort', onAbort, { once: true })
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total)
    }
    xhr.onload = () => {
      signal.removeEventListener('abort', onAbort)
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve({ etag: xhr.getResponseHeader('ETag') ?? '' })
      } else {
        const error: PartUploadError = new Error(`Part failed: ${xhr.status} ${xhr.statusText}`)
        error.permanent = isPermanentStatus(xhr.status)
        reject(error)
      }
    }
    xhr.onerror = () => {
      signal.removeEventListener('abort', onAbort)
      reject(new Error('Part failed: network error'))
    }
    xhr.onabort = () => {
      signal.removeEventListener('abort', onAbort)
      reject(new DOMException('Upload cancelled', 'AbortError'))
    }
    xhr.send(chunk)
  })
}

const PART_MAX_ATTEMPTS = 8 // per part, including the first try
const PART_RETRY_BASE_MS = 2000 // 2s, 4s, 8s ... about 254s of tolerance per part

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError'
}

/** Whether another attempt could change the outcome. */
function isRetryable(err: unknown): boolean {
  if ((err as PartUploadError)?.permanent) return false
  // A rejected presign request (bad session, upload gone) fails the same way again
  if (err instanceof ApiError) return !isPermanentStatus(err.status)
  return true
}

/**
 * Uploads one part, retrying with exponential backoff and jitter. A large file
 * is hundreds of PUTs; one transient 5xx or a brief network drop used to fail
 * the whole upload and throw away everything already sent. The presigned URL is
 * fetched on every attempt because it expires after an hour and a long upload
 * can outlive a URL fetched before a long backoff. A cancel is never retried.
 */
interface CachedPartUrl {
  url: string
  fetchedAt: number
}

class LazyPartUrlCache {
  private readonly cache = new Map<number, CachedPartUrl>()
  private batchDisabled = false
  private inflight: Promise<void> | null = null

  constructor(
    private readonly s3Key: string,
    private readonly uploadId: string,
    private readonly totalChunks: number,
  ) {}

  invalidate(): void {
    this.cache.clear()
  }

  async getFresh(partNumber: number): Promise<string | undefined> {
    if (this.totalChunks <= 1 || this.batchDisabled) return undefined

    const now = Date.now()
    const hit = this.cache.get(partNumber)
    if (hit && now - hit.fetchedAt < PRESIGN_MAX_AGE_MS) {
      return hit.url
    }

    if (this.inflight) {
      await this.inflight
      const afterWait = this.cache.get(partNumber)
      if (afterWait && Date.now() - afterWait.fetchedAt < PRESIGN_MAX_AGE_MS) {
        return afterWait.url
      }
    }

    const batchStart = partNumber
    const batchEnd = Math.min(this.totalChunks, batchStart + PRESIGN_BATCH_SIZE - 1)
    const partNumbers: number[] = []
    for (let n = batchStart; n <= batchEnd; n++) partNumbers.push(n)

    let resolveInflight: () => void = () => {}
    this.inflight = new Promise<void>((resolve) => {
      resolveInflight = resolve
    })

    try {
      const res = await api.post<{ parts?: Array<{ part_number: number; presigned_url: string }> }>(
        '/upload/presign-parts',
        { s3_key: this.s3Key, upload_id: this.uploadId, part_numbers: partNumbers },
      )
      if (!Array.isArray(res?.parts) || res.parts.length === 0) {
        this.batchDisabled = true
        return undefined
      }
      const fetchedAt = Date.now()
      for (const item of res.parts) {
        if (item?.presigned_url) {
          this.cache.set(item.part_number, { url: item.presigned_url, fetchedAt })
        }
      }
      return this.cache.get(partNumber)?.url
    } catch (err) {
      if (err instanceof ApiError && isPermanentStatus(err.status) && err.status !== 404 && err.status !== 405) {
        throw err
      }
      this.batchDisabled = true
      return undefined
    } finally {
      this.inflight = null
      resolveInflight()
    }
  }
}

async function uploadPart(
  file: File,
  s3Key: string,
  uploadId: string,
  partNumber: number,
  chunkSize: number,
  urlCache: LazyPartUrlCache,
  signal: AbortSignal,
  onFraction: (fraction: number) => void,
): Promise<string> {
  const start = (partNumber - 1) * chunkSize
  const chunk = file.slice(start, Math.min(start + chunkSize, file.size))
  let lastError: unknown

  for (let attempt = 1; attempt <= PART_MAX_ATTEMPTS; attempt++) {
    let usedPrefetched = false
    try {
      let presignedUrl: string | undefined
      if (attempt === 1) {
        presignedUrl = await urlCache.getFresh(partNumber)
        usedPrefetched = Boolean(presignedUrl)
      }
      if (!presignedUrl) {
        const res = await api.post<{ presigned_url: string }>('/upload/presign-part', {
          s3_key: s3Key,
          upload_id: uploadId,
          part_number: partNumber,
        })
        presignedUrl = res.presigned_url
      }
      const { etag } = await putPartWithProgress(presignedUrl, chunk, signal, onFraction)
      return etag
    } catch (err) {
      if (signal.aborted || isAbortError(err)) throw err
      if (usedPrefetched && (err as PartUploadError)?.permanent && attempt < PART_MAX_ATTEMPTS) {
        urlCache.invalidate()
        lastError = err
        continue
      }
      if (!isRetryable(err)) throw err
      lastError = err
      if (attempt === PART_MAX_ATTEMPTS) break
      const delay = PART_RETRY_BASE_MS * 2 ** (attempt - 1) + Math.random() * 250
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
  }
  throw lastError
}

export async function uploadAllParts(
  file: File,
  s3Key: string,
  uploadId: string,
  controller: AbortController,
  onProgress: (percent: number) => void,
): Promise<Array<{ PartNumber: number; ETag: string }>> {
  if (controller.signal.aborted) {
    throw new DOMException('Upload cancelled', 'AbortError')
  }

  const chunkSize = chunkSizeForFile(file.size)
  const totalChunks = Math.max(1, Math.ceil(file.size / chunkSize))
  const urlCache = new LazyPartUrlCache(s3Key, uploadId, totalChunks)

  const batchController = new AbortController()
  const onOuterAbort = () => batchController.abort()
  controller.signal.addEventListener('abort', onOuterAbort, { once: true })

  const partFractions = new Float64Array(totalChunks)
  let lastReportedPercent = -1
  const reportProgress = () => {
    let sum = 0
    for (let i = 0; i < totalChunks; i++) sum += partFractions[i]
    const percent = Math.round((sum / totalChunks) * 95)
    if (percent > lastReportedPercent) {
      lastReportedPercent = percent
      onProgress(percent)
    }
  }

  const results: Array<{ PartNumber: number; ETag: string } | undefined> = new Array(totalChunks)
  let nextIdx = 0
  let firstError: unknown = null

  const workerCount = Math.min(UPLOAD_CONCURRENCY, totalChunks)
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      if (batchController.signal.aborted || firstError !== null) return
      const idx = nextIdx++
      if (idx >= totalChunks) return
      const partNumber = idx + 1
      try {
        const etag = await uploadPart(
          file,
          s3Key,
          uploadId,
          partNumber,
          chunkSize,
          urlCache,
          batchController.signal,
          (fraction) => {
            partFractions[idx] = fraction
            reportProgress()
          },
        )
        partFractions[idx] = 1
        reportProgress()
        results[idx] = { PartNumber: partNumber, ETag: etag }
      } catch (err) {
        if (firstError === null) {
          firstError = err
          batchController.abort()
        }
        return
      }
    }
  })

  try {
    await Promise.all(workers)
  } finally {
    controller.signal.removeEventListener('abort', onOuterAbort)
  }

  if (controller.signal.aborted) {
    throw new DOMException('Upload cancelled', 'AbortError')
  }
  if (firstError !== null) {
    throw firstError
  }

  return results as Array<{ PartNumber: number; ETag: string }>
}

/**
 * Keeps the screen awake while an upload runs. An upload lives entirely in the
 * browser tab: when a phone locks or a machine sleeps mid-transfer the loop
 * pushing parts dies with it, and nothing runs afterwards, so the version is
 * left at "uploading" with the multipart still open.
 *
 * Best-effort: without HTTPS, in low-power mode or in a browser without the API
 * there is no lock, and that is no reason to refuse an upload. Reference-counted
 * because several uploads run at once; released when the last one finishes.
 */
let wakeLock: WakeLockSentinel | null = null
let wakeLockPending: Promise<void> | null = null
let wakeLockHolders = 0

function acquireWakeLock(): void {
  // Dropping several files starts several uploads in the same tick; without the
  // pending guard each would request its own sentinel and only the last would be
  // tracked, leaving the rest held for the life of the page.
  if (wakeLock || wakeLockPending) return
  if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return

  wakeLockPending = (async () => {
    try {
      const sentinel = await navigator.wakeLock.request('screen')
      if (wakeLockHolders === 0) {
        // Every upload finished while the request was in flight.
        void sentinel.release().catch(() => {})
        return
      }
      wakeLock = sentinel
      // The browser drops the lock by itself when the tab is hidden.
      sentinel.addEventListener('release', () => {
        if (wakeLock === sentinel) wakeLock = null
      })
    } catch {
      // Not having a wake lock is not an upload error.
    } finally {
      wakeLockPending = null
    }
  })()
}

/** Exported for tests. */
export function retainWakeLock(): void {
  wakeLockHolders += 1
  acquireWakeLock()
}

/** Exported for tests. */
export function releaseWakeLock(): void {
  wakeLockHolders = Math.max(0, wakeLockHolders - 1)
  if (wakeLockHolders > 0) return
  const held = wakeLock
  wakeLock = null
  void held?.release().catch(() => {})
}

// Returning to the foreground needs a fresh lock: the one dropped on hide is dead.
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && wakeLockHolders > 0) acquireWakeLock()
  })
}

const HISTORY_PAGE_SIZE = 20

export type UploadStatus = 'pending' | 'uploading' | 'processing' | 'complete' | 'failed' | 'cancelled'
export type UploadSource = 'quick-share'

interface StartUploadOptions {
  source?: UploadSource
}

export interface UploadFile {
  id: string
  fileName: string
  fileSize: number
  fileType: string
  projectId: string
  projectName?: string
  assetName: string
  progress: number
  processingProgress: number
  status: UploadStatus
  error?: string
  assetId?: string
  versionId?: string
  uploadId?: string
  source?: UploadSource
  createdAt: number // timestamp for grouping
}

export function getUploadDisplayProgress(
  upload: Pick<UploadFile, 'status' | 'progress' | 'processingProgress'>,
): number {
  return upload.status === 'processing' ? upload.processingProgress : upload.progress
}

export function isQuickShareUpload(upload: Pick<UploadFile, 'source'>): boolean {
  return upload.source === 'quick-share'
}

interface InitiateResponse {
  upload_id: string
  s3_key: string
  asset_id: string
  version_id: string
}

interface VersionInitiateResponse {
  upload_id: string
  s3_key: string
  asset_id: string
  version_id: string
}

// AbortControllers for cancellation
const abortControllers: Record<string, AbortController> = {}

interface UploadStore {
  files: UploadFile[]
  panelOpen: boolean
  historyLoaded: boolean
  historyHasMore: boolean
  historyLoading: boolean
  historySkip: number
  setPanelOpen: (open: boolean) => void
  togglePanel: () => void
  startUpload: (file: File, projectId: string, assetName: string, projectName?: string, folderId?: string | null, options?: StartUploadOptions) => string
  startVersionUpload: (file: File, assetId: string, assetName: string, projectId: string) => string
  cancelUpload: (fileId: string) => void
  removeFile: (fileId: string) => void
  clearCompleted: () => void
  fetchHistory: () => Promise<void>
  fetchMoreHistory: () => Promise<void>
  // SSE-driven processing updates
  updateProcessingProgress: (assetId: string, percent: number) => void
  markProcessingComplete: (assetId: string) => void
  markProcessingFailed: (assetId: string, error: string) => void
  // Fallback poll: re-check processing items from backend (catches missed SSE events)
  refreshProcessingItems: () => Promise<void>
}

function mapProcessingStatus(status: string): UploadStatus {
  switch (status) {
    case 'uploading': return 'uploading'
    case 'processing': return 'processing'
    case 'ready': return 'complete'
    case 'failed': return 'failed'
    default: return 'complete'
  }
}

function mimeFromAssetType(assetType: string): string {
  switch (assetType) {
    case 'video': return 'video/mp4'
    case 'audio': return 'audio/mpeg'
    case 'image': return 'image/jpeg'
    default: return 'application/octet-stream'
  }
}

function mergeHistoryAssets(existing: UploadFile[], assets: AssetResponse[]): UploadFile[] {
  const existingAssetIds = new Set(existing.map((f) => f.assetId).filter(Boolean))
  const newFiles: UploadFile[] = assets
    .filter((a) => a.latest_version && !existingAssetIds.has(a.id))
    .map((a) => {
      const v = a.latest_version!
      const file = v.files?.[0]
      return {
        id: `history-${a.id}`,
        fileName: file?.original_filename ?? a.name,
        fileSize: file?.file_size_bytes ?? 0,
        fileType: file?.mime_type ?? mimeFromAssetType(a.asset_type),
        projectId: a.project_id,
        assetName: a.name,
        progress: 100,
        processingProgress: v.processing_status === 'ready' ? 100 : 0,
        status: mapProcessingStatus(v.processing_status),
        assetId: a.id,
        versionId: v.id,
        createdAt: new Date(v.created_at).getTime(),
      }
    })
  return [...existing, ...newFiles]
}

async function runMultipartUpload(
  id: string,
  file: File,
  updateFile: (patch: Partial<UploadFile>) => void,
  initiate: () => Promise<InitiateResponse>,
): Promise<void> {
  const controller = new AbortController()
  abortControllers[id] = controller
  let upload_id: string | undefined
  let s3_key: string | undefined
  let version_id: string | undefined

  retainWakeLock()
  try {
    updateFile({ status: 'uploading' })
    const initRes = await initiate()
    upload_id = initRes.upload_id
    s3_key = initRes.s3_key
    version_id = initRes.version_id
    const asset_id = initRes.asset_id

    updateFile({ uploadId: upload_id, assetId: asset_id, versionId: version_id })

    const parts = await uploadAllParts(file, s3_key, upload_id, controller, (percent) =>
      updateFile({ progress: percent }),
    )

    await api.post('/upload/complete', {
      s3_key,
      upload_id,
      asset_id,
      version_id,
      parts,
    })

    const isMedia =
      file.type.startsWith('video/') ||
      file.type.startsWith('audio/') ||
      file.type.startsWith('image/')
    updateFile({
      progress: 100,
      status: isMedia ? 'processing' : 'complete',
      processingProgress: 0,
    })
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      updateFile({ status: 'cancelled', progress: 0 })
    } else {
      updateFile({
        status: 'failed',
        error: err instanceof Error ? err.message : 'Upload failed',
      })
    }
    if (upload_id && s3_key && version_id) {
      api.post('/upload/abort', { s3_key, upload_id, version_id }).catch(() => {})
    }
  } finally {
    releaseWakeLock()
    delete abortControllers[id]
  }
}

const storeCreator: StateCreator<UploadStore, [['zustand/persist', unknown]]> = (set, get) => ({
  files: [],
  panelOpen: false,
  historyLoaded: false,
  historyHasMore: true,
  historyLoading: false,
  historySkip: 0,

  setPanelOpen: (open) => set({ panelOpen: open }),
  togglePanel: () => set((s) => ({ panelOpen: !s.panelOpen })),

  startUpload: (file, projectId, assetName, projectName, folderId, options) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    const entry: UploadFile = {
      id,
      fileName: file.name,
      fileSize: file.size,
      fileType: file.type,
      projectId,
      projectName,
      assetName,
      progress: 0,
      processingProgress: 0,
      status: 'pending',
      createdAt: Date.now(),
      ...(options?.source ? { source: options.source } : {}),
    }

    // Quick share shows its own progress on Home; opening the panel there
    // would only dim the page behind a panel that stays hidden
    set((s) => ({ files: [entry, ...s.files], panelOpen: isQuickShareUpload(entry) ? s.panelOpen : true }))

    void runMultipartUpload(
      id,
      file,
      (patch) =>
        set((s) => {
          const existing = s.files.find((f) => f.id === id)
          if (!existing) return s
          const changed = (Object.keys(patch) as Array<keyof UploadFile>).some(
            (key) => existing[key] !== patch[key],
          )
          if (!changed) return s
          return { files: s.files.map((f) => (f.id === id ? { ...f, ...patch } : f)) }
        }),
      () =>
        api.post<InitiateResponse>('/upload/initiate', {
          project_id: projectId,
          asset_name: assetName,
          original_filename: file.name,
          file_size_bytes: file.size,
          mime_type: file.type,
          folder_id: folderId ?? null,
        }),
    )

    return id
  },

  startVersionUpload: (file, assetId, assetName, projectId) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    const entry: UploadFile = {
      id,
      fileName: file.name,
      fileSize: file.size,
      fileType: file.type,
      projectId,
      assetName,
      progress: 0,
      processingProgress: 0,
      status: 'pending',
      assetId,
      createdAt: Date.now(),
    }
    set((s) => ({ files: [entry, ...s.files], panelOpen: true }))

    void runMultipartUpload(
      id,
      file,
      (patch) =>
        set((s) => {
          const existing = s.files.find((f) => f.id === id)
          if (!existing) return s
          const changed = (Object.keys(patch) as Array<keyof UploadFile>).some(
            (key) => existing[key] !== patch[key],
          )
          if (!changed) return s
          return { files: s.files.map((f) => (f.id === id ? { ...f, ...patch } : f)) }
        }),
      async () => {
        const res = await api.post<VersionInitiateResponse>(`/assets/${assetId}/versions`, {
          project_id: projectId,
          asset_name: assetName,
          original_filename: file.name,
          file_size_bytes: file.size,
          mime_type: file.type,
        })
        return { ...res, asset_id: assetId }
      },
    )

    return id
  },

  cancelUpload: (fileId) => {
    abortControllers[fileId]?.abort()
    set((s) => ({
      files: s.files.map((f) =>
        f.id === fileId ? { ...f, status: 'cancelled' as const, progress: 0 } : f,
      ),
    }))
  },

  removeFile: (fileId) => {
    set((s) => ({ files: s.files.filter((f) => f.id !== fileId) }))
  },

  clearCompleted: () => {
    set((s) => ({ files: s.files.filter((f) => f.status !== 'complete') }))
  },

  fetchHistory: async () => {
    if (get().historyLoaded) return
    set({ historyLoading: true })
    try {
      const assets = await api.get<AssetResponse[]>(`/me/assets?filter=owned&skip=0&limit=${HISTORY_PAGE_SIZE}`)
      const merged = mergeHistoryAssets(get().files, assets)
      set({
        historyLoaded: true,
        historyLoading: false,
        historySkip: HISTORY_PAGE_SIZE,
        historyHasMore: assets.length >= HISTORY_PAGE_SIZE,
        files: merged,
      })
    } catch {
      set({ historyLoaded: true, historyLoading: false })
    }
  },

  fetchMoreHistory: async () => {
    const { historyHasMore, historyLoading, historySkip } = get()
    if (!historyHasMore || historyLoading) return
    set({ historyLoading: true })
    try {
      const assets = await api.get<AssetResponse[]>(`/me/assets?filter=owned&skip=${historySkip}&limit=${HISTORY_PAGE_SIZE}`)
      const merged = mergeHistoryAssets(get().files, assets)
      set((s) => ({
        historyLoading: false,
        historySkip: s.historySkip + HISTORY_PAGE_SIZE,
        historyHasMore: assets.length >= HISTORY_PAGE_SIZE,
        files: merged,
      }))
    } catch {
      set({ historyLoading: false })
    }
  },

  updateProcessingProgress: (assetId, percent) => {
    set((s) => ({
      files: s.files.map((f) =>
        f.assetId === assetId && f.status === 'processing'
          ? { ...f, processingProgress: percent }
          : f,
      ),
    }))
  },

  markProcessingComplete: (assetId) => {
    set((s) => ({
      files: s.files.map((f) =>
        f.assetId === assetId && f.status === 'processing'
          ? { ...f, status: 'complete' as const, processingProgress: 100 }
          : f,
      ),
    }))
  },

  markProcessingFailed: (assetId, error) => {
    set((s) => ({
      files: s.files.map((f) =>
        f.assetId === assetId && f.status === 'processing'
          ? { ...f, status: 'failed' as const, error }
          : f,
      ),
    }))
  },

  refreshProcessingItems: async () => {
    const processingFiles = get().files.filter((f) => f.status === 'processing' && f.assetId)
    if (!processingFiles.length) return
    try {
      const results = await Promise.all(
        processingFiles.map((f) =>
          api.get<AssetResponse>(`/assets/${f.assetId}`).catch((err) =>
            // Deleted asset: stop polling it. Other errors: retry next tick.
            err instanceof ApiError && err.status === 404 ? ('gone' as const) : null,
          ),
        ),
      )
      set((s) => ({
        files: s.files.map((f) => {
          if (f.status !== 'processing' || !f.assetId) return f
          const idx = processingFiles.findIndex((pf) => pf.assetId === f.assetId)
          const asset = idx >= 0 ? results[idx] : null
          if (asset === 'gone') return { ...f, status: 'failed' as const, error: 'Asset was deleted' }
          if (!asset?.latest_version) return f
          const status = mapProcessingStatus(asset.latest_version.processing_status)
          if (status === 'processing') return f
          return { ...f, status, processingProgress: status === 'complete' ? 100 : 0 }
        }),
      }))
    } catch {
      // SSE is the primary mechanism; ignore poll errors
    }
  },
})

let lastPersistedUploads: string | null = null

const dedupedStorage: StateStorage = {
  getItem: (name) => {
    if (typeof window === 'undefined') return null
    const val = window.localStorage.getItem(name)
    lastPersistedUploads = val
    return val
  },
  setItem: (name, value) => {
    if (typeof window === 'undefined') return
    if (value === lastPersistedUploads) return
    lastPersistedUploads = value
    window.localStorage.setItem(name, value)
  },
  removeItem: (name) => {
    if (typeof window === 'undefined') return
    lastPersistedUploads = null
    window.localStorage.removeItem(name)
  },
}

export const useUploadStore = create<UploadStore>()(
  persist(storeCreator, {
    name: 'ff-uploads',
    storage: createJSONStorage(() => dedupedStorage),
    partialize: (state: UploadStore) => ({
      files: state.files.filter(
        (f: UploadFile) => f.status === 'failed' || f.status === 'cancelled',
      ),
    }),
  }),
)
