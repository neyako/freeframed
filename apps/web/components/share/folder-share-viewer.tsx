'use client'

import * as React from 'react'
import dynamic from 'next/dynamic'
import {
  Folder,
  File,
  Download,
  Search,
  ChevronRight,
  ChevronDown,
  Image as ImageIcon,
  Video,
  Music,
  MessageSquare,
  PanelRightClose,
  PanelRightOpen,
  X,
} from 'lucide-react'
import { cn, formatBytes } from '@/lib/utils'
import { Wordmark } from '@/components/shared/wordmark'
import { avatarGray } from '@/lib/avatar'
import { clearTokens } from '@/lib/auth'
import { useBrandingStore } from '@/stores/branding-store'
import { Linkified } from '@/components/review/linkified'
import {
  API_URL,
  fetchDownloadUrl,
  fetchWithRateLimitRetry,
  handleDownload,
  triggerDownload,
  type RateLimitRetryOptions,
} from './share-stream'
import type {
  ShareLinkAppearance,
  SharePermission,
  FolderShareAssetsResponse,
  FolderShareAssetItem,
  FolderShareSubfolder,
} from '@/types'

const ShareReviewScreen = dynamic(
  () => import('./share-review-screen').then((m) => m.ShareReviewScreen),
  {
    ssr: false,
    loading: () => (
      <div className="flex items-center justify-center h-dvh bg-bg-primary">
        <span className="text-[13px] text-text-tertiary">Loading…</span>
      </div>
    ),
  },
)

// ─── Constants ────────────────────────────────────────────────────────────────

const DOWNLOAD_ALL_PAGE_SIZE = 500
const DOWNLOAD_TRIGGER_DELAY_MS = 800
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/

// ─── Types ────────────────────────────────────────────────────────────────────

interface FolderShareViewerProps {
  token: string
  shareSession?: string | null
  folderName: string
  title: string
  createdByName?: string | null
  viewerName?: string | null
  permission: SharePermission
  allowDownload: boolean
  appearance?: ShareLinkAppearance | null
  /** Watermark fallback text (viewer identity or link title); null = off */
  watermark: string | null
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatFileSize(bytes: number | null): string {
  return bytes == null ? '-' : formatBytes(bytes)
}

function formatShortDate(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  })
}

function formatFullDate(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = Math.floor(seconds % 60)
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function getAssetTypeIcon(assetType: string): React.ElementType {
  switch (assetType) {
    case 'video': return Video
    case 'audio': return Music
    case 'image': return ImageIcon
    default: return File
  }
}

// ─── Download handler ─────────────────────────────────────────────────────────

export interface DownloadAllResult {
  readonly attempted: number
  readonly downloaded: number
  readonly failedAssets: { id: string; name: string }[]
  readonly traversalFailed: boolean
}

export interface DownloadAllOptions extends RateLimitRetryOptions {
  readonly downloadDelayMs?: number
  readonly trigger?: (url: string) => void
}

function defaultDelay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function collectAllAssetsRecursive(
  token: string,
  folderId: string | null,
  shareSession?: string | null,
  retryOpts?: RateLimitRetryOptions,
  visitedFolders = new Set<string>(),
): Promise<{ id: string; name: string }[]> {
  const sp = shareSession ? `&share_session=${encodeURIComponent(shareSession)}` : ''
  const folderParam = folderId ? `folder_id=${folderId}&` : ''
  const visitKey = folderId ?? '__root__'
  if (visitedFolders.has(visitKey)) return []
  visitedFolders.add(visitKey)

  const fetchPage = async (
    assetPage: number,
    assetPerPage: number,
    subfolderPage: number,
    subfolderPerPage: number,
  ): Promise<FolderShareAssetsResponse> => {
    const url =
      `${API_URL}/share/${token}/assets?${folderParam}` +
      `page=${assetPage}&per_page=${assetPerPage}` +
      `&subfolder_page=${subfolderPage}&subfolder_per_page=${subfolderPerPage}${sp}`
    const res = await fetchWithRateLimitRetry(url, { credentials: 'include' }, retryOpts)
    if (!res.ok) {
      throw new Error(`Failed to list folder contents (${res.status})`)
    }
    return (await res.json()) as FolderShareAssetsResponse
  }

  const first = await fetchPage(1, DOWNLOAD_ALL_PAGE_SIZE, 1, DOWNLOAD_ALL_PAGE_SIZE)
  const items: { id: string; name: string }[] = []
  const seenAssetIds = new Set<string>()
  const appendAssets = (batch: FolderShareAssetItem[] | undefined) => {
    for (const a of batch ?? []) {
      if (seenAssetIds.has(a.id)) continue
      seenAssetIds.add(a.id)
      items.push({ id: a.id, name: a.name })
    }
  }
  appendAssets(first.assets)

  // Follow asset continuation pages when a folder holds more than DOWNLOAD_ALL_PAGE_SIZE assets.
  let assetPage = 1
  const totalAssets = first.total ?? items.length
  const expectedSubfoldersTotal = first.subfolders_total
  const assertTotalsUnchanged = (next: FolderShareAssetsResponse) => {
    if (next.total != null && next.total !== totalAssets) {
      throw new Error('Folder asset list changed while preparing download')
    }
    if (
      expectedSubfoldersTotal != null &&
      next.subfolders_total != null &&
      next.subfolders_total !== expectedSubfoldersTotal
    ) {
      throw new Error('Folder subfolder list changed while preparing download')
    }
  }

  while (items.length < totalAssets) {
    assetPage += 1
    const next = await fetchPage(assetPage, DOWNLOAD_ALL_PAGE_SIZE, 1, 1)
    assertTotalsUnchanged(next)
    if (!next.assets || next.assets.length === 0) {
      throw new Error('Folder asset list ended before expected total')
    }
    const before = items.length
    appendAssets(next.assets)
    if (items.length === before) {
      throw new Error('Folder asset list shifted while preparing download')
    }
  }

  // Follow subfolder continuation pages so folders beyond the 500-child page boundary are included.
  const subfolders: { id: string }[] = []
  const seenSubfolderIds = new Set<string>()
  const appendSubfolders = (batch: FolderShareSubfolder[] | undefined) => {
    for (const sf of batch ?? []) {
      if (seenSubfolderIds.has(sf.id)) continue
      seenSubfolderIds.add(sf.id)
      subfolders.push({ id: sf.id })
    }
  }
  appendSubfolders(first.subfolders)

  let subfolderPage = 1
  let hasMoreSubfolders = Boolean(
    first.has_more_subfolders ||
      (expectedSubfoldersTotal != null && subfolders.length < expectedSubfoldersTotal),
  )
  while (hasMoreSubfolders) {
    subfolderPage += 1
    const next = await fetchPage(1, 1, subfolderPage, DOWNLOAD_ALL_PAGE_SIZE)
    assertTotalsUnchanged(next)
    if (!next.subfolders || next.subfolders.length === 0) {
      throw new Error('Folder subfolder list ended before expected total')
    }
    const before = subfolders.length
    appendSubfolders(next.subfolders)
    if (subfolders.length === before) {
      throw new Error('Folder subfolder list shifted while preparing download')
    }
    hasMoreSubfolders = Boolean(
      next.has_more_subfolders ||
        (expectedSubfoldersTotal != null && subfolders.length < expectedSubfoldersTotal),
    )
  }

  for (const sub of subfolders) {
    const nested = await collectAllAssetsRecursive(
      token,
      sub.id,
      shareSession,
      retryOpts,
      visitedFolders,
    )
    for (const item of nested) {
      if (seenAssetIds.has(item.id)) continue
      seenAssetIds.add(item.id)
      items.push(item)
    }
  }

  return items
}

export async function handleDownloadAll(
  token: string,
  folderId: string | null,
  shareSession?: string | null,
  opts: DownloadAllOptions = {},
): Promise<DownloadAllResult> {
  const sleep = opts.sleep ?? defaultDelay
  const trigger = opts.trigger ?? triggerDownload
  const downloadDelayMs = opts.downloadDelayMs ?? DOWNLOAD_TRIGGER_DELAY_MS
  const retryOpts: RateLimitRetryOptions = {
    maxRetries: opts.maxRetries,
    sleep,
  }

  let allAssets: { id: string; name: string }[]
  try {
    allAssets = await collectAllAssetsRecursive(token, folderId, shareSession, retryOpts)
  } catch {
    return { attempted: 0, downloaded: 0, failedAssets: [], traversalFailed: true }
  }

  // Fetch download URLs sequentially right before triggering each download so
  // concurrency stays bounded at 1, downloads start immediately, and the
  // 800ms browser pacing delay keeps traffic below the 120/min stream limit.
  const failedAssets: { id: string; name: string }[] = []
  let downloaded = 0
  for (let i = 0; i < allAssets.length; i++) {
    const asset = allAssets[i]
    const url = await fetchDownloadUrl(token, asset.id, shareSession, undefined, retryOpts)
    if (!url) {
      failedAssets.push(asset)
      continue
    }
    trigger(url)
    downloaded += 1
    if (i < allAssets.length - 1 && downloadDelayMs > 0) {
      await sleep(downloadDelayMs)
    }
  }

  return {
    attempted: allAssets.length,
    downloaded,
    failedAssets,
    traversalFailed: false,
  }
}

// ─── Subfolder Card ───────────────────────────────────────────────────────────

interface SubfolderCardProps {
  subfolder: FolderShareSubfolder
  onClick: (subfolder: FolderShareSubfolder) => void
}

function SubfolderCard({ subfolder, onClick }: SubfolderCardProps) {
  const thumbs = subfolder.thumbnail_urls ?? []

  return (
    <button
      className="group flex flex-col rounded-lg border border-border bg-bg-tertiary overflow-hidden text-left transition-all cursor-pointer hover:border-border-focus hover:bg-bg-hover"
      onClick={() => onClick(subfolder)}
    >
      {/* Thumbnail area */}
      <div className="w-full aspect-[16/10] relative overflow-hidden bg-bg-tertiary">
        {thumbs.length === 0 ? (
          <div className="absolute inset-0 flex items-center justify-center">
            <Folder className="h-10 w-10 text-text-tertiary" />
          </div>
        ) : thumbs.length === 1 ? (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img
            src={thumbs[0]}
            alt={subfolder.name}
            className="absolute inset-0 h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
            onError={(e) => { (e.target as HTMLImageElement).style.display = 'none' }}
          />
        ) : (
          <div className={cn(
            'absolute inset-0 grid gap-[1px]',
            thumbs.length === 2 && 'grid-cols-2',
            thumbs.length >= 3 && 'grid-cols-2 grid-rows-2',
          )}>
            {thumbs.slice(0, 4).map((url, i) => (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                key={i}
                src={url}
                alt=""
                className={cn(
                  'h-full w-full object-cover',
                  thumbs.length === 3 && i === 0 && 'row-span-2',
                )}
                onError={(e) => { (e.target as HTMLImageElement).style.display = 'none' }}
              />
            ))}
          </div>
        )}
      </div>

      {/* Info */}
      <div className="px-3 py-2.5">
        <p className="text-sm font-medium text-text-primary truncate">{subfolder.name}</p>
        <p className="text-xs text-text-tertiary mt-0.5">
          {subfolder.item_count} {subfolder.item_count === 1 ? 'Item' : 'Items'}
        </p>
      </div>
    </button>
  )
}

// ─── Asset Grid Card ─────────────────────────────────────────────────────────

interface AssetGridCardProps {
  asset: FolderShareAssetItem
  allowDownload: boolean
  token: string
  shareSession?: string | null
  isSelected: boolean
  onSelect: (asset: FolderShareAssetItem) => void
  onOpen: (asset: FolderShareAssetItem) => void
  aspectClass?: string
  thumbnailScale?: 'fit' | 'fill'
  showCardInfo?: boolean
}

function AssetGridCard({
  asset,
  allowDownload,
  token,
  shareSession,
  isSelected,
  onSelect,
  onOpen,
  aspectClass = 'aspect-[16/10]',
  thumbnailScale = 'fill',
  showCardInfo = true,
}: AssetGridCardProps) {
  const TypeIcon = getAssetTypeIcon(asset.asset_type)
  const [imgError, setImgError] = React.useState(false)

  return (
    <div
      className={cn(
        'group flex flex-col rounded-lg border overflow-hidden transition-all cursor-pointer',
        isSelected
          ? 'border-accent/60 ring-1 ring-accent/40'
          : 'border-border hover:border-border-focus',
        'bg-bg-tertiary hover:bg-bg-hover',
      )}
      onClick={() => onSelect(asset)}
      onDoubleClick={() => onOpen(asset)}
    >
      {/* Thumbnail */}
      <div className={cn(aspectClass, 'w-full relative overflow-hidden bg-bg-tertiary')}>
        {asset.thumbnail_url && !imgError ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={asset.thumbnail_url}
            alt={asset.name}
            className={cn(
              'h-full w-full transition-transform duration-200 group-hover:scale-[1.02]',
              thumbnailScale === 'fit' ? 'object-contain' : 'object-cover',
            )}
            onError={() => setImgError(true)}
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-md bg-bg-hover text-text-secondary">
              <TypeIcon className="h-7 w-7" />
            </div>
          </div>
        )}

        {/* Comment count badge — bottom left */}
        {asset.comment_count > 0 && (
          <div className="absolute bottom-2 left-2 flex items-center gap-1 bg-bg-primary/90 rounded-md px-1.5 py-0.5">
            <MessageSquare className="h-3 w-3 text-text-primary" />
            <span className="text-[10px] font-medium text-text-primary">{asset.comment_count}</span>
          </div>
        )}

        {/* Duration badge — bottom right (video/audio) */}
        {asset.duration_seconds != null && asset.duration_seconds > 0 && (
          <div className="absolute bottom-2 right-2 bg-bg-primary/90 rounded-md px-1.5 py-0.5">
            <span className="text-[10px] font-medium text-text-primary tabular-nums">
              {formatDuration(asset.duration_seconds)}
            </span>
          </div>
        )}

        {/* Download button overlay */}
        {allowDownload && (
          <button
            className="absolute top-2 right-2 flex items-center justify-center h-6 w-6 rounded-md bg-bg-primary/85 hover:bg-bg-primary text-text-primary opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity"
            onClick={(e) => {
              e.stopPropagation()
              handleDownload(token, asset.id, shareSession)
            }}
            title="Download"
          >
            <Download className="h-3 w-3" />
          </button>
        )}
      </div>

      {/* Info — name, author, date */}
      {showCardInfo && (
        <div className="px-3 py-2.5">
          <p className="text-sm font-medium text-text-primary line-clamp-1">{asset.name}</p>
          <p className="text-xs text-text-tertiary mt-0.5 truncate">
            {asset.created_by_name && <>{asset.created_by_name} &middot; </>}
            {formatShortDate(asset.created_at)}
            {asset.file_size != null && <> &middot; {formatFileSize(asset.file_size)}</>}
          </p>
        </div>
      )}
    </div>
  )
}

function ListRowThumb({ asset, TypeIcon }: { asset: FolderShareAssetItem; TypeIcon: React.ElementType }) {
  const [imgError, setImgError] = React.useState(false)
  return (
    <div className="h-14 w-14 rounded-md overflow-hidden bg-bg-tertiary shrink-0 flex items-center justify-center">
      {asset.thumbnail_url && !imgError ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={asset.thumbnail_url}
          alt={asset.name}
          className="h-full w-full object-cover"
          onError={() => setImgError(true)}
        />
      ) : (
        <TypeIcon className="h-5 w-5 text-text-secondary" />
      )}
    </div>
  )
}

// ─── Section Header ──────────────────────────────────────────────────────────

interface SectionHeaderProps {
  label: string
  count: number
  totalSize: string | null
  expanded: boolean
  onToggle: () => void
}

function SectionHeader({ label, count, totalSize, expanded, onToggle }: SectionHeaderProps) {
  return (
    <button className="flex items-center gap-2 py-2 w-full text-left group" onClick={onToggle}>
      <ChevronDown
        className={cn('h-4 w-4 shrink-0 transition-transform text-text-tertiary', !expanded && '-rotate-90')}
      />
      <span className="text-[12.5px] font-medium text-text-secondary">
        {count} {label}
      </span>
      {totalSize && (
        <span className="text-xs text-text-tertiary">&middot; {totalSize}</span>
      )}
    </button>
  )
}

// ─── Right Panel: Asset Details + Comments ───────────────────────────────────

interface RightPanelProps {
  selectedAsset: FolderShareAssetItem | null
  token: string
  shareSession?: string | null
  permission: SharePermission
}

interface GuestComment {
  id: string
  body: string
  guest_name: string
  author_name?: string
  author?: { id: string; name: string; avatar_url?: string | null } | null
  guest_author?: { id: string; name: string } | null
  created_at: string
  timecode_start?: number | null
  replies?: GuestComment[]
}

function RightPanel({ selectedAsset, token, shareSession, permission }: RightPanelProps) {
  const [comments, setComments] = React.useState<GuestComment[]>([])
  const [loadingComments, setLoadingComments] = React.useState(false)
  const canComment = permission === 'comment'

  React.useEffect(() => {
    if (!selectedAsset) {
      setComments([])
      return
    }
    let cancelled = false
    setLoadingComments(true)
    const sp = shareSession ? `&share_session=${encodeURIComponent(shareSession)}` : ''
    fetch(`${API_URL}/share/${token}/comments?asset_id=${selectedAsset.id}${sp}`, {
      credentials: 'include',
    })
      .then((r) => (r.ok ? r.json() : Promise.resolve([])))
      .then((data) => { if (!cancelled) setComments(Array.isArray(data) ? data : (data.comments ?? [])) })
      .catch(() => { if (!cancelled) setComments([]) })
      .finally(() => { if (!cancelled) setLoadingComments(false) })
    return () => { cancelled = true }
  }, [selectedAsset?.id, token, shareSession])

  if (!selectedAsset) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center px-6 text-center">
        <div className="h-14 w-14 rounded-full bg-bg-tertiary flex items-center justify-center mb-3">
          <MessageSquare className="h-7 w-7 text-text-tertiary" />
        </div>
        <p className="text-sm font-medium text-text-primary">Select an asset to view comments</p>
      </div>
    )
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      {/* Asset name header — minimal */}
      <div className="px-4 py-3 border-b border-border shrink-0">
        <h3 className="text-sm font-semibold text-text-primary truncate">{selectedAsset.name}</h3>
      </div>

      {/* Comments section */}
      <div className="flex-1 overflow-y-auto">
        <div className="px-4 py-3 border-b border-border flex items-center justify-between">
          <h4 className="text-[12.5px] font-medium">
            Comments ({comments.length})
          </h4>
        </div>
        <ShareCommentList comments={comments} loading={loadingComments} canComment={canComment} />
      </div>

      {/* Comment input — only in asset viewer, not in folder preview */}
    </div>
  )
}

// ─── Share Comment List (matches project review panel style) ─────────────────

// Mono avatars, the same grays as the owner's review panel

interface ShareCommentListProps {
  comments: GuestComment[]
  loading: boolean
  canComment: boolean
}

function ShareCommentList({ comments, loading, canComment }: ShareCommentListProps) {
  if (loading) {
    return (
      <p className="px-4 py-6"><span className="text-[13px] text-text-tertiary">Loading…</span></p>
    )
  }

  if (comments.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-12 px-6 text-center">
        <MessageSquare className="h-8 w-8 text-text-tertiary mb-2" />
        <p className="text-sm font-medium text-text-primary">No comments yet</p>
        {canComment && <p className="text-xs text-text-tertiary mt-1">Be the first to leave feedback</p>}
      </div>
    )
  }

  return (
    <div className="px-4 py-3 space-y-1">
      {comments.map((comment, i) => {
        const name = comment.author?.name || comment.guest_author?.name || comment.guest_name || comment.author_name || 'User'
        const color = avatarGray(name)
        return (
          <div key={comment.id} className="py-3 border-b border-border last:border-0">
            {/* Comment header */}
            <div className="flex items-start gap-3">
              <div className="h-6 w-6 rounded-full flex items-center justify-center text-[10px] font-semibold text-white shrink-0" style={{ backgroundColor: color }}>
                {name.charAt(0).toUpperCase()}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-text-primary">{name}</span>
                  <span className="text-2xs text-text-tertiary">{formatShortDate(comment.created_at)}</span>
                  <span className="ml-auto text-2xs text-text-tertiary">#{i + 1}</span>
                </div>
                <p className="text-sm text-text-primary mt-1 whitespace-pre-line leading-relaxed"><Linkified text={comment.body} /></p>
                {comment.timecode_start != null && (
                  <span className="inline-flex items-center gap-1 mt-1 text-[11px] text-text-secondary font-mono tabular-nums">
                    {Math.floor(comment.timecode_start / 60)}:{String(Math.floor(comment.timecode_start % 60)).padStart(2, '0')}
                  </span>
                )}
              </div>
            </div>

            {/* Nested replies */}
            {comment.replies && comment.replies.length > 0 && (
              <div className="ml-11 mt-2 space-y-2 border-l-2 border-border pl-3">
                {comment.replies.map((r) => {
                  const rName = r.author?.name || r.guest_author?.name || r.guest_name || r.author_name || 'User'
                  const rColor = avatarGray(rName)
                  return (
                    <div key={r.id} className="flex items-start gap-2.5 py-1">
                      <div className="h-5 w-5 rounded-full flex items-center justify-center text-[9px] font-semibold text-white shrink-0" style={{ backgroundColor: rColor }}>
                        {rName.charAt(0).toUpperCase()}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium text-text-primary">{rName}</span>
                          <span className="text-2xs text-text-tertiary">{formatShortDate(r.created_at)}</span>
                        </div>
                        <p className="text-xs text-text-secondary mt-0.5"><Linkified text={r.body} /></p>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

// ─── Asset Viewer (full-screen media viewer for shared assets) ───────────────

interface AssetViewerProps {
  token: string
  shareSession?: string | null
  asset: FolderShareAssetItem
  viewerName?: string | null
  permission: SharePermission
  allowDownload: boolean
  watermark: string | null
  onBack: () => void
}

function AssetViewer({ token, shareSession, asset, viewerName, permission, allowDownload, watermark, onBack }: AssetViewerProps) {
  // Use the same ReviewProvider as the project review page, but with shareToken
  // This gives us the same video player, image viewer, comment panel, etc.
  return (
    <div className="fixed inset-0 z-50">
      <ShareReviewScreen
        token={token}
        shareSession={shareSession}
        assetId={asset.id}
        assetName={asset.name}
        viewerName={viewerName}
        permission={permission}
        allowDownload={allowDownload}
        watermark={watermark}
        onBack={onBack}
      />
    </div>
  )
}

// ─── Main Component ───────────────────────────────────────────────────────────

export function FolderShareViewer({
  token,
  shareSession,
  folderName,
  title,
  createdByName,
  viewerName,
  permission,
  allowDownload,
  appearance,
  watermark,
}: FolderShareViewerProps) {
  // Build share_session query param for all API calls
  const sessionParam = shareSession ? `&share_session=${encodeURIComponent(shareSession)}` : ''
  const [currentSubfolderId, setCurrentSubfolderId] = React.useState<string | null>(null)
  const [breadcrumbs, setBreadcrumbs] = React.useState<{ id: string; name: string }[]>([])
  const [searchQuery, setSearchQuery] = React.useState('')
  const [foldersExpanded, setFoldersExpanded] = React.useState(true)
  const [assetsExpanded, setAssetsExpanded] = React.useState(true)
  const [panelOpen, setPanelOpen] = React.useState(
    () => typeof window !== 'undefined' && window.matchMedia('(min-width: 768px)').matches,
  )
  const [viewingAsset, setViewingAsset] = React.useState<FolderShareAssetItem | null>(null)
  const [isTouch, setIsTouch] = React.useState(false)
  const [viewerMenuOpen, setViewerMenuOpen] = React.useState(false)
  const viewerMenuRef = React.useRef<HTMLDivElement>(null)
  const [downloadingAll, setDownloadingAll] = React.useState(false)
  const [downloadError, setDownloadError] = React.useState<string | null>(null)

  // Saved appearance read compatibility for existing folder share links
  const isGridLayout = appearance?.layout !== 'list'
  const openInViewer = appearance?.open_in_viewer !== false
  const sortBy = appearance?.sort_by ?? 'created_at'
  const cardSize = appearance?.card_size ?? 'm'
  const aspectRatio = appearance?.aspect_ratio ?? 'landscape'
  const thumbnailScale = appearance?.thumbnail_scale ?? 'fill'
  const showCardInfo = appearance?.show_card_info !== false
  // Only override data-theme for non-default saved light links; the DB column
  // default is "dark", so leaving dark untouched preserves the viewer's own theme.
  const savedTheme = appearance?.theme === 'light' ? 'light' : null
  const accentColor =
    typeof appearance?.accent_color === 'string' && HEX_COLOR_RE.test(appearance.accent_color)
      ? appearance.accent_color
      : null

  const gridCols =
    cardSize === 's'
      ? 'grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-7'
      : cardSize === 'l'
      ? 'grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4'
      : 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5'

  const aspectClass =
    aspectRatio === 'square'
      ? 'aspect-square'
      : aspectRatio === 'portrait'
      ? 'aspect-[3/4]'
      : 'aspect-[16/10]'

  React.useEffect(() => {
    if (!savedTheme) return
    const prev = document.documentElement.getAttribute('data-theme')
    document.documentElement.setAttribute('data-theme', savedTheme)
    return () => {
      if (prev != null) document.documentElement.setAttribute('data-theme', prev)
      else document.documentElement.removeAttribute('data-theme')
    }
  }, [savedTheme])

  React.useEffect(() => {
    if (!accentColor) return
    const r = Number.parseInt(accentColor.slice(1, 3), 16)
    const g = Number.parseInt(accentColor.slice(3, 5), 16)
    const b = Number.parseInt(accentColor.slice(5, 7), 16)
    const rootStyle = document.documentElement.style
    const tokens: [string, string][] = [
      ['--accent', accentColor],
      ['--accent-rgb', `${r} ${g} ${b}`],
      ['--accent-hover', accentColor],
      ['--accent-muted', `rgba(${r}, ${g}, ${b}, 0.14)`],
      ['--accent-line', `rgba(${r}, ${g}, ${b}, 0.30)`],
    ]
    const previous = tokens.map(([name]) => [name, rootStyle.getPropertyValue(name)] as const)
    for (const [name, value] of tokens) {
      rootStyle.setProperty(name, value)
    }
    return () => {
      for (const [name, prev] of previous) {
        if (prev) rootStyle.setProperty(name, prev)
        else rootStyle.removeProperty(name)
      }
    }
  }, [accentColor])

  // Set page title
  const orgName = useBrandingStore((s) => s.orgName)
  React.useEffect(() => {
    document.title = title ? `${title} – ${orgName}` : orgName
    return () => { document.title = 'freeframed' }
  }, [title, orgName])
  React.useEffect(() => {
    setIsTouch(window.matchMedia('(hover: none)').matches)
  }, [])
  React.useEffect(() => {
    if (!viewerMenuOpen) return
    function handleClick(event: MouseEvent) {
      const target = event.target
      if (!(target instanceof Node)) return
      if (viewerMenuRef.current && !viewerMenuRef.current.contains(target)) {
        setViewerMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [viewerMenuOpen])
  const [selectedAsset, setSelectedAsset] = React.useState<FolderShareAssetItem | null>(null)

  const [assets, setAssets] = React.useState<FolderShareAssetItem[]>([])
  const [subfolders, setSubfolders] = React.useState<FolderShareSubfolder[]>([])
  const [total, setTotal] = React.useState(0)
  const [page, setPage] = React.useState(1)
  const [subfoldersTotal, setSubfoldersTotal] = React.useState(0)
  const [subfolderPage, setSubfolderPage] = React.useState(1)
  const [hasMoreSubfolders, setHasMoreSubfolders] = React.useState(false)
  const [loading, setLoading] = React.useState(true)
  const [loadingMore, setLoadingMore] = React.useState(false)
  const [loadingMoreSubfolders, setLoadingMoreSubfolders] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const listingEpochRef = React.useRef(0)

  const perPage = 24

  // Compute total size of assets
  const totalAssetSize = React.useMemo(() => {
    const sum = assets.reduce((acc, a) => acc + (a.file_size ?? 0), 0)
    return sum > 0 ? formatFileSize(sum) : null
  }, [assets])

  // Fetch assets for current folder/page
  React.useEffect(() => {
    const epoch = ++listingEpochRef.current
    setLoading(true)
    setLoadingMore(false)
    setLoadingMoreSubfolders(false)
    setError(null)
    setPage(1)
    setSubfolderPage(1)
    setAssets([])
    setSubfolders([])
    setSubfoldersTotal(0)
    setHasMoreSubfolders(false)
    setSelectedAsset(null)

    fetchWithRateLimitRetry(
      `${API_URL}/share/${token}/assets?${currentSubfolderId ? `folder_id=${currentSubfolderId}&` : ''}page=1&per_page=${perPage}&subfolder_page=1&subfolder_per_page=${DOWNLOAD_ALL_PAGE_SIZE}${sessionParam}`,
      { credentials: 'include' },
    )
      .then((r) => {
        if (!r.ok) throw new Error('Failed to load assets')
        return r.json() as Promise<FolderShareAssetsResponse>
      })
      .then((data) => {
        if (listingEpochRef.current !== epoch) return
        const loadedSubfolders = data.subfolders ?? []
        const sfTotal = data.subfolders_total ?? loadedSubfolders.length
        setAssets(data.assets ?? [])
        setSubfolders(loadedSubfolders)
        setTotal(data.total ?? 0)
        setPage(1)
        setSubfoldersTotal(sfTotal)
        setSubfolderPage(data.subfolder_page ?? 1)
        setHasMoreSubfolders(Boolean(data.has_more_subfolders || loadedSubfolders.length < sfTotal))
      })
      .catch(() => {
        if (listingEpochRef.current === epoch) setError('Failed to load contents')
      })
      .finally(() => {
        if (listingEpochRef.current === epoch) setLoading(false)
      })

    return () => {
      listingEpochRef.current += 1
    }
  }, [token, currentSubfolderId, sessionParam])

  async function loadMore() {
    const epoch = listingEpochRef.current
    const nextPage = page + 1
    setLoadingMore(true)
    try {
      const r = await fetchWithRateLimitRetry(
        `${API_URL}/share/${token}/assets?${currentSubfolderId ? `folder_id=${currentSubfolderId}&` : ''}page=${nextPage}&per_page=${perPage}&subfolder_per_page=1${sessionParam}`,
        { credentials: 'include' },
      )
      if (!r.ok) throw new Error('Failed to load more')
      const data = (await r.json()) as FolderShareAssetsResponse
      if (listingEpochRef.current !== epoch) return
      setAssets((prev) => [...prev, ...(data.assets ?? [])])
      setPage(nextPage)
    } catch {
      // silently fail
    } finally {
      if (listingEpochRef.current === epoch) setLoadingMore(false)
    }
  }

  async function loadMoreSubfolders() {
    const epoch = listingEpochRef.current
    const nextSubfolderPage = subfolderPage + 1
    setLoadingMoreSubfolders(true)
    try {
      const r = await fetchWithRateLimitRetry(
        `${API_URL}/share/${token}/assets?${currentSubfolderId ? `folder_id=${currentSubfolderId}&` : ''}page=1&per_page=1&subfolder_page=${nextSubfolderPage}&subfolder_per_page=${DOWNLOAD_ALL_PAGE_SIZE}${sessionParam}`,
        { credentials: 'include' },
      )
      if (!r.ok) throw new Error('Failed to load more folders')
      const data = (await r.json()) as FolderShareAssetsResponse
      if (listingEpochRef.current !== epoch) return
      const incoming = data.subfolders ?? []
      const seen = new Set(subfolders.map((sf) => sf.id))
      const added = incoming.filter((sf) => !seen.has(sf.id))
      const nextCount = subfolders.length + added.length
      setSubfolders((prev) => {
        const prevSeen = new Set(prev.map((sf) => sf.id))
        return [...prev, ...incoming.filter((sf) => !prevSeen.has(sf.id))]
      })
      const sfTotal = data.subfolders_total ?? Math.max(subfoldersTotal, nextCount)
      setSubfoldersTotal(sfTotal)
      setSubfolderPage(nextSubfolderPage)
      setHasMoreSubfolders(
        data.has_more_subfolders != null
          ? data.has_more_subfolders
          : added.length > 0 && nextCount < sfTotal,
      )
    } catch {
      // silently fail
    } finally {
      if (listingEpochRef.current === epoch) setLoadingMoreSubfolders(false)
    }
  }

  async function onDownloadAllClick() {
    if (downloadingAll) return
    setDownloadingAll(true)
    setDownloadError(null)
    try {
      const result = await handleDownloadAll(token, currentSubfolderId ?? null, shareSession)
      if (result.traversalFailed) {
        setDownloadError('Could not load all folder contents for download. Please try again.')
      } else if (result.failedAssets.length > 0) {
        setDownloadError(
          `Could not download ${result.failedAssets.length} of ${result.attempted} file${result.attempted === 1 ? '' : 's'}. Please try again.`,
        )
      }
    } finally {
      setDownloadingAll(false)
    }
  }

  function navigateToSubfolder(subfolder: FolderShareSubfolder) {
    setBreadcrumbs((prev) => [...prev, { id: subfolder.id, name: subfolder.name }])
    setCurrentSubfolderId(subfolder.id)
    setSearchQuery('')
  }

  function navigateToBreadcrumb(index: number) {
    if (index === -1) {
      setBreadcrumbs([])
      setCurrentSubfolderId(null)
    } else {
      const crumb = breadcrumbs[index]
      setBreadcrumbs((prev) => prev.slice(0, index + 1))
      setCurrentSubfolderId(crumb.id)
    }
    setSearchQuery('')
  }

  // Client-side search filter + saved sort order
  const filteredAssets = React.useMemo(() => {
    const list = searchQuery.trim()
      ? assets.filter((a) => a.name.toLowerCase().includes(searchQuery.toLowerCase().trim()))
      : [...assets]
    list.sort((a, b) => {
      if (sortBy === 'name') return a.name.localeCompare(b.name)
      if (sortBy === 'file_size') return (b.file_size ?? 0) - (a.file_size ?? 0)
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    })
    return list
  }, [assets, searchQuery, sortBy])

  const filteredSubfolders = searchQuery.trim()
    ? subfolders.filter((f) => f.name.toLowerCase().includes(searchQuery.toLowerCase().trim()))
    : subfolders

  const hasMore = assets.length < total && !searchQuery.trim()
  const showLoadMoreSubfolders = hasMoreSubfolders && !searchQuery.trim()

  // Summary text
  const displayedFolderCount = Math.max(subfoldersTotal, subfolders.length)
  const displayedAssetCount = Math.max(total, assets.length)
  const summaryParts: string[] = []
  if (displayedFolderCount > 0) {
    summaryParts.push(`${displayedFolderCount} Folder${displayedFolderCount === 1 ? '' : 's'}`)
  }
  if (displayedAssetCount > 0) {
    summaryParts.push(`${displayedAssetCount} Asset${displayedAssetCount === 1 ? '' : 's'}`)
  }
  const summaryText = summaryParts.join(', ')

  // Current folder name for breadcrumb display
  const currentTitle = breadcrumbs.length > 0
    ? breadcrumbs[breadcrumbs.length - 1].name
    : (title || folderName)

  // Asset viewer overlay
  if (viewingAsset) {
    return (
      <AssetViewer
        token={token}
        shareSession={shareSession}
        asset={viewingAsset}
        viewerName={viewerName}
        permission={permission}
        allowDownload={allowDownload}
        watermark={watermark}
        onBack={() => setViewingAsset(null)}
      />
    )
  }

  return (
    <div className="ff-page flex-1 min-h-screen flex flex-col bg-bg-primary text-text-primary">
      {/* ─── Top Bar (Frame.io style) ─────────────────────────────────── */}
      <header className="flex items-center justify-between border-b border-border px-4 h-12 bg-bg-secondary shrink-0">
        {/* Left: viewer profile + breadcrumb */}
        <div className="flex items-center gap-3 min-w-0 flex-1">
          {/* Viewer avatar (logged-in user) or project avatar */}
          {viewerName ? (
            <div ref={viewerMenuRef} className="relative group shrink-0">
              <button
                onClick={() => setViewerMenuOpen((v) => !v)}
                className="flex h-7 w-7 items-center justify-center rounded-full text-[10px] font-bold text-text-primary bg-bg-hover hover:ring-1 hover:ring-border-strong transition-all"
              >
                {viewerName.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase()}
              </button>
              {/* Dropdown */}
              <div className={cn(
                'absolute left-0 top-full mt-1 z-50 w-56 rounded-lg border border-border bg-bg-elevated py-1',
                viewerMenuOpen ? 'block' : 'hidden md:group-hover:block',
              )}>
                <div className="px-3 py-2 border-b border-border">
                  <p className="text-sm font-medium text-text-primary">{viewerName}</p>
                </div>
                <button
                  onClick={() => {
                    if (typeof window !== 'undefined') {
                      window.location.href = '/projects'
                    }
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-sm text-text-primary hover:bg-bg-tertiary transition-colors"
                >
                  Back to Dashboard
                </button>
                <button
                  onClick={() => {
                    clearTokens()
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-sm text-accent hover:bg-bg-hover transition-colors"
                >
                  Log out
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-2 shrink-0">
              <Wordmark className="text-[14px]" />
            </div>
          )}

          {/* Breadcrumb */}
          <span className="text-[13px] font-medium text-text-primary truncate">{currentTitle}</span>
        </div>

        {/* Right: Download All + panel toggle */}
        <div className="flex items-center gap-2 shrink-0">
          {allowDownload && (
            <button
              className="flex items-center gap-1.5 h-7 px-3 rounded-md text-xs font-medium text-text-inverse bg-text-primary hover:opacity-90 disabled:opacity-50 transition-opacity"
              onClick={onDownloadAllClick}
              disabled={downloadingAll}
            >
              <Download className="h-3 w-3" />
              {downloadingAll ? 'Downloading…' : 'Download All'}
            </button>
          )}
          <button
            onClick={() => setPanelOpen((v) => !v)}
            // Phones open an asset straight into the viewer; the side panel is desktop only
            className="hidden md:flex items-center justify-center h-7 w-7 rounded-md text-text-secondary hover:text-text-primary hover:bg-bg-hover transition-colors"
            title={panelOpen ? 'Hide panel' : 'Show panel'}
          >
            {panelOpen ? <PanelRightClose className="h-4 w-4" /> : <PanelRightOpen className="h-4 w-4" />}
          </button>
        </div>
      </header>

      {/* ─── Content area ──────────────────────────────────────────────── */}
      <div className="flex flex-col md:flex-row flex-1 overflow-hidden">
        {/* ─── Left: folder contents ─────────────────────────────────── */}
        <div className="flex-1 flex flex-col overflow-hidden">
          {/* Sub-header: title, summary, breadcrumb, search */}
          <div className="border-b border-border px-5 py-4">
            <h1 className="text-lg font-bold text-text-primary leading-tight">{title || folderName}</h1>
            {!loading && (
              <p className="mt-0.5 text-sm text-text-tertiary">
                {createdByName && <>Created by {createdByName} &middot; </>}
                {summaryText || 'Empty folder'}
              </p>
            )}

            {/* Breadcrumb + Search row */}
            <div className="flex items-center gap-3 mt-3 flex-wrap">
              <nav className="flex items-center gap-1 text-sm flex-1 min-w-0">
                <button
                  className={cn(
                    'shrink-0 font-medium hover:underline text-text-secondary hover:text-text-primary',
                    breadcrumbs.length === 0 && 'text-text-primary pointer-events-none',
                  )}
                  onClick={() => navigateToBreadcrumb(-1)}
                >
                  Root
                </button>
                {breadcrumbs.map((crumb, i) => (
                  <React.Fragment key={crumb.id}>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-text-tertiary" />
                    <button
                      className={cn(
                        'truncate max-w-[160px] hover:underline',
                        i === breadcrumbs.length - 1
                          ? 'text-text-primary font-medium pointer-events-none'
                          : 'text-text-secondary hover:text-text-primary',
                      )}
                      onClick={() => navigateToBreadcrumb(i)}
                      title={crumb.name}
                    >
                      {crumb.name}
                    </button>
                  </React.Fragment>
                ))}
              </nav>

              {/* Search */}
              <div className="relative flex items-center grow sm:grow-0">
                <Search className="absolute left-2.5 h-3.5 w-3.5 pointer-events-none text-text-tertiary" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search assets…"
                  className="h-8 w-full sm:w-52 pl-8 pr-3 rounded-md text-sm border bg-bg-tertiary border-border text-text-primary placeholder:text-text-tertiary focus:outline-none focus:border-border-focus"
                />
              </div>
            </div>
          </div>

          {/* Main scrollable content */}
          <div className="flex-1 overflow-y-auto px-5 py-5">
            {downloadError && (
              <div
                role="alert"
                className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-status-error/30 bg-status-error/10 px-3.5 py-2.5 text-xs text-status-error"
              >
                <span>{downloadError}</span>
                <button
                  type="button"
                  onClick={() => setDownloadError(null)}
                  className="shrink-0 rounded p-0.5 hover:bg-status-error/15 transition-colors"
                  aria-label="Dismiss download error"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
            {loading ? (
              <p className="py-6"><span className="text-[13px] text-text-tertiary">Loading…</span></p>
            ) : error ? (
              <div className="flex items-center justify-center py-24">
                <p className="text-sm text-text-tertiary">{error}</p>
              </div>
            ) : filteredSubfolders.length === 0 && filteredAssets.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-24 gap-3">
                <Folder className="h-12 w-12 text-text-tertiary" />
                <p className="text-sm text-text-tertiary">
                  {searchQuery.trim() ? 'No results found' : 'This folder is empty'}
                </p>
              </div>
            ) : (
              <>
                {/* Subfolders section */}
                {filteredSubfolders.length > 0 && (
                  <section className="mb-6">
                    <SectionHeader
                      label={filteredSubfolders.length === 1 && !showLoadMoreSubfolders ? 'Folder' : 'Folders'}
                      count={searchQuery.trim() ? filteredSubfolders.length : displayedFolderCount}
                      totalSize={null}
                      expanded={foldersExpanded}
                      onToggle={() => setFoldersExpanded((v) => !v)}
                    />
                    {foldersExpanded && (
                      <>
                        <div className={cn('grid gap-3 mt-2', gridCols)}>
                          {filteredSubfolders.map((subfolder) => (
                            <SubfolderCard
                              key={subfolder.id}
                              subfolder={subfolder}
                              onClick={navigateToSubfolder}
                            />
                          ))}
                        </div>
                        {showLoadMoreSubfolders && (
                          <div className="flex justify-center mt-4">
                            <button
                              onClick={loadMoreSubfolders}
                              disabled={loadingMoreSubfolders}
                              className="flex items-center gap-2 px-5 py-2 rounded-lg text-sm font-medium border border-border text-text-primary hover:bg-bg-tertiary hover:border-border-focus disabled:opacity-50 transition-colors"
                            >
                              {loadingMoreSubfolders ? 'Loading…' : 'Load more folders'}
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </section>
                )}

                {/* Assets section */}
                {filteredAssets.length > 0 && (
                  <section>
                    <SectionHeader
                      label={filteredAssets.length === 1 && !hasMore ? 'Asset' : 'Assets'}
                      count={searchQuery.trim() ? filteredAssets.length : displayedAssetCount}
                      totalSize={totalAssetSize}
                      expanded={assetsExpanded}
                      onToggle={() => setAssetsExpanded((v) => !v)}
                    />

                    {assetsExpanded && (
                      <>
                        {isGridLayout ? (
                          <div className={cn('grid gap-3 mt-2', gridCols)}>
                            {filteredAssets.map((asset) => (
                              <AssetGridCard
                                key={asset.id}
                                asset={asset}
                                allowDownload={allowDownload}
                                token={token}
                                shareSession={shareSession}
                                isSelected={selectedAsset?.id === asset.id}
                                onSelect={(a) => {
                                  if (isTouch && openInViewer) setViewingAsset(a)
                                  else setSelectedAsset(a)
                                }}
                                onOpen={openInViewer ? setViewingAsset : () => {}}
                                aspectClass={aspectClass}
                                thumbnailScale={thumbnailScale}
                                showCardInfo={showCardInfo}
                              />
                            ))}
                          </div>
                        ) : (
                          <div className="mt-2 rounded-lg border border-border overflow-hidden">
                            <div className="flex items-center gap-4 px-2 py-2 border-b border-border text-[12px] text-text-tertiary">
                              <div className="h-5 w-14 shrink-0" />
                              <div className="flex-1 min-w-0">Name</div>
                              <div className="hidden sm:block w-24 text-right shrink-0">Size</div>
                              <div className="hidden sm:block w-28 shrink-0">Date</div>
                              {allowDownload && <div className="w-7 shrink-0" />}
                            </div>
                            {filteredAssets.map((asset, i) => {
                              const TypeIcon = getAssetTypeIcon(asset.asset_type)
                              return (
                                <div
                                  key={asset.id}
                                  className={cn(
                                    'group flex items-center gap-4 py-2 px-2 cursor-pointer transition-colors hover:bg-bg-hover',
                                    selectedAsset?.id === asset.id && 'bg-accent/5',
                                    i !== filteredAssets.length - 1 && 'border-b border-border',
                                  )}
                                  onClick={() => {
                                    if (isTouch && openInViewer) setViewingAsset(asset)
                                    else setSelectedAsset(asset)
                                  }}
                                  onDoubleClick={() => openInViewer && setViewingAsset(asset)}
                                >
                                  <ListRowThumb asset={asset} TypeIcon={TypeIcon} />
                                  <div className="flex-1 min-w-0">
                                    <p className="text-sm font-medium text-text-primary truncate leading-snug">{asset.name}</p>
                                    <p className="text-xs text-text-tertiary mt-0.5 truncate">
                                      {asset.created_by_name && <>{asset.created_by_name} &middot; </>}
                                      {formatShortDate(asset.created_at)}
                                    </p>
                                  </div>
                                  <span className="hidden sm:block w-24 text-right text-sm text-text-tertiary tabular-nums shrink-0">
                                    {formatFileSize(asset.file_size)}
                                  </span>
                                  <span className="hidden sm:block w-28 text-xs text-text-tertiary shrink-0">
                                    {formatFullDate(asset.created_at)}
                                  </span>
                                  {allowDownload && (
                                    <button
                                      className="flex items-center justify-center h-7 w-7 rounded-md text-text-secondary hover:text-text-primary hover:bg-bg-tertiary transition-colors shrink-0"
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        handleDownload(token, asset.id, shareSession)
                                      }}
                                      title="Download"
                                    >
                                      <Download className="h-3.5 w-3.5" />
                                    </button>
                                  )}
                                </div>
                              )
                            })}
                          </div>
                        )}

                        {/* Load more */}
                        {hasMore && (
                          <div className="flex justify-center mt-6">
                            <button
                              onClick={loadMore}
                              disabled={loadingMore}
                              className="flex items-center gap-2 px-5 py-2 rounded-lg text-sm font-medium border border-border text-text-primary hover:bg-bg-tertiary hover:border-border-focus disabled:opacity-50 transition-colors"
                            >
                              {loadingMore ? 'Loading…' : 'Load more'}
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </section>
                )}
              </>
            )}
          </div>

          {/* Footer */}
          <footer className="border-t border-border px-5 py-3 shrink-0">
            <div className="flex items-center justify-end">
              {!loading && (
                <p className="text-xs tabular-nums text-text-tertiary">
                  {displayedAssetCount + displayedFolderCount} item{displayedAssetCount + displayedFolderCount === 1 ? '' : 's'}
                </p>
              )}
            </div>
          </footer>
        </div>

        {/* ─── Right Panel ───────────────────────────────────────────── */}
        {panelOpen && (
          <div className="hidden md:flex md:w-[320px] shrink-0 md:border-l border-border bg-bg-secondary flex-col overflow-hidden">
            <RightPanel
              selectedAsset={selectedAsset}
              token={token}
              shareSession={shareSession}
              permission={permission}
            />
          </div>
        )}
      </div>
    </div>
  )
}
