"use client";

import * as React from "react";
import {
  CheckCircle2,
  Scissors,
  ChevronDown,
  ChevronRight,
  MessageCircle,
  Reply,
  Smile,
  MoreHorizontal,
  Pencil,
  Link2,
  Trash2,
  ArrowUpDown,
  Search,
  X,
  Check,
  Lock,
  Download,
} from "lucide-react";
import { api } from "@/lib/api";
import { cn, copyToClipboard, formatTime, isSendEnter } from "@/lib/utils";
import { formatSpan } from "@/lib/cuts";
import { Timecode, TimecodeRange } from "@/components/shared/timecode";
import { ThreadAuthor } from "@/components/affect/thread-author";
import { IconButton } from "@/components/affect/icon-button";
import { useReviewStore, useFormatPosition } from "@/stores/review-store";
import { useAutoGrow } from "@/hooks/use-auto-grow";
import { Linkified } from "@/components/review/linkified";
import { LinkEmbed, firstEmbeddableUrl } from "@/components/review/link-embed";
import { CommentAttachment } from "@/components/review/comment-attachment";
import type { CommentWithReplies } from "@/hooks/use-comments";
import {
  exportComments,
  FpsRequiredError,
  type ExportFormat,
} from "@/lib/export-comments";
import { FpsPromptDialog } from "@/components/review/fps-prompt-dialog";
import { useToast } from "@/components/shared/toast";

// ─── Props ────────────────────────────────────────────────────────────────────

interface CommentPanelProps {
  guest?: boolean;
  onCollapse?: () => void;
  comments: CommentWithReplies[];
  isLoading?: boolean;
  currentUserId?: string;
  /** Omit to hide resolve controls (e.g. share viewers can't resolve) */
  onResolve?: (commentId: string) => Promise<void>;
  /** Mark a range comment as a cut, or back. Omit for guests. */
  onToggleCut?: (commentId: string) => Promise<void>;
  onDelete: (commentId: string) => Promise<void>;
  /** Omit both to hide reaction controls (share viewers can't react) */
  onAddReaction?: (commentId: string, emoji: string) => Promise<void>;
  onRemoveReaction?: (commentId: string, emoji: string) => Promise<void>;
  onReply: (parentId: string) => void;
  onSubmitReply?: (parentId: string, body: string) => Promise<void>;
  /** Query string appended to own-comment mutations (share-link auth context) */
  mutationQuery?: string;
  /** Guest-authored comment IDs posted from this browser (share viewer own-comment detection) */
  ownGuestCommentIds?: string[];
  className?: string;
  /** Show the export-to-NLE menu. Members-only — the guest share viewer must
   * leave this off (the export endpoint 401s for unauthenticated guests). */
  showExport?: boolean;
}

// ─── Emoji picker ────────────────────────────────────────────────────────────

const QUICK_EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🔥"];

const REPLY_EMOJIS = [
  "👍",
  "👎",
  "❤️",
  "🔥",
  "👀",
  "🎉",
  "😂",
  "😮",
  "😢",
  "💯",
  "✅",
  "❌",
  "⭐",
  "💡",
  "🤔",
  "👏",
];

function useClickOutside(
  ref: React.RefObject<HTMLElement | null>,
  handler: () => void,
  active: boolean,
) {
  React.useEffect(() => {
    if (!active) return;
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) handler();
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [active, ref, handler]);
}

// ─── Dropdown wrapper ────────────────────────────────────────────────────────

function Dropdown({
  open,
  onClose,
  children,
  className,
  align = "left",
}: {
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
  className?: string;
  align?: "left" | "right";
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [openUp, setOpenUp] = React.useState(false);
  useClickOutside(ref, onClose, open);

  // The comment list scrolls and clips; open upward when the menu would run
  // past its bottom (the last comments sit right above the composer)
  React.useLayoutEffect(() => {
    if (!open) {
      setOpenUp(false);
      return;
    }
    const el = ref.current;
    let scroller = el?.parentElement;
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) {
      scroller = scroller.parentElement;
    }
    if (el && scroller) {
      setOpenUp(el.getBoundingClientRect().bottom > scroller.getBoundingClientRect().bottom);
    }
  }, [open]);

  if (!open) return null;

  return (
    <div
      ref={ref}
      className={cn(
        "absolute z-50 rounded-md border border-border-strong bg-bg-elevated shadow-2xl p-1 duration-100 animate-ff-pop-in",
        openUp ? "bottom-full mb-1" : "top-full mt-1",
        align === "right" ? "right-0" : "left-0",
        className,
      )}
    >
      {children}
    </div>
  );
}

// ─── Context menu ────────────────────────────────────────────────────────────

function CommentMenu({
  isOwn,
  canEdit,
  commentId,
  assetId,
  versionId,
  onEdit,
  onDelete,
}: {
  isOwn: boolean;
  /** Guest-authored comments can be deleted but not edited (no API support) */
  canEdit: boolean;
  commentId: string;
  assetId?: string;
  versionId?: string;
  onEdit: () => void;
  onDelete: (commentId: string) => Promise<void>;
}) {
  const [open, setOpen] = React.useState(false);

  // Only show menu for own comments — others only get emoji reactions
  if (!isOwn) return null;

  return (
    <div className="relative">
      <button
        onClick={() => setOpen((p) => !p)}
        className="h-7 w-7 flex items-center justify-center rounded-full text-text-tertiary hover:text-text-secondary hover:bg-bg-tertiary transition-colors"
      >
        <MoreHorizontal className="h-4 w-4" />
      </button>
      <Dropdown
        open={open}
        onClose={() => setOpen(false)}
        align="right"
        className="w-44"
      >
        {canEdit && (
          <button
            className="flex w-full items-center gap-2.5 rounded px-2 py-1.5 text-[13px] text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors"
            onClick={() => { onEdit(); setOpen(false) }}
          >
            <Pencil className="h-3.5 w-3.5" />
            Edit
          </button>
        )}
        <button
          className="flex w-full items-center gap-2.5 rounded px-2 py-1.5 text-[13px] text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors"
          onClick={() => {
            let url: URL
            if (assetId && window.location.pathname.match(/\/projects\/[^/]+$/)) {
              url = new URL(`${window.location.pathname}/assets/${assetId}`, window.location.origin)
            } else {
              url = new URL(window.location.href)
            }
            url.searchParams.set('commentId', commentId)
            if (versionId) url.searchParams.set('versionId', versionId)
            void copyToClipboard(url.toString())
            setOpen(false)
          }}
        >
          <Link2 className="h-3.5 w-3.5" />
          Copy link
        </button>
        <button
          className="flex w-full items-center gap-2.5 rounded px-2 py-1.5 text-[13px] text-accent hover:bg-bg-hover transition-colors"
          onClick={() => {
            onDelete(commentId);
            setOpen(false);
          }}
        >
          <Trash2 className="h-3.5 w-3.5" />
          Delete
        </button>
      </Dropdown>
    </div>
  );
}

function ReplyInput({
  parentId,
  author,
  onSubmit,
  onCancel,
}: {
  parentId: string;
  author: string;
  onSubmit: (parentId: string, body: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [body, setBody] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const [emojiOpen, setEmojiOpen] = React.useState(false);
  const inputRef = React.useRef<HTMLTextAreaElement>(null);
  const emojiRef = React.useRef<HTMLDivElement>(null);
  useAutoGrow(inputRef, body);

  React.useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Close emoji picker on outside click
  React.useEffect(() => {
    if (!emojiOpen) return;
    function handleClick(e: MouseEvent) {
      if (emojiRef.current && !emojiRef.current.contains(e.target as Node)) {
        setEmojiOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [emojiOpen]);

  async function handleSubmit() {
    const trimmed = body.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      await onSubmit(parentId, trimmed);
      setBody("");
      onCancel();
    } catch {
      // error handled upstream
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="reply-composer animate-ff-row-in">
      <div className="flex items-center justify-between gap-2 pl-1">
        <span className="truncate text-[13px] text-text-secondary">Replying to <strong className="font-medium text-text-primary">{author}</strong></span>
        <button type="button" onClick={onCancel} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-bg-hover hover:text-text-primary" aria-label="Cancel reply">
          <X size={16} />
        </button>
      </div>
      <div className="flex items-end gap-1">
        <textarea
          ref={inputRef}
          rows={1}
          className="min-w-0 flex-1 resize-none overflow-y-auto text-text-primary placeholder:text-text-tertiary"
          aria-label={`Reply to ${author}`}
          placeholder="Reply…"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (isSendEnter(e)) {
              e.preventDefault();
              handleSubmit();
            }
            if (e.key === "Escape") onCancel();
          }}
        />
        <div className="review-desktop relative" ref={emojiRef}>
          <button
            onClick={() => setEmojiOpen((p) => !p)}
            className="h-7 w-7 flex items-center justify-center rounded-md text-text-tertiary hover:bg-bg-tertiary hover:text-text-secondary transition-colors"
            title="Add emoji"
          >
            <Smile className="h-4 w-4" />
          </button>
          {emojiOpen && (
            <div className="absolute bottom-full right-0 mb-2 z-50 rounded-lg border border-border bg-bg-elevated shadow-2xl p-1.5 duration-100 w-[200px] animate-ff-rise-in">
              <div className="grid grid-cols-8 gap-px">
                {REPLY_EMOJIS.map((e) => (
                  <button
                    key={e}
                    className="h-6 w-6 rounded flex items-center justify-center text-sm hover:bg-bg-hover transition-colors"
                    onClick={() => {
                      setBody((prev) => prev + e);
                      setEmojiOpen(false);
                      inputRef.current?.focus();
                    }}
                  >
                    {e}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
        <button
          aria-label="Send reply"
          onClick={handleSubmit}
          disabled={!body.trim() || submitting}
          className="post-button ff-button"
        >
          Post
        </button>
      </div>
    </div>
  );
}

// ─── Single comment item ──────────────────────────────────────────────────────

interface CommentItemProps {
  comment: CommentWithReplies;
  guest?: boolean;
  depth?: number;
  currentUserId?: string;
  replyingTo?: string | null;
  /** Id of a just-posted own comment to flash-highlight (scroll companion) */
  flashCommentId?: string | null;
  /** Omit to hide resolve controls (e.g. share viewers can't resolve) */
  onResolve?: (commentId: string) => Promise<void>;
  /** Mark a range comment as a cut, or back. Omit for guests. */
  onToggleCut?: (commentId: string) => Promise<void>;
  onDelete: (commentId: string) => Promise<void>;
  /** Omit both to hide reaction controls (share viewers can't react) */
  onAddReaction?: (commentId: string, emoji: string) => Promise<void>;
  onRemoveReaction?: (commentId: string, emoji: string) => Promise<void>;
  onReply: (parentId: string) => void;
  onSubmitReply?: (parentId: string, body: string) => Promise<void>;
  /** Query string appended to own-comment mutations (share-link auth context) */
  mutationQuery?: string;
  /** Guest-authored comment IDs posted from this browser (share viewer own-comment detection) */
  ownGuestCommentIds?: string[];
}

function CommentItem({
  comment,
  guest,
  depth = 0,
  currentUserId,
  replyingTo,
  flashCommentId,
  onResolve,
  onToggleCut,
  onDelete,
  onAddReaction,
  onRemoveReaction,
  onReply,
  onSubmitReply,
  mutationQuery,
  ownGuestCommentIds,
}: CommentItemProps) {
  const seekTo = useReviewStore((s) => s.seekTo);
  const setActiveAnnotation = useReviewStore((s) => s.setActiveAnnotation);
  const setFocusedCommentId = useReviewStore((s) => s.setFocusedCommentId);
  const formatPosition = useFormatPosition();
  const isFocused = useReviewStore((s) => s.focusedCommentId === comment.id);
  const itemRef = React.useRef<HTMLDivElement>(null);
  const [showReplies, setShowReplies] = React.useState(false);
  const hasNewReply = comment.replies?.some(r => r.id === flashCommentId);
  React.useEffect(() => {
    if (hasNewReply) setShowReplies(true);
  }, [hasNewReply]);

  const [showEmojiPicker, setShowEmojiPicker] = React.useState(false);
  const [resolving, setResolving] = React.useState(false);
  const [editing, setEditing] = React.useState(false);
  const [editBody, setEditBody] = React.useState(comment.body);
  const editRef = React.useRef<HTMLTextAreaElement>(null);
  // Keyed on the open state too, so the box fits the text the moment it opens
  useAutoGrow(editRef, editing ? editBody : "");
  const [saving, setSaving] = React.useState(false);

  // Scroll into view when focused from progress bar marker click
  React.useEffect(() => {
    if (isFocused && itemRef.current) {
      itemRef.current.scrollIntoView({ block: "center" });
    }
  }, [isFocused]);

  const authorName =
    comment.author?.name ?? comment.guest_author?.name ?? "Unknown";
  const isOwn =
    !!(currentUserId && comment.author_id === currentUserId) ||
    (!!comment.guest_author_id && !!ownGuestCommentIds?.includes(comment.id));
  const avatarUrl = comment.author?.avatar_url ?? null;
  const isReplyingHere = replyingTo === comment.id && depth === 0;
  React.useLayoutEffect(() => {
    const item = itemRef.current;
    const list = item?.parentElement;
    if (!isReplyingHere || !item || !list) return;

    function revealThread() {
      item?.scrollIntoView?.({ block: "end" });
    }

    revealThread();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(revealThread);
    observer.observe(list);
    return () => observer.disconnect();
  }, [isReplyingHere]);

  // Group reactions by emoji
  const reactionGroups = React.useMemo(() => {
    const groups: Record<
      string,
      { emoji: string; count: number; userReacted: boolean }
    > = {};
    for (const r of comment.reactions ?? []) {
      if (!groups[r.emoji]) {
        groups[r.emoji] = { emoji: r.emoji, count: 0, userReacted: false };
      }
      groups[r.emoji].count++;
      if (r.user_id === currentUserId) groups[r.emoji].userReacted = true;
    }
    return Object.values(groups);
  }, [comment.reactions, currentUserId]);

  async function handleResolve() {
    if (!onResolve) return;
    setResolving(true);
    try {
      await onResolve(comment.id);
    } finally {
      setResolving(false);
    }
  }

  const canReact = Boolean(onAddReaction && onRemoveReaction);
  const embedUrl = React.useMemo(() => firstEmbeddableUrl(comment.body), [comment.body]);
  const [togglingCut, setTogglingCut] = React.useState(false);
  const isRange =
    depth === 0 &&
    comment.timecode_start !== null &&
    comment.timecode_end !== null &&
    comment.timecode_end !== undefined &&
    comment.timecode_end > comment.timecode_start;

  async function handleReactionClick(emoji: string, userReacted: boolean) {
    if (userReacted) await onRemoveReaction?.(comment.id, emoji);
    else await onAddReaction?.(comment.id, emoji);
  }

  async function handleQuickEmoji(emoji: string) {
    setShowEmojiPicker(false);
    const existing = reactionGroups.find((r) => r.emoji === emoji);
    if (existing?.userReacted) await onRemoveReaction?.(comment.id, emoji);
    else await onAddReaction?.(comment.id, emoji);
  }

  const flash = flashCommentId === comment.id;
  // Touch has no hover: a note's actions show once it's tapped (focused)
  const touchActions = isFocused ? "pointer-coarse:opacity-100" : "pointer-coarse:[&:not(:focus-within)]:sr-only";
  return (
    <div
      ref={itemRef}
      data-comment-id={comment.id}
      data-focused={isFocused || undefined}
      className={cn(
        "group/comment relative cursor-pointer",
        flash && "animate-ff-row-in",
        depth > 0
          ? "ml-3 pl-4 border-l border-border"
          : "discussion-note",
      )}
      onClick={(e) => {
        if ((e.target as Element).closest("button, a, textarea")) return;
        e.stopPropagation();
        setFocusedCommentId(comment.id);
        if (
          comment.timecode_start !== null &&
          comment.timecode_start !== undefined
        ) {
          seekTo(comment.timecode_start, true);
        }
        setActiveAnnotation(
          comment.annotation ? comment.annotation.drawing_data : null,
        );
      }}
    >
      {comment.is_cut && depth === 0 && (
        <span className="cut-hatch absolute left-0 inset-y-3 w-[3px]" aria-hidden />
      )}
      <div className={cn("min-w-0", depth > 0 && "py-2")}>
        <div className="relative flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1">
          <div className="flex min-w-0 flex-[1_1_108px] items-center gap-2">
            <ThreadAuthor name={authorName} src={avatarUrl} own={isOwn} createdAt={comment.created_at} />
          </div>
          {comment.annotation && (
            <button
              className="inline-flex items-center justify-center h-5 w-5 -mx-1 rounded text-text-tertiary hover:text-text-primary hover:bg-bg-tertiary"
              onClick={() => {
                setActiveAnnotation(comment.annotation!.drawing_data);
                setFocusedCommentId(comment.id);
                if (
                  comment.timecode_start !== null &&
                  comment.timecode_start !== undefined
                ) {
                  seekTo(comment.timecode_start, true);
                }
              }}
              title="Show annotation"
            >
              <Pencil className="h-3 w-3" />
            </button>
          )}
          {comment.author?.is_agent && (
            <span className="shrink-0 text-[11.5px] text-text-tertiary">Agent</span>
          )}
          {comment.visibility === "internal" && (
            <Lock className="h-3 w-3 shrink-0 text-text-tertiary" aria-label="Team only" />
          )}
          <div className="ml-auto flex shrink-0 items-center gap-0.5">
            {canReact && (
              <div className={cn("review-desktop absolute pointer-coarse:static group-hover/comment:static focus-within:static opacity-0 group-hover/comment:opacity-100 focus-within:opacity-100 transition-opacity", touchActions)}>
                <button
                  className="h-[26px] w-7 flex items-center justify-center rounded-full text-text-tertiary hover:text-text-secondary hover:bg-bg-tertiary transition-colors"
                  onClick={() => setShowEmojiPicker((p) => !p)}
                  title="Add reaction"
                >
                  <Smile className="h-4 w-4" />
                </button>
                <Dropdown open={showEmojiPicker} onClose={() => setShowEmojiPicker(false)} align="right" className="flex gap-0.5">
                  {QUICK_EMOJIS.map((e) => (
                    <button
                      key={e}
                      className="h-8 w-8 rounded text-base hover:bg-bg-hover transition-colors"
                      onClick={() => handleQuickEmoji(e)}
                    >
                      {e}
                    </button>
                  ))}
                </Dropdown>
              </div>
            )}

            <div className="opacity-0 group-hover/comment:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100 transition-opacity">
              <CommentMenu
                isOwn={isOwn}
                canEdit={!!currentUserId && comment.author_id === currentUserId}
                commentId={comment.id}
                assetId={comment.asset_id}
                versionId={comment.version_id}
                onEdit={() => { setEditing(true); setEditBody(comment.body); }}
                onDelete={onDelete}
              />
            </div>

            {/* Resolve: a quiet outline check once resolved (click to reopen); on hover while open */}
            {comment.resolved ? (
              <button
                // Resolved is done: a quiet check, so open notes stay the loud ones
                className="h-6 w-6 flex items-center justify-center rounded-full border border-border-strong text-text-tertiary hover:text-text-primary transition-colors disabled:opacity-50"
                onClick={handleResolve}
                disabled={resolving || !onResolve}
                title={onResolve ? "Unresolve" : "Resolved"}
              >
                <Check className="h-3 w-3" strokeWidth={3} />
              </button>
            ) : onResolve ? (
              <button
                className={cn("h-6 w-6 flex items-center justify-center rounded-full text-text-tertiary hover:text-text-primary hover:bg-bg-tertiary transition-colors disabled:opacity-50 opacity-0 group-hover/comment:opacity-100 focus-visible:opacity-100 pointer-coarse:h-8 pointer-coarse:w-8", touchActions)}
                onClick={handleResolve}
                disabled={resolving}
                title="Resolve"
              >
                <CheckCircle2 className="h-4 w-4" />
              </button>
            ) : null}
          </div>
          {comment.timecode_start !== null &&
            comment.timecode_start !== undefined && (
              <div className={cn("ml-auto inline-flex shrink-0 items-center", comment.is_cut && "cut-time")}>
                {onToggleCut && isRange && (
                  <button
                    className={cn(
                      "h-6 w-6 flex items-center justify-center rounded-full disabled:opacity-50 pointer-coarse:h-8 pointer-coarse:w-8",
                      comment.is_cut
                        ? "text-accent hover:bg-bg-tertiary"
                        : cn("text-text-tertiary hover:text-text-primary hover:bg-bg-tertiary opacity-0 group-hover/comment:opacity-100 focus-visible:opacity-100", touchActions),
                    )}
                    onClick={async (e) => {
                      e.stopPropagation();
                      setTogglingCut(true);
                      try {
                        await onToggleCut(comment.id);
                      } finally {
                        setTogglingCut(false);
                      }
                    }}
                    disabled={togglingCut}
                    title={comment.is_cut ? "Not a cut" : "Mark as cut"}
                    aria-label={comment.is_cut ? "Not a cut" : "Mark as cut"}
                  >
                    <Scissors className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  className={cn(
                    "inline-flex shrink-0 items-center gap-1 font-mono text-[12px] tabular-nums transition-colors",
                    "rounded-sm bg-bg-hover px-1.5 py-1 text-text-secondary hover:text-text-primary",
                  )}
                  onClick={(e) => {
                    // The row's own click would seek again
                    e.stopPropagation();
                    seekTo(comment.timecode_start!, true);
                    setFocusedCommentId(comment.id);
                    if (comment.annotation) {
                      setActiveAnnotation(comment.annotation.drawing_data);
                    }
                  }}
                  title="Jump to timecode"
                >
                  {comment.is_cut && !onToggleCut && <Scissors className="h-3 w-3 text-accent" />}
                  <span className={guest ? undefined : "review-phone"}>
                    {formatTime(comment.timecode_start)}{isRange && `–${formatTime(comment.timecode_end!)}`}
                  </span>
                  {!guest && (
                    <span className="review-desktop" title={isRange ? formatSpan(comment.timecode_end! - comment.timecode_start) : undefined}>
                      {isRange
                        ? <TimecodeRange start={formatPosition(comment.timecode_start)} end={formatPosition(comment.timecode_end!)} />
                        : <Timecode value={formatPosition(comment.timecode_start)} />}
                    </span>
                  )}
                </button>
              </div>
            )}
        </div>

        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1">
            {editing ? (
              <div className="mt-1">
                <textarea
                  ref={editRef}
                  value={editBody}
                  onChange={(e) => setEditBody(e.target.value)}
                  autoFocus
                  rows={2}
                  className="block w-full resize-none overflow-y-auto rounded-md border border-border bg-bg-tertiary px-2 py-1.5 text-[16px] leading-normal text-text-primary placeholder:text-text-tertiary outline-none focus:border-border-focus max-h-[35vh] md:max-h-[45vh] md:text-[14px]"
                />
                <div className="flex items-center gap-1.5 mt-1">
                  <button
                    disabled={saving || !editBody.trim()}
                    onClick={async () => {
                      setSaving(true);
                      try {
                        await api.patch(
                          `/comments/${comment.id}${mutationQuery ? `?${mutationQuery}` : ''}`,
                          { body: editBody.trim() },
                        );
                        comment.body = editBody.trim();
                        setEditing(false);
                      } catch { /* silent */ }
                      finally { setSaving(false); }
                    }}
                    className="rounded-md bg-text-primary px-2.5 py-1 text-xs font-medium text-text-inverse hover:opacity-90 disabled:opacity-50 transition-opacity"
                  >
                    {saving ? 'Saving...' : 'Save'}
                  </button>
                  <button
                    onClick={() => { setEditing(false); setEditBody(comment.body); }}
                    className="rounded-md px-2.5 py-1 text-xs text-text-tertiary hover:text-text-primary transition-colors"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <>
                {comment.body && (
                  <p
                    className={cn(
                      "ui-ctc__text",
                      comment.resolved ? "text-text-tertiary" : "text-text-primary",
                    )}
                  >
                    <Linkified text={comment.body} />
                  </p>
                )}
                {embedUrl && <LinkEmbed url={embedUrl} />}
              </>
            )}

            {/* Attachments */}
            {(comment.attachments?.length ?? 0) > 0 && (
              <div
                className="mt-2 space-y-2"
                onClick={(e) => e.stopPropagation()}
              >
                {comment.attachments!.map((a) => (
                  <CommentAttachment key={a.id} attachment={a} />
                ))}
              </div>
            )}

            {/* Reactions row */}
            {reactionGroups.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1">
                {reactionGroups.map((r) => (
                  <button
                    key={r.emoji}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs transition-colors",
                      r.userReacted
                        ? "border-border-strong bg-bg-hover text-text-primary"
                        : "border-border bg-bg-tertiary text-text-secondary hover:border-border-strong",
                    )}
                    onClick={() => handleReactionClick(r.emoji, r.userReacted)}
                    disabled={!canReact}
                  >
                    {r.emoji}
                    <span className="tabular-nums text-[10px] tabular-nums">{r.count}</span>
                  </button>
                ))}
              </div>
            )}

            {!!comment.replies?.length && (
              <button
                className="mt-1 flex min-h-5 items-center gap-1 text-[12px] text-text-tertiary hover:text-text-primary transition-colors"
                aria-label={`${comment.replies.length} ${comment.replies.length === 1 ? "reply" : "replies"}`}
                aria-expanded={showReplies}
                onClick={() => setShowReplies((p) => !p)}
              >
                <MessageCircle className="h-3.5 w-3.5" />
                {comment.replies.length}
                <ChevronRight className="reply-chevron h-3 w-3" />
              </button>
            )}
          </div>
          {depth === 0 && onSubmitReply && !editing && (
            <IconButton
              className="note-reply"
              icon={<Reply />}
              label="Reply"
              aria-expanded={isReplyingHere}
              onClick={() => {
                setShowReplies(true);
                onReply(comment.id);
              }}
            />
          )}
        </div>
      </div>

      {(showReplies || hasNewReply) && comment.replies?.map((reply) => (
        <CommentItem
          key={reply.id}
          comment={reply}
          guest={guest}
          depth={depth + 1}
          currentUserId={currentUserId}
          replyingTo={replyingTo}
          flashCommentId={flashCommentId}
          onResolve={onResolve}
          onDelete={onDelete}
          onAddReaction={onAddReaction}
          onRemoveReaction={onRemoveReaction}
          onReply={onReply}
          onSubmitReply={onSubmitReply}
          mutationQuery={mutationQuery}
          ownGuestCommentIds={ownGuestCommentIds}
        />
      ))}
    </div>
  );
}

// ─── Types ───────────────────────────────────────────────────────────────────

type SortMode = "oldest" | "newest" | "commenter" | "completed";

// ─── Comment panel ────────────────────────────────────────────────────────────

export function CommentPanel({
  guest,
  onCollapse,
  comments,
  isLoading,
  currentUserId,
  onResolve,
  onToggleCut,
  onDelete,
  onAddReaction,
  onRemoveReaction,
  onReply,
  onSubmitReply,
  mutationQuery,
  ownGuestCommentIds,
  className,
  showExport,
}: CommentPanelProps) {
  const setFocusedCommentId = useReviewStore((s) => s.setFocusedCommentId);
  const setActiveAnnotation = useReviewStore((s) => s.setActiveAnnotation);
  const currentAsset = useReviewStore((s) => s.currentAsset);
  const currentVersion = useReviewStore((s) => s.currentVersion);

  // Toolbar state
  const [sortOpen, setSortOpen] = React.useState(false);
  const [searchOpen, setSearchOpen] = React.useState(false);
  const [searchQuery, setSearchQuery] = React.useState("");
  const [sortMode, setSortMode] = React.useState<SortMode>("oldest");
  const [replyingTo, setReplyingTo] = React.useState<string | null>(null);
  const [exportOpen, setExportOpen] = React.useState(false);

  // Jump to a newly-posted own comment once it renders (mobile: it lands
  // below the fold of the scrollable list) and flash-highlight it. First
  // render is baseline — loading a thread must not scroll anywhere.
  const listRef = React.useRef<HTMLDivElement>(null);
  const seenCommentIdsRef = React.useRef<Set<string> | null>(null);
  const [flashCommentId, setFlashCommentId] = React.useState<string | null>(
    null,
  );
  const flashTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  React.useEffect(
    () => () => {
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    },
    [],
  );
  React.useEffect(() => {
    const previous = seenCommentIdsRef.current;
    seenCommentIdsRef.current = new Set(
      comments.flatMap((c) => [c.id, ...c.replies.map((r) => r.id)]),
    );
    if (previous === null) return;
    const target = comments
      .flatMap((c) => [c, ...c.replies])
      .find((c) => !previous.has(c.id) && (
        (!!currentUserId && c.author_id === currentUserId) ||
        (!!c.guest_author_id && !!ownGuestCommentIds?.includes(c.id))
      ));
    if (!target) return;
    requestAnimationFrame(() => {
      listRef.current
        ?.querySelector(`[data-comment-id="${target.id}"]`)
        ?.scrollIntoView({ block: "nearest" });
    });
    setFlashCommentId(target.id);
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    flashTimerRef.current = setTimeout(() => setFlashCommentId(null), 1700);
  }, [comments, currentUserId, ownGuestCommentIds]);
  const [fpsPromptFormat, setFpsPromptFormat] =
    React.useState<ExportFormat | null>(null);
  const toast = useToast();

  const searchRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (searchOpen) searchRef.current?.focus();
  }, [searchOpen]);

  // ─── Computed list ──────────────────────────────────────────────────

  const topLevel = React.useMemo(
    () => comments.filter((c) => c.parent_id === null),
    [comments],
  );

  const filtered = React.useMemo(() => {
    if (!searchQuery.trim()) return topLevel;
    const q = searchQuery.trim().toLowerCase();
    return topLevel.filter(
      (c) =>
        c.body.toLowerCase().includes(q) ||
        (c.author?.name ?? c.guest_author?.name ?? "").toLowerCase().includes(q),
    );
  }, [topLevel, searchQuery]);

  const sorted = React.useMemo(() => {
    return [...filtered].sort((a, b) => {
      if (sortMode === "newest")
        return (
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
        );
      if (sortMode === "commenter")
        return (a.author?.name ?? "").localeCompare(b.author?.name ?? "");
      if (sortMode === "completed") {
        if (a.resolved && !b.resolved) return -1;
        if (!a.resolved && b.resolved) return 1;
      }
      // Default: oldest / timecoded first
      const aHasTime =
        a.timecode_start !== null && a.timecode_start !== undefined;
      const bHasTime =
        b.timecode_start !== null && b.timecode_start !== undefined;
      if (aHasTime && bHasTime)
        return (a.timecode_start as number) - (b.timecode_start as number);
      if (aHasTime && !bHasTime) return -1;
      if (!aHasTime && bHasTime) return 1;
      return (
        new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
      );
    });
  }, [filtered, sortMode]);

  const parent = replyingTo && topLevel.find(c => c.id === replyingTo);

  function handleReply(parentId: string) {
    setReplyingTo(parentId);
    onReply(parentId);
  }

  async function handleExport(format: ExportFormat, fps?: number) {
    setExportOpen(false);
    if (!currentAsset || !currentVersion) return;
    try {
      await exportComments({
        assetId: currentAsset.id,
        versionId: currentVersion.id,
        format,
        fps,
      });
    } catch (err) {
      if (err instanceof FpsRequiredError) {
        setFpsPromptFormat(format);
      } else {
        toast.error(err instanceof Error ? err.message : "Export failed");
      }
    }
  }

  return (
    <>
    <div className={cn("flex flex-col flex-1 min-h-0", className)}>
      <div className="discussion-heading flex shrink-0 items-center justify-between gap-1 border-b border-border-secondary px-3">
        <h2 className="pl-1 text-[15px] font-semibold tracking-tight">
          Comments <span className="ml-1 text-[13px] font-normal text-text-tertiary">{topLevel.length}</span>
        </h2>
        <div className="flex items-center gap-0.5">
          <div className="review-desktop flex items-center gap-0.5">
            <div className="relative">
              <button
                className={cn(
                  "h-[26px] w-[26px] flex items-center justify-center rounded-none transition-colors",
                  sortOpen
                    ? "text-text-primary"
                    : "text-text-tertiary hover:text-text-primary",
                )}
                title="Sort"
                onClick={() => {
                  setSortOpen((p) => !p);
                }}
              >
                <ArrowUpDown className="h-4 w-4" />
              </button>
              <Dropdown
                open={sortOpen}
                onClose={() => setSortOpen(false)}
                align="right"
                className="w-52"
              >
                <div className="px-2 py-1.5 text-[12px] text-text-tertiary">
                  Sort by
                </div>
                {[
                  { id: "oldest" as const, label: "Timeline order" },
                  { id: "newest" as const, label: "Newest" },
                  { id: "commenter" as const, label: "Commenter" },
                  { id: "completed" as const, label: "Completed" },
                ].map((item) => (
                  <button
                    key={item.id}
                    className={cn(
                      "flex w-full items-center justify-between rounded px-2 py-1.5 text-[13px] transition-colors",
                      sortMode === item.id
                        ? "text-text-primary"
                        : "text-text-secondary hover:bg-bg-tertiary",
                    )}
                    onClick={() => {
                      setSortMode(item.id);
                      setSortOpen(false);
                    }}
                  >
                    {item.label}
                    {sortMode === item.id && (
                      <Check className="h-4 w-4" />
                    )}
                  </button>
                ))}
              </Dropdown>
            </div>

            {showExport && (
              <div className="relative">
                <button
                  className={cn(
                    "h-[26px] w-[26px] flex items-center justify-center rounded-none transition-colors",
                    exportOpen
                      ? "text-text-primary"
                      : "text-text-tertiary hover:text-text-primary",
                  )}
                  title="Export comments"
                  onClick={() => {
                    setExportOpen((p) => !p);
                    setSortOpen(false);
                  }}
                >
                  <Download className="h-4 w-4" />
                </button>
                <Dropdown
                  open={exportOpen}
                  onClose={() => setExportOpen(false)}
                  align="right"
                  className="w-56"
                >
                  <div className="px-2 py-1.5 text-[12px] text-text-tertiary">
                    Export comments
                  </div>
                  {currentAsset?.asset_type === "video" && (
                    <>
                      <button
                        className="flex w-full items-center gap-2.5 rounded px-2 py-1.5 text-[13px] text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors"
                        onClick={() => handleExport("edl")}
                      >
                        DaVinci Resolve (EDL)
                      </button>
                      <button
                        className="flex w-full items-center gap-2.5 rounded px-2 py-1.5 text-[13px] text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors"
                        onClick={() => handleExport("fcpxml")}
                      >
                        Final Cut Pro (FCPXML)
                      </button>
                      <button
                        className="flex w-full items-center gap-2.5 rounded px-2 py-1.5 text-[13px] text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors"
                        onClick={() => handleExport("premiere_xml")}
                      >
                        Premiere Pro (XML)
                      </button>
                    </>
                  )}
                  <button
                    className="flex w-full items-center gap-2.5 rounded px-2 py-1.5 text-[13px] text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors"
                    onClick={() => handleExport("csv")}
                  >
                    CSV
                  </button>
                </Dropdown>
              </div>
            )}

            {/* Search */}
            <button
              className={cn(
                "h-[26px] w-[26px] flex items-center justify-center rounded-none transition-colors",
                searchOpen
                  ? "text-text-primary"
                  : "text-text-tertiary hover:text-text-primary",
              )}
              title="Search"
              onClick={() => {
                setSearchOpen((p) => !p);
                if (searchOpen) setSearchQuery("");
              }}
            >
              <Search className="h-4 w-4" />
            </button>
          </div>
          {onCollapse && <IconButton className="collapse-comments" icon={<ChevronDown />} label="Hide comments" onClick={onCollapse} />}
        </div>
      </div>

      {/* ─── Search bar ───────────────────────────────────────────── */}
      {searchOpen && (
        <div className="animate-ff-row-in px-4 pb-2 shrink-0">
          <div className="flex items-center gap-2 rounded-lg border border-border bg-bg-tertiary px-3 py-1.5">
            <Search className="h-3.5 w-3.5 text-text-tertiary shrink-0" />
            <input
              ref={searchRef}
              type="text"
              className="flex-1 bg-transparent text-[13px] text-text-primary placeholder:text-text-tertiary focus:outline-none"
              placeholder="Search..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery("")}
                className="text-text-tertiary hover:text-text-secondary"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              onClick={() => {
                setSearchOpen(false);
                setSearchQuery("");
              }}
              className="text-[12px] text-text-tertiary hover:text-text-secondary font-medium"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* ─── Comment list ─────────────────────────────────────────── */}
      <div ref={listRef} className="discussion-list flex-1 overflow-y-auto">
        {isLoading && (
          <p className="px-4 py-6 text-[12.5px] text-text-tertiary">Loading comments…</p>
        )}

        {!isLoading && sorted.length === 0 && (
          <p className="px-4 py-6 text-[12.5px] text-text-tertiary">
            {searchQuery ? "No comments match your search." : "No comments yet."}
          </p>
        )}

        {!isLoading &&
          sorted.map((comment) => (
            <CommentItem
              key={comment.id}
              comment={comment}
              guest={guest}
              currentUserId={currentUserId}
              replyingTo={replyingTo}
              flashCommentId={flashCommentId}
              onResolve={onResolve}
              onToggleCut={onToggleCut}
              onDelete={onDelete}
              onAddReaction={onAddReaction}
              onRemoveReaction={onRemoveReaction}
              onReply={handleReply}
              onSubmitReply={onSubmitReply}
              mutationQuery={mutationQuery}
              ownGuestCommentIds={ownGuestCommentIds}
            />
          ))}
      </div>
      {parent && onSubmitReply && (
        <ReplyInput
          key={parent.id}
          parentId={parent.id}
          author={parent.author?.name ?? parent.guest_author?.name ?? "Guest"}
          onSubmit={onSubmitReply}
          onCancel={() => setReplyingTo(null)}
        />
      )}
    </div>
    <FpsPromptDialog
      open={fpsPromptFormat !== null}
      onOpenChange={(open) => !open && setFpsPromptFormat(null)}
      onConfirm={(fps) =>
        fpsPromptFormat && handleExport(fpsPromptFormat, fps)
      }
    />
    </>
  );
}
