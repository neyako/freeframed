'use client'

import * as React from 'react'
import useSWR from 'swr'
import { CheckCircle2, XCircle, Clock, Link2 } from 'lucide-react'
import { cn, copyToClipboard, isSendEnter } from '@/lib/utils'
import { useAutoGrow } from '@/hooks/use-auto-grow'
import { Button } from '@/components/ui/button'
import { Avatar } from '@/components/shared/avatar'
import { api } from '@/lib/api'
import type { Approval, User, ApprovalStatus } from '@/types'

// ─── Extended approval type ───────────────────────────────────────────────────

interface ApprovalWithUser extends Approval {
  user?: User
}

interface ApprovalsResponse {
  approvals: ApprovalWithUser[]
}

type ApprovalListResponse = ApprovalWithUser[] | ApprovalsResponse

// ─── Status visual config ─────────────────────────────────────────────────────

const statusConfig: Record<
  ApprovalStatus,
  { icon: React.ReactNode; label: string; className: string }
> = {
  approved: {
    icon: <CheckCircle2 className="h-4 w-4" />,
    label: 'Approved',
    className: 'text-text-primary',
  },
  rejected: {
    icon: <XCircle className="h-4 w-4" />,
    label: 'Changes requested',
    className: 'text-accent',
  },
  pending: {
    icon: <Clock className="h-4 w-4" />,
    label: 'Pending',
    className: 'text-text-tertiary',
  },
}

// ─── Props ────────────────────────────────────────────────────────────────────

interface ApprovalBarProps {
  assetId: string
  versionId: string
  currentUserId?: string
  versionCreatedBy?: string
  className?: string
}

// ─── Request-changes note dialog (inline) ────────────────────────────────────

interface RejectNoteProps {
  onConfirm: (note: string) => Promise<void>
  onCancel: () => void
  /** "Send to Claude" when an agent made this version: it wakes on this */
  confirmLabel: string
}

function RejectNoteDialog({ onConfirm, onCancel, confirmLabel }: RejectNoteProps) {
  const [note, setNote] = React.useState('')
  const [submitting, setSubmitting] = React.useState(false)
  const [copied, setCopied] = React.useState(false)
  const textareaRef = React.useRef<HTMLTextAreaElement>(null)
  const copiedTimer = React.useRef<ReturnType<typeof setTimeout>>()
  useAutoGrow(textareaRef, note)
  React.useEffect(() => () => clearTimeout(copiedTimer.current), [])

  async function handleConfirm() {
    if (submitting) return
    setSubmitting(true)
    try {
      await onConfirm(note)
    } catch {
      // The bar shows the error and closes the dialog
    } finally {
      setSubmitting(false)
    }
  }

  async function handleCopyLink() {
    // Only says "Copied" when the write landed (works over plain HTTP too)
    if (await copyToClipboard(window.location.href)) {
      setCopied(true)
      clearTimeout(copiedTimer.current)
      copiedTimer.current = setTimeout(() => setCopied(false), 2000)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div role="dialog" aria-modal="true" aria-labelledby="reject-note-title" className="w-full max-w-sm rounded border border-border bg-bg-elevated p-5">
        <h3 id="reject-note-title" className="text-sm font-semibold text-text-primary mb-3">Request changes</h3>
        {/* 16px below md keeps iOS Safari from zooming on focus */}
        <textarea
          ref={textareaRef}
          rows={3}
          className="block w-full resize-none overflow-y-auto rounded-md border border-border bg-bg-secondary px-3 py-2 text-[16px] leading-normal text-text-primary placeholder:text-text-tertiary focus:outline-none focus:border-accent max-h-[40vh] md:text-sm"
          placeholder="Anything the comments don't cover (optional)"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => {
            // Desktop Enter sends; Shift+Enter, IME composition and touch Return add a newline
            if (isSendEnter(e)) {
              e.preventDefault()
              void handleConfirm()
            }
          }}
          autoFocus
        />
        <div className="mt-3 flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={() => void handleCopyLink()} className="mr-auto">
            <Link2 className="h-4 w-4" />
            {copied ? 'Copied' : 'Copy review link'}
          </Button>
          <Button variant="ghost" size="sm" onClick={onCancel} disabled={submitting}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            size="sm"
            onClick={handleConfirm}
            loading={submitting}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  )
}

// ─── Approval bar ─────────────────────────────────────────────────────────────

export function ApprovalBar({ assetId, versionId, currentUserId, versionCreatedBy, className }: ApprovalBarProps) {
  const swrKey = assetId ? `/assets/${assetId}/approvals?version_id=${versionId}` : null

  const { data, error, isLoading, mutate } = useSWR<ApprovalListResponse>(
    swrKey,
    (key: string) => api.get<ApprovalListResponse>(key),
    { revalidateOnFocus: false },
  )

  const [approving, setApproving] = React.useState(false)
  const [showRejectDialog, setShowRejectDialog] = React.useState(false)
  const [actionError, setActionError] = React.useState<string | null>(null)

  const approvals = Array.isArray(data) ? data : data?.approvals ?? []
  const myApproval = approvals.find((a) => a.user_id === currentUserId)
  const isUploader = Boolean(versionCreatedBy && versionCreatedBy === currentUserId)
  const { data: uploaders } = useSWR<User[]>(
    versionCreatedBy && !isUploader ? `/users?ids=${versionCreatedBy}` : null,
    (key: string) => api.get<User[]>(key),
    { revalidateOnFocus: false },
  )
  const agentUploader = uploaders?.[0]?.is_agent ? uploaders[0] : null

  async function handleApprove() {
    setApproving(true)
    setActionError(null)
    try {
      await api.post(`/assets/${assetId}/approve`, { version_id: versionId })
      await mutate()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to approve')
    } finally {
      setApproving(false)
    }
  }

  async function handleUndo() {
    setApproving(true)
    setActionError(null)
    try {
      await api.delete(`/assets/${assetId}/approval?version_id=${versionId}`)
      await mutate()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to undo')
    } finally {
      setApproving(false)
    }
  }

  async function handleReject(note: string) {
    setActionError(null)
    try {
      await api.post(`/assets/${assetId}/reject`, { version_id: versionId, note })
      await mutate()
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to request changes')
      throw err
    } finally {
      setShowRejectDialog(false)
    }
  }

  // Summary counts
  const approvedCount = approvals.filter((a) => a.status === 'approved').length
  const rejectedCount = approvals.filter((a) => a.status === 'rejected').length
  const pendingCount = approvals.filter((a) => a.status === 'pending').length

  if (error) {
    return (
      <div className={cn('border-b border-border bg-bg-secondary px-4 py-2 text-xs font-medium text-accent', className)}>
        Unable to load approvals
      </div>
    )
  }

  // Nothing to show or do: no approvals yet and you can't approve your own upload
  if (!isLoading && !actionError && approvals.length === 0 && (!currentUserId || isUploader)) return null

  return (
    <>
      {showRejectDialog && (
        <RejectNoteDialog
          onConfirm={handleReject}
          onCancel={() => setShowRejectDialog(false)}
          confirmLabel={agentUploader ? `Send to ${agentUploader.name}` : 'Request changes'}
        />
      )}

      <div
        className={cn(
          'flex h-10 items-center gap-3 px-4 border-b border-border',
          className,
        )}
      >
        {/* Loading */}
        {isLoading && (
          <div className="flex items-center gap-2">
            <span className="text-[12.5px] text-text-tertiary">Loading approvals…</span>
          </div>
        )}

        {/* Reviewer list */}
        {!isLoading && approvals.length > 0 && (
          <div className="flex items-center gap-2 flex-1 min-w-0 overflow-x-auto">
            <div className="flex items-center gap-1.5">
              {approvals.map((approval) => {
                const config = statusConfig[approval.status]
                return (
                  <div
                    key={approval.id}
                    className="flex items-center gap-1"
                    title={`${approval.user?.name ?? 'Unknown'}: ${config.label}`}
                  >
                    <Avatar
                      src={approval.user?.avatar_url}
                      name={approval.user?.name}
                      size="sm"
                    />
                    <span className={cn('shrink-0', config.className)}>
                      {config.icon}
                    </span>
                  </div>
                )
              })}
            </div>

            {/* Summary; on phones the avatars' status icons and "You ..." say it */}
            <div className="hidden sm:flex items-center gap-2 ml-2 shrink-0">
              {approvedCount > 0 && (
                <span className="text-[12.5px] text-text-secondary">
                  {approvedCount} approved
                </span>
              )}
              {rejectedCount > 0 && (
                <span className="text-[12.5px] text-accent">
                  {rejectedCount} requested changes
                </span>
              )}
              {pendingCount > 0 && (
                <span className="text-[12.5px] text-text-tertiary">
                  {pendingCount} pending
                </span>
              )}
            </div>
          </div>
        )}


        {/* Error */}
        {actionError && (
          <span className="text-xs text-accent shrink-0">{actionError}</span>
        )}

        {/* Action buttons */}
        {currentUserId && isUploader && (
          <span className="ml-auto shrink-0 text-[12.5px] text-text-tertiary">Your upload</span>
        )}

        {currentUserId && !isUploader && (
          <div className="flex items-center gap-2 shrink-0 ml-auto">
            {myApproval?.status === 'approved' && (
              <span className="inline-flex items-center gap-1 text-xs text-text-primary font-medium">
                <CheckCircle2 className="h-4 w-4" />
                You approved
              </span>
            )}
            {myApproval?.status === 'rejected' && (
              <span className="inline-flex items-center gap-1 text-xs text-accent font-medium">
                <XCircle className="h-4 w-4" />
                You requested changes
              </span>
            )}
            {(myApproval?.status === 'approved' || myApproval?.status === 'rejected') && (
              <Button variant="ghost" size="sm" onClick={handleUndo} disabled={approving}>
                Undo
              </Button>
            )}
            {(!myApproval || myApproval.status === 'pending') && (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowRejectDialog(true)}
                  disabled={approving}
                  className="text-accent hover:bg-accent-muted"
                >
                  <XCircle className="h-4 w-4" />
                  Request changes
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={handleApprove}
                  disabled={approving}
                >
                  <CheckCircle2 className="h-4 w-4" />
                  {approving ? 'Approving…' : 'Approve'}
                </Button>
              </>
            )}
          </div>
        )}
      </div>
    </>
  )
}
