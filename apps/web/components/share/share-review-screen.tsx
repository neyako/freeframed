'use client'

import * as React from 'react'
import {
  Download,
  ArrowLeft,
} from 'lucide-react'
import { ReviewWorkspace } from '@/components/review/review-workspace'
import { IconButton } from '@/components/affect/icon-button'
import { Button } from '@/components/ui/button'
import { Wordmark } from '@/components/shared/wordmark'
import { useAuthStore } from '@/stores/auth-store'
import { useReviewStore } from '@/stores/review-store'
import { ReviewProvider, useReview, type CreateCommentPayload } from '@/components/review/review-provider'
import { VideoPlayer } from '@/components/review/video-player'
import { ImageViewer } from '@/components/review/image-viewer'
import { AudioPlayer } from '@/components/review/audio-player'
import { CommentPanel } from '@/components/review/comment-panel'
import { CommentInput, type CommentDraft } from '@/components/review/comment-input'
import { AnnotationOverlay } from '@/components/review/annotation-overlay'
import { AnnotationCanvas } from '@/components/review/annotation-canvas'
import { CutSummary } from '@/components/review/cut-summary'
import { VersionSwitcher } from '@/components/review/version-switcher'
import { API_URL, fetchShareStreamInfo, handleDownload, resolveStreamUrl } from './share-stream'
import { ShareWatermark } from './share-watermark'
import type { CommentWithReplies } from '@/hooks/use-comments'
import type { SharePermission } from '@/types'

export interface ShareReviewScreenProps {
  token: string
  shareSession?: string | null
  assetId: string
  assetName: string
  viewerName?: string | null
  senderName?: string | null
  permission: SharePermission
  allowDownload: boolean
  watermark: string | null
  onBack?: () => void
}

export function ShareReviewScreen(props: ShareReviewScreenProps) {
  return (
    <ReviewProvider assetId={props.assetId} shareToken={props.token} shareSession={props.shareSession}>
      <ShareReviewInner {...props} />
    </ReviewProvider>
  )
}

function ShareReviewInner({
  token, shareSession, assetName, viewerName, senderName, permission, allowDownload, watermark, onBack,
}: ShareReviewScreenProps) {
  const { asset, versions, isLoading, comments, refetchComments, addComment, pauseVideo } = useReview()
  const currentVersion = useReviewStore((s) => s.currentVersion)
  const isDrawingMode = useReviewStore((s) => s.isDrawingMode)
  const focusedCommentId = useReviewStore((s) => s.focusedCommentId)
  const runtime = currentVersion?.files?.find((f) => f.duration_seconds)?.duration_seconds ?? null

  const canComment = permission === 'comment'
  const versionReady = currentVersion?.processing_status === 'ready'
  const assetId = asset?.id
  const assetType = asset?.asset_type
  const initialStreamUrl = asset?.stream_url ?? null
  const initialPosterUrl = asset?.thumbnail_url ?? null
  const initialVersionId = asset?.latest_version?.id ?? null
  const [streamInfo, setStreamInfo] = React.useState<{ url: string; poster: string | null } | null>(null)
  React.useEffect(() => {
    if (!assetId || assetType !== 'video' || !versionReady) return
    if (initialStreamUrl && (!currentVersion?.id || !initialVersionId || currentVersion.id === initialVersionId)) {
      setStreamInfo({ url: resolveStreamUrl(initialStreamUrl), poster: initialPosterUrl })
      return
    }
    let cancelled = false
    setStreamInfo(null)
    fetchShareStreamInfo(token, assetId, {
      versionId: currentVersion?.id ?? null,
      shareSession,
    })
      .then((info) => {
        if (!cancelled) {
          setStreamInfo({ url: resolveStreamUrl(info.url), poster: info.thumbnail_url ?? null })
        }
      })
      .catch(() => {
        if (!cancelled) setStreamInfo(null)
      })
    return () => { cancelled = true }
  }, [token, assetId, assetType, currentVersion?.id, initialStreamUrl, initialPosterUrl, initialVersionId, shareSession, versionReady])

  // Guest identity flow for non-authenticated users
  const [guestIdentity, setGuestIdentity] = React.useState<{ name: string; email: string } | null>(null)
  const [showGuestPrompt, setShowGuestPrompt] = React.useState(false)
  // Settles when the guest saves or cancels the name prompt, so the comment
  // box keeps the draft until the comment actually posts
  const identityWaitRef = React.useRef<{ resolve: () => void; reject: (err: Error) => void } | null>(null)
  React.useEffect(() => {
    try {
      const stored = localStorage.getItem('ff_guest_identity')
      if (stored) setGuestIdentity(JSON.parse(stored))
    } catch {}
  }, [])
  const isLoggedIn = Boolean(viewerName)
  // Guests are identified by the name/email they gave when commenting.
  const watermarkText = watermark && (isLoggedIn
    ? watermark
    : guestIdentity?.email || guestIdentity?.name || watermark)
  const watermarkOverlay = watermarkText ? <ShareWatermark text={watermarkText} /> : null

  // Resolve viewer's user id so own comments get edit/delete controls
  const authUser = useAuthStore((s) => s.user)
  const fetchUser = useAuthStore((s) => s.fetchUser)
  React.useEffect(() => {
    if (isLoggedIn && !authUser) void fetchUser()
  }, [isLoggedIn, authUser, fetchUser])
  const currentUserId = isLoggedIn ? authUser?.id : undefined

  // Own-comment mutations carry the share context — the viewer has no project access
  const mutationQuery = React.useMemo(() => {
    const params = new URLSearchParams({ share_token: token })
    if (shareSession) params.set('share_session', shareSession)
    return params.toString()
  }, [token, shareSession])

  // Guest-authored comment ids from this browser — drives own-comment delete controls.
  // Guest emails are never exposed in comment payloads, so posted ids are the marker.
  const guestMineKey = `ff_guest_mine:${token}`
  const [ownGuestCommentIds, setOwnGuestCommentIds] = React.useState<string[]>([])
  React.useEffect(() => {
    try {
      const stored = localStorage.getItem(guestMineKey)
      if (stored) setOwnGuestCommentIds(JSON.parse(stored))
    } catch {}
  }, [guestMineKey])
  const rememberOwnGuestComment = React.useCallback((commentId: string) => {
    setOwnGuestCommentIds((prev) => {
      if (prev.includes(commentId)) return prev
      const next = [...prev, commentId]
      try { localStorage.setItem(guestMineKey, JSON.stringify(next)) } catch {}
      return next
    })
  }, [guestMineKey])

  const findComment = React.useCallback((id: string): CommentWithReplies | null => {
    for (const c of comments as CommentWithReplies[]) {
      if (c.id === id) return c
      const reply = c.replies.find((r) => r.id === id)
      if (reply) return reply
    }
    return null
  }, [comments])

  const handleDeleteComment = React.useCallback(async (commentId: string) => {
    const { api } = await import('@/lib/api')
    const target = findComment(commentId)
    if (target?.guest_author_id) {
      const email = guestIdentity?.email ?? ''
      const params = new URLSearchParams({ guest_email: email })
      if (shareSession) params.set('share_session', shareSession)
      const res = await fetch(`${API_URL}/share/${token}/comments/${commentId}?${params.toString()}`, {
        method: 'DELETE',
        credentials: 'include',
      })
      if (!res.ok) throw new Error('Failed to delete comment')
    } else {
      await api.delete(`/comments/${commentId}?${mutationQuery}`)
    }
    refetchComments().catch(() => {})
  }, [findComment, guestIdentity, mutationQuery, refetchComments, shareSession, token])

  const submitComment = React.useCallback(async (body: string, timecodeStart?: number, timecodeEnd?: number, annotationData?: Record<string, unknown>, parentId?: string) => {
    const payload: CreateCommentPayload = { body }
    if (parentId) payload.parent_id = parentId
    if (currentVersion?.id) payload.version_id = currentVersion.id
    if (timecodeStart != null) payload.timecode_start = timecodeStart
    if (timecodeEnd != null) payload.timecode_end = timecodeEnd
    if (annotationData) payload.annotation = { drawing_data: annotationData }
    // addComment posts to the share endpoint and appends the returned comment
    // locally — no refetch needed, which matters on slow (remote) connections.
    const comment = await addComment(payload)
    if (!isLoggedIn) rememberOwnGuestComment(comment.id)
  }, [addComment, currentVersion, isLoggedIn, rememberOwnGuestComment])

  const ensureGuestIdentity = React.useCallback(async () => {
    if (isLoggedIn || localStorage.getItem('ff_guest_identity')) return
    await new Promise<void>((resolve, reject) => {
      identityWaitRef.current = { resolve, reject }
      setShowGuestPrompt(true)
    })
  }, [isLoggedIn])

  const handleGuestIdentitySave = React.useCallback((name: string, email: string) => {
    const identity = { name, email }
    setGuestIdentity(identity)
    localStorage.setItem('ff_guest_identity', JSON.stringify(identity))
    setShowGuestPrompt(false)
    identityWaitRef.current?.resolve()
    identityWaitRef.current = null
  }, [])

  const handleGuestIdentityCancel = React.useCallback(() => {
    setShowGuestPrompt(false)
    identityWaitRef.current?.reject(new Error('Add your name and email to post'))
    identityWaitRef.current = null
  }, [])

  if (isLoading || !asset) {
    return <div className="flex items-center justify-center h-dvh bg-bg-primary"><span className="text-[13px] text-text-tertiary">Loading…</span></div>
  }

  return (
    <div className="flex flex-col h-dvh bg-bg-primary text-text-primary">
      <header className="review-header flex shrink-0 items-center gap-3 px-3 sm:px-6">
        {onBack ? <IconButton label="Back to folder" icon={<ArrowLeft />} onClick={onBack} /> : (
          <Wordmark showName={false} className="text-lg" />
        )}
        <div className="min-w-0 flex-1">
          <h1 className="line-clamp-2 break-words text-sm font-semibold leading-tight tracking-tight sm:line-clamp-1 sm:text-base">{assetName}</h1>
          {senderName && <p className="review-desktop truncate text-xs text-text-tertiary">Shared by {senderName}</p>}
        </div>
        <VersionSwitcher versions={versions} />
        {allowDownload && (
          <Button variant="secondary" aria-label="Download" onClick={() => handleDownload(token, asset.id, shareSession, currentVersion?.id)}>
            <Download /><span className="hidden sm:inline">Download</span>
          </Button>
        )}
      </header>

      <ReviewWorkspace
        count={comments.length}
        summary={runtime !== null && asset.asset_type === 'video' && comments.some(c => c.is_cut) && (
          <CutSummary comments={comments} duration={runtime} target={null} />
        )}
        discussion={canComment || comments.length ? close => (
          <CommentPanel
            comments={comments}
            guest
            onCollapse={close}
            currentUserId={currentUserId}
            mutationQuery={mutationQuery}
            ownGuestCommentIds={ownGuestCommentIds}
            onDelete={handleDeleteComment}
            onReply={pauseVideo}
            onSubmitReply={canComment ? async (parentId: string, body: string) => {
              await ensureGuestIdentity()
              await submitComment(body, undefined, undefined, undefined, parentId)
            } : undefined}
          />
        ) : undefined}
        composer={canComment && (
          <CommentInput
            assetId={asset.id}
            projectId=""
            assetType={asset.asset_type}
            visibilityLocked
            onSubmit={async ({ body, timecodeStart, timecodeEnd, annotation: annotationData }: CommentDraft) => {
              await ensureGuestIdentity()
              await submitComment(body, timecodeStart, timecodeEnd, annotationData)
            }}
          />
        )}
      >
        {asset.asset_type === 'video' && versionReady && streamInfo ? (
          <VideoPlayer
            assetId={asset.id}
            key={streamInfo.url}
            comments={comments}
            className="flex-1"
            initialStreamUrl={streamInfo.url}
            poster={streamInfo.poster}
            overlay={
              <>
                <AnnotationOverlay key={focusedCommentId ?? 'none'} />
                {isDrawingMode && <AnnotationCanvas />}
                {watermarkOverlay}
              </>
            }
          />
        ) : asset.asset_type === 'audio' && versionReady ? (
          <div className="relative flex-1 flex flex-col">
            <AudioPlayer asset={asset} version={currentVersion} comments={comments} className="flex-1" />
            {watermarkOverlay}
          </div>
        ) : asset.asset_type === 'image' && versionReady ? (
          <div className="relative flex-1 flex items-center justify-center p-4 overflow-hidden">
            <ImageViewer
              asset={asset}
              version={currentVersion}
              annotationCanvas={
                <>
                  <AnnotationOverlay key={focusedCommentId ?? 'none'} />
                  {isDrawingMode && <AnnotationCanvas />}
                </>
              }
            />
            {watermarkOverlay}
          </div>
        ) : (
          <div className="flex-1 flex items-center justify-center">
            <span className="text-[13px] text-text-tertiary">Loading…</span>
          </div>
        )}
      </ReviewWorkspace>

      {/* Guest identity prompt */}
      {showGuestPrompt && !isLoggedIn && (
        <GuestIdentityPrompt
          onSave={handleGuestIdentitySave}
          onCancel={handleGuestIdentityCancel}
        />
      )}
    </div>
  )
}

// ─── Guest Identity Prompt ───────────────────────────────────────────────────

function GuestIdentityPrompt({ onSave, onCancel }: { onSave: (name: string, email: string) => void; onCancel: () => void }) {
  const [name, setName] = React.useState('')
  const [email, setEmail] = React.useState('')

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4"
      role="dialog"
      aria-modal="true"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onCancel()
        if (e.key === 'Enter' && !e.nativeEvent.isComposing && name.trim() && email.trim()) onSave(name.trim(), email.trim())
      }}
    >
      <div className="animate-ff-rise-in w-full max-w-sm rounded border border-border bg-bg-elevated p-5">
        <h3 className="text-sm font-semibold text-text-primary mb-1">Leave a comment</h3>
        <p className="text-xs text-text-tertiary mb-4">Enter your name and email to comment on this shared asset.</p>
        <div className="space-y-3">
          <input
            type="text"
            placeholder="Your name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full rounded-md border border-border bg-bg-tertiary px-3 py-2 text-sm text-text-primary placeholder:text-text-tertiary focus:outline-none focus:border-accent"
            autoFocus
          />
          <input
            type="email"
            placeholder="Email address"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full rounded-md border border-border bg-bg-tertiary px-3 py-2 text-sm text-text-primary placeholder:text-text-tertiary focus:outline-none focus:border-accent"
          />
        </div>
        <div className="flex items-center justify-end gap-2 mt-4">
          <button onClick={onCancel} className="px-3 py-1.5 text-xs text-text-tertiary hover:text-text-primary transition-colors">
            Cancel
          </button>
          <button
            disabled={!name.trim() || !email.trim()}
            onClick={() => onSave(name.trim(), email.trim())}
            className="px-4 py-1.5 rounded-md bg-text-primary text-xs font-medium text-text-inverse hover:opacity-90 disabled:opacity-50 transition-opacity"
          >
            Continue
          </button>
        </div>
      </div>
    </div>
  )
}
