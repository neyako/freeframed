'use client'

import { useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import dynamic from 'next/dynamic'
import { useRouter, useSearchParams } from 'next/navigation'
import useSWR from 'swr'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { IconButton } from '@/components/affect/icon-button'
import { ReviewWorkspace } from '@/components/review/review-workspace'
import { menuContentClass, menuItemClass } from '@/components/ui/surface'
import { useToast } from '@/components/shared/toast'
import { ReviewProvider, useReview } from '@/components/review/review-provider'
import { captureAnnotationSnapshot, reviewVideoElement, uploadAnnotationSnapshot } from '@/lib/annotation-snapshot'
import { VideoPlayer } from '@/components/review/video-player'
import { AnnotationCanvas } from '@/components/review/annotation-canvas'
import { AnnotationOverlay } from '@/components/review/annotation-overlay'
import { CommentPanel } from '@/components/review/comment-panel'
import { CommentInput, type CommentDraft } from '@/components/review/comment-input'
import { ApprovalBar } from '@/components/review/approval-bar'
import { VersionNameMenu, VersionSwitcher } from '@/components/review/version-switcher'
import { CutSummary } from '@/components/review/cut-summary'
import { TargetMenu } from '@/components/review/target-menu'
import { Button } from '@/components/ui/button'
import { ShareDialog } from '@/components/review/share-dialog'
import { useReviewStore } from '@/stores/review-store'
import { useAuthStore } from '@/stores/auth-store'
import { useComments, uploadCommentAttachments } from '@/hooks/use-comments'
import { api } from '@/lib/api'
import { closeClip, openedAsset, reviewArrived } from '@/lib/clip-transition'
import { canGoBackInApp } from '@/lib/navigation'
import { useUploadStore } from '@/stores/upload-store'
import { useViewStore } from '@/stores/view-store'
import { sortAssets } from '@/lib/sort-assets'
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  MoreHorizontal,
  FilePlus2,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { afterCutSeconds, mergedCuts } from '@/lib/cuts'
import { usePageTitle } from '@/hooks/use-page-title'
import type { ApiError } from '@/lib/api'
import type { AssetResponse, FolderTreeNode, Project } from '@/types'

const AudioPlayer = dynamic(() => import('@/components/review/audio-player').then((m) => m.AudioPlayer), { ssr: false })
const ImageViewer = dynamic(() => import('@/components/review/image-viewer').then((m) => m.ImageViewer), { ssr: false })

const acceptByType: Record<string, string> = {
  video: 'video/*',
  audio: 'audio/*',
  image: 'image/*',
}

function findPath(
  nodes: FolderTreeNode[],
  targetId: string,
  trail: { id: string; name: string }[] = [],
): { id: string; name: string }[] | null {
  for (const node of nodes) {
    const next = [...trail, { id: node.id, name: node.name }]
    if (node.id === targetId) return next
    const found = findPath(node.children, targetId, next)
    if (found) return found
  }
  return null
}

function ReviewScreenInner({ projectId }: { projectId: string }) {
  const router = useRouter()
  const toast = useToast()
  const searchParams = useSearchParams()
  const { asset, versions, isLoading, error: reviewError, refetchVersions, pauseVideo } = useReview()
  const currentVersion = useReviewStore((s) => s.currentVersion)
  const isDrawingMode = useReviewStore((s) => s.isDrawingMode)
  const focusedCommentId = useReviewStore((s) => s.focusedCommentId)
  const seekTo = useReviewStore((s) => s.seekTo)
  const setCurrentVersion = useReviewStore((s) => s.setCurrentVersion)
  const setFocusedCommentId = useReviewStore((s) => s.setFocusedCommentId)
  const setActiveAnnotation = useReviewStore((s) => s.setActiveAnnotation)
  const user = useAuthStore((s) => s.user)
  const startVersionUpload = useUploadStore((s) => s.startVersionUpload)
  const versionFileInputRef = useRef<HTMLInputElement>(null)
  usePageTitle(asset?.name ?? null)
  useLayoutEffect(reviewArrived, [])
  const [annotationData, setAnnotationData] = useState<Record<string, unknown> | null>(null)
  const [downloading, setDownloading] = useState(false)
  const [targetOverride, setTargetOverride] = useState<{ assetId: string; seconds: number | null } | null>(null)

  const { data: project, error: projectError } = useSWR<Project, ApiError>(
    `/projects/${projectId}`,
    () => api.get<Project>(`/projects/${projectId}`),
  )
  // Only a refusal means lost access. A dropped request (a download starting,
  // flaky mobile network) must not take down a page that already loaded.
  const projectDenied = projectError?.status === 403 || projectError?.status === 404

  async function handleDownload() {
    if (!asset || !currentVersion || downloading) return
    setDownloading(true)
    try {
      const res = await api.get<{ url: string }>(
        `/assets/${asset.id}/stream?download=true&version_id=${currentVersion.id}`,
      )
      // An empty `download` keeps the page in place (mobile Safari otherwise
      // navigates away) and lets the server's Content-Disposition filename win
      const a = document.createElement('a')
      a.href = res.url
      a.download = ''
      a.rel = 'noopener noreferrer'
      a.style.display = 'none'
      document.body.appendChild(a)
      a.click()
      setTimeout(() => a.remove(), 1000)
    } catch {
      // presign failed — button simply re-enables
    } finally {
      setDownloading(false)
    }
  }
  const deepLinkApplied = useRef(false)

  const { data: folderTree } = useSWR<FolderTreeNode[]>(
    project && !reviewError && !projectDenied
      ? `/projects/${projectId}/folder-tree`
      : null,
    () => api.get<FolderTreeNode[]>(`/projects/${projectId}/folder-tree`),
  )

  const breadcrumbTrail = useMemo(
    () =>
      [
        project?.name,
        ...(asset?.folder_id && folderTree
          ? (findPath(folderTree, asset.folder_id) ?? []).map((f) => f.name)
          : []),
      ]
        .filter(Boolean)
        .join(' / '),
    [project?.name, asset?.folder_id, folderTree],
  )

  // Previous/next walks the asset's own folder in the order the project view
  // shows it, not the whole project in database order. Same key as the project
  // page, so the list is usually already cached.
  const { data: folderAssets } = useSWR<AssetResponse[]>(
    asset && project && !reviewError && !projectDenied
      ? `/projects/${projectId}/assets?folder_id=${asset.folder_id ?? 'root'}`
      : null,
    (key: string) => api.get<AssetResponse[]>(key),
  )
  const sortKey = useViewStore((s) => s.sortKey)
  const sortDirection = useViewStore((s) => s.sortDirection)
  const navAssets = useMemo(
    () => (folderAssets ? sortAssets(folderAssets, sortKey, sortDirection) : undefined),
    [folderAssets, sortKey, sortDirection],
  )

  const {
    comments,
    isLoading: commentsLoading,
    createComment,
    resolveComment,
    toggleCut,
    deleteComment,
    addReaction,
    removeReaction,
    mutate: mutateComments,
  } = useComments(asset?.id || '', currentVersion?.id || '')

  // Comment links carry the comment's version (?versionId=...) — open that one
  const deepLinkVersionApplied = useRef(false)
  useEffect(() => {
    const versionId = searchParams.get('versionId')
    if (!versionId || deepLinkVersionApplied.current || versions.length === 0) return
    deepLinkVersionApplied.current = true
    const target = versions.find((v) => v.id === versionId)
    if (target && target.id !== currentVersion?.id) setCurrentVersion(target)
  }, [versions, searchParams, currentVersion?.id, setCurrentVersion])

  // Deep-link to a specific comment (?commentId=...)
  // Runs once after comments are loaded — seeks to timecode, focuses comment, shows annotation
  useEffect(() => {
    const commentId = searchParams.get('commentId')
    if (!commentId || deepLinkApplied.current || comments.length === 0) return
    const target = comments.find((c: any) => c.id === commentId)
    if (!target) return
    deepLinkApplied.current = true
    setFocusedCommentId(commentId)
    if ((target as any).timecode_start !== null && (target as any).timecode_start !== undefined) {
      seekTo((target as any).timecode_start, true)
    }
    if ((target as any).annotation?.drawing_data) {
      setActiveAnnotation((target as any).annotation.drawing_data)
    }
  }, [comments, searchParams, seekTo, setFocusedCommentId, setActiveAnnotation])

  // Asset navigation
  const currentIndex = navAssets?.findIndex((a) => a.id === asset?.id) ?? -1
  const totalAssets = navAssets?.length ?? 0
  const prevAsset = currentIndex > 0 ? navAssets?.[currentIndex - 1] : null
  const nextAsset = currentIndex < totalAssets - 1 ? navAssets?.[currentIndex + 1] : null

  const navigateAsset = (assetId: string) => {
    router.push(`/projects/${projectId}/assets/${assetId}`)
  }

  const handleBack = () => {
    // Return the viewer to wherever they opened the asset from — dashboard
    // or command palette — instead of a project they may never
    // have visited. History also restores the exact folder query, which
    // reconstructing the URL by hand did not.
    if (canGoBackInApp(window.history, document.referrer, window.location.origin)) {
      closeClip(asset?.id ?? '', () => router.back())
      return
    }
    // Share-link redirects (location.replace), fresh tabs and pasted URLs have
    // no in-app entry to return to. The dashboard is the safe landing spot —
    // notably for quick-share assets, whose container project is a system
    // record that isn't meant to be browsed.
    router.push('/')
  }

  // Keyboard navigation for prev/next asset
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
      // Video and audio players use the arrow keys to seek
      if (asset?.asset_type === 'video' || asset?.asset_type === 'audio') return
      if (e.key === 'ArrowLeft' && prevAsset) {
        e.preventDefault()
        navigateAsset(prevAsset.id)
      }
      if (e.key === 'ArrowRight' && nextAsset) {
        e.preventDefault()
        navigateAsset(nextAsset.id)
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [asset?.asset_type, prevAsset, nextAsset])

  if (reviewError || projectDenied) {
    return (
      <div className="flex flex-1 items-center justify-center px-6 text-center">
        <div>
          <h1 className="text-base font-semibold text-text-primary">
            {projectDenied ? 'Access denied' : "Couldn't open this asset"}
          </h1>
          <p className="mt-1 text-sm text-text-tertiary">
            {projectDenied ? 'Your access to this asset is no longer active.' : reviewError}
          </p>
          <div className="mt-4 flex justify-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => router.push(`/projects/${projectId}`)}>
              Back
            </Button>
            {!projectDenied && (
              <Button variant="secondary" size="sm" onClick={() => window.location.reload()}>
                Retry
              </Button>
            )}
          </div>
        </div>
      </div>
    )
  }

  if (isLoading || !asset || (!project && !openedAsset(asset.id))) {
    return (
      <div className="flex flex-1 items-center justify-center text-[13px] text-text-tertiary">Loading…</div>
    )
  }

  const handleSubmitComment = async (draft: CommentDraft) => {
    const drawing = draft.annotation || annotationData || undefined
    const video = drawing ? reviewVideoElement() : null
    // Started before the request so the frame is the one the drawing was made on
    const snapshot = drawing && video ? captureAnnotationSnapshot(video, drawing) : null
    const created = await createComment({ ...draft, annotation: drawing })
    if (snapshot) {
      // Best effort: agents read it; the comment itself is already saved
      uploadAnnotationSnapshot(created.id, snapshot).then(() => mutateComments(), () => {})
    }
    if (draft.attachments?.length) {
      // The comment is already posted; a failed upload must not leave the
      // draft in the box, or sending again posts it twice
      try {
        await uploadCommentAttachments(created.id, draft.attachments, draft.onAttachmentProgress)
      } catch (err) {
        toast.error(`Comment posted, but the attachment failed: ${err instanceof Error ? err.message : 'upload error'}`)
      }
      await mutateComments()
    }
    setAnnotationData(null)
  }

  const handleSubmitReply = async (parentId: string, body: string) => {
    await createComment({ body, parentId })
  }

  // Runtime goal lives on the asset; show the pick immediately, save in the background
  const target =
    targetOverride?.assetId === asset.id ? targetOverride.seconds : (asset.target_duration_seconds ?? null)
  const handleTargetChange = async (seconds: number | null) => {
    setTargetOverride({ assetId: asset.id, seconds })
    await api.patch(`/assets/${asset.id}`, { target_duration_seconds: seconds })
  }
  const runtime = currentVersion?.files?.find((f) => f.duration_seconds)?.duration_seconds ?? null

  const versionReady = currentVersion?.processing_status === 'ready'
  const versionProcessing =
    currentVersion?.processing_status === 'processing' ||
    currentVersion?.processing_status === 'uploading'

  const renderMediaViewer = () => {
    if (!currentVersion || !versionReady) {
      const failed = currentVersion?.processing_status === 'failed'
      return (
        <div className="flex flex-1 items-center justify-center px-6 text-center">
          <div>
            <p className={cn('text-[13px] font-medium', failed ? 'text-accent' : 'text-text-primary')}>
              {failed ? 'Processing failed' : versionProcessing ? 'Processing…' : 'Not ready yet'}
            </p>
            <p className="mt-1 text-[12.5px] text-text-tertiary">
              {failed ? 'Upload a new version to try again.' : 'This page updates when the version is ready.'}
            </p>
          </div>
        </div>
      )
    }

    switch (asset.asset_type) {
      case 'video':
        return (
          <VideoPlayer
            assetId={asset.id}
            comments={comments}
            still={currentVersion.id === asset.latest_version?.id ? asset.thumbnail_url : null}
            target={commentsLoading ? null : target}
            className="flex-1 min-h-0"
            overlay={
              <>
                <AnnotationOverlay key={focusedCommentId ?? 'none'} />
                {isDrawingMode && (
                  <AnnotationCanvas
                    onSave={(data) => setAnnotationData(data)}
                  />
                )}
              </>
            }
          />
        )
      case 'audio':
        return (
          <AudioPlayer
            asset={asset}
            version={currentVersion}
            comments={comments}
            className="flex-1"
          />
        )
      case 'image':
        return (
          <div className="relative flex-1 flex items-center justify-center p-4 overflow-hidden">
            <ImageViewer
              asset={asset}
              version={currentVersion as any}
              annotationCanvas={
                <>
                  <AnnotationOverlay key={focusedCommentId ?? 'none'} />
                  {isDrawingMode && (
                    <AnnotationCanvas
                      onSave={(data) => setAnnotationData(data)}
                    />
                  )}
                </>
              }
            />
          </div>
        )
      default:
        return null
    }
  }

  const title = breadcrumbTrail && asset.name.startsWith(`${breadcrumbTrail} / `)
    ? asset.name.slice(breadcrumbTrail.length + 3)
    : asset.name

  return (
    <div className="absolute inset-0 flex flex-col overflow-hidden">
      <div className="review-header flex shrink-0 items-center gap-2 px-3 sm:gap-3 sm:px-6">
        <IconButton icon={<ArrowLeft />} label="Back" onClick={handleBack} />
        <div className="min-w-0">
          {/* Phones pick versions by tapping the name; wider screens get tabs */}
          <div className="hidden truncate text-base font-semibold tracking-tight leading-tight text-text-primary sm:block">{title}</div>
          <VersionNameMenu name={title} versions={versions} className="sm:hidden" />
          <div className="review-desktop truncate text-[11.5px] leading-tight text-text-tertiary">
            {breadcrumbTrail}
          </div>
        </div>
        <VersionSwitcher versions={versions} className="ml-1 hidden shrink-0 sm:flex" />

        <div className="ml-auto flex shrink-0 items-center gap-2">
          {totalAssets > 1 && (
            <div className="mr-1 hidden items-center md:flex">
              <Button variant="ghost" size="sm" className="w-[30px] px-0" onClick={() => prevAsset && navigateAsset(prevAsset.id)} disabled={!prevAsset} title="Previous asset">
                <ChevronLeft />
              </Button>
              <span className="px-1 font-mono text-[11.5px] tabular-nums text-text-tertiary">
                {currentIndex + 1}/{totalAssets}
              </span>
              <Button variant="ghost" size="sm" className="w-[30px] px-0" onClick={() => nextAsset && navigateAsset(nextAsset.id)} disabled={!nextAsset} title="Next asset">
                <ChevronRight />
              </Button>
            </div>
          )}
          {/* Hidden file input for new version upload */}
          <input
            ref={versionFileInputRef}
            type="file"
            className="hidden"
            accept={acceptByType[asset.asset_type] ?? '*/*'}
            onChange={async (e) => {
              const file = e.target.files?.[0]
              if (!file || !asset) return
              startVersionUpload(file, asset.id, asset.name, asset.project_id)
              e.target.value = ''
              // Refetch versions after a short delay to show the new uploading version
              setTimeout(() => refetchVersions(), 800)
            }}
          />
          <Button variant="secondary" className="hidden lg:inline-flex" onClick={() => versionFileInputRef.current?.click()}>
            <FilePlus2 /> New version
          </Button>
          <ShareDialog assetId={asset.id} />
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <IconButton icon={<MoreHorizontal />} label="File actions" />
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content align="end" sideOffset={8} className={cn(menuContentClass, 'max-h-[var(--radix-dropdown-menu-content-available-height)] w-[252px] overflow-y-auto')}>
                <DropdownMenu.Item className={cn(menuItemClass, 'lg:hidden')} onSelect={() => versionFileInputRef.current?.click()}>
                  <FilePlus2 /> Upload new version
                </DropdownMenu.Item>
                <DropdownMenu.Item className={menuItemClass} disabled={downloading} onSelect={handleDownload}>
                  <Download /> {downloading ? 'Preparing…' : 'Download original'}
                </DropdownMenu.Item>
                {totalAssets > 1 && (
                  <>
                    <DropdownMenu.Item className={cn(menuItemClass, 'md:hidden')} disabled={!prevAsset} onSelect={() => prevAsset && navigateAsset(prevAsset.id)}>
                      <ChevronLeft /> Previous file
                    </DropdownMenu.Item>
                    <DropdownMenu.Item className={cn(menuItemClass, 'md:hidden')} disabled={!nextAsset} onSelect={() => nextAsset && navigateAsset(nextAsset.id)}>
                      <ChevronRight /> Next file
                    </DropdownMenu.Item>
                  </>
                )}
                {runtime !== null && (asset.asset_type === 'video' || asset.asset_type === 'audio') && (
                  <TargetMenu
                    after={afterCutSeconds(runtime, mergedCuts(comments, runtime))}
                    target={target}
                    onChange={handleTargetChange}
                  />
                )}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
      </div>

      {currentVersion && (
        <ApprovalBar
          assetId={asset.id}
          versionId={currentVersion.id}
          currentUserId={user?.id}
          versionCreatedBy={currentVersion.created_by}
        />
      )}

      <ReviewWorkspace
        count={comments.length}
        summary={runtime !== null && asset.asset_type === 'audio' && (
          <CutSummary
            cuts={mergedCuts(comments, runtime)}
            duration={runtime}
            target={target}
          />
        )}
        discussion={close => (
          <CommentPanel
            comments={comments as any}
            isLoading={commentsLoading}
            currentUserId={user?.id}
            onResolve={resolveComment}
            onToggleCut={toggleCut}
            onDelete={deleteComment}
            onAddReaction={addReaction}
            onRemoveReaction={removeReaction}
            onReply={pauseVideo}
            onSubmitReply={handleSubmitReply}
            onCollapse={close}
            showExport
          />
        )}
        composer={
          <CommentInput
            assetId={asset.id}
            projectId={asset.project_id}
            assetType={asset.asset_type}
            onSubmit={handleSubmitComment}
            annotationData={annotationData}
          />
        }
      >
        {renderMediaViewer()}
      </ReviewWorkspace>
    </div>
  )
}

export default function ReviewPage({
  params,
}: {
  params: { id: string; assetId: string }
}) {
  const { id: projectId, assetId } = params

  return (
    <ReviewProvider assetId={assetId}>
      <ReviewScreenInner projectId={projectId} />
    </ReviewProvider>
  )
}
