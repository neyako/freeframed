'use client'

import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { MessageCircle } from 'lucide-react'
import { useReviewStore } from '@/stores/review-store'
import styles from './review-workspace.module.css'

interface WorkspaceProps {
  children: ReactNode
  summary?: ReactNode
  discussion?: (close?: () => void) => ReactNode
  composer?: ReactNode
  count: number
}

const resize = { id: 'resize-preview', duration: 280, easing: 'cubic-bezier(.22, 1, .36, 1)' }

function resizePreview(preview: HTMLElement, update: () => void) {
  const stage = preview.querySelector<HTMLElement>('.video-stage')
  const frame = stage?.querySelector('.video-frame')
  const controls = preview.querySelector('.review-transport')
  if (!stage || !frame || !controls || !stage.animate) return update()

  const before = frame.getBoundingClientRect()
  const rows = Array.from(preview.querySelectorAll('.review-transport, .cut-summary'))
  const bounds = rows.map(row => ({ row, bar: row.getBoundingClientRect() }))
  for (const el of [stage, ...rows]) {
    el.getAnimations().filter(a => a.id === resize.id).forEach(a => a.cancel())
  }

  flushSync(update)

  const after = frame.getBoundingClientRect()
  if (!before.width || !after.width) return
  const x = before.left - after.left + (before.width - after.width) / 2
  const y = before.top - after.top + (before.height - after.height) / 2

  stage.animate([
    { transform: `translate(${x}px, ${y}px) scale(${before.width / after.width})` },
    { transform: 'none' },
  ], resize)
  for (const { row, bar } of bounds) {
    const target = row.getBoundingClientRect()
    if (!bar.width || !target.width) continue
    const dx = row === controls ? x : bar.left - target.left
    row.animate([
      { translate: `${dx}px ${bar.top - target.top}px`, width: `${bar.width}px` },
      { translate: 'none', width: `${target.width}px` },
    ], resize)
  }
}

export function ReviewWorkspace({ children, summary, discussion, composer, count }: WorkspaceProps) {
  const drawing = useReviewStore(s => s.isDrawingMode)
  const [open, setOpen] = useState(true)
  const visible = !!discussion && open
  const label = count ? 'Comments' : 'Add a comment'
  const preview = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLElement>(null)
  const focusedAtClose = useRef<Element | null>(null)
  const drag = useRef<{ id: number; axis: 'clientX' | 'clientY'; start: number } | null>(null)

  useEffect(() => {
    const focused = panel.current?.querySelector('[data-comment-id][data-focused]') ?? null
    if (!visible) {
      focusedAtClose.current = focused
    } else if (focused && focused !== focusedAtClose.current) {
      focused.scrollIntoView({ block: 'center' })
    }
  }, [visible])

  function showComments(next: boolean) {
    const el = panel.current
    if (!el || !preview.current || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setOpen(next)
      return
    }

    if (!next) {
      el.style.setProperty('--panel-top', `${el.offsetTop}px`)
      el.style.setProperty('--panel-left', `${el.offsetLeft}px`)
      el.style.setProperty('--panel-width', `${el.offsetWidth}px`)
      el.style.setProperty('--panel-height', `${el.offsetHeight}px`)
    }
    resizePreview(preview.current, () => setOpen(next))
  }

  function startDrag(e: PointerEvent<HTMLElement>) {
    if (!e.isPrimary || e.pointerType !== 'touch' || drawing) return
    const target = e.target as Element
    if (open && (!target.closest('.discussion-heading') || target.closest('button'))) return

    const axis = getComputedStyle(e.currentTarget).getPropertyValue('--side').trim() === '1' ? 'clientX' : 'clientY'
    drag.current = { id: e.pointerId, axis, start: e[axis] }
  }

  function moveDrag(e: PointerEvent<HTMLElement>) {
    if (drag.current?.id !== e.pointerId) return
    const { axis, start } = drag.current
    const distance = e[axis] - start
    const offset = .75 * (open ? Math.min(90, Math.max(0, distance)) : Math.max(-40, Math.min(0, distance)))
    e.currentTarget.dataset.pulling = ''
    e.currentTarget.style.setProperty('--pull', axis === 'clientX' ? `${offset}px 0` : `0 ${offset}px`)
  }

  function endDrag(e: PointerEvent<HTMLElement>) {
    if (drag.current?.id !== e.pointerId) return
    const { axis, start } = drag.current
    const distance = (e[axis] - start) * (open ? 1 : -1)
    drag.current = null
    delete e.currentTarget.dataset.pulling
    e.currentTarget.style.removeProperty('--pull')
    if (e.type === 'pointerup' && distance >= 44) showComments(!open)
  }

  const swipe = {
    onPointerDown: startDrag,
    onPointerMove: moveDrag,
    onPointerUp: endDrag,
    onPointerCancel: endDrag,
    onLostPointerCapture: endDrag,
  }

  return (
    <div className={styles.workspace} data-open={visible} data-drawing={drawing}>
      <div ref={preview} className={styles.preview}>
        {children}
        {summary}
      </div>
      {discussion && (
        <aside ref={panel} aria-label="Discussion" hidden={!visible} className={styles.discussion} {...swipe}>
          <div className={styles.threads}>{discussion(drawing ? undefined : () => showComments(false))}</div>
          {composer}
        </aside>
      )}
      {discussion && !open && (
        <button
          className={styles.reopen}
          type="button"
          title={label}
          aria-label={count ? `Comments (${count})` : label}
          onClick={() => showComments(true)}
          {...swipe}
        >
          <MessageCircle size={16} />
          <span className={styles.reopenLabel}>{label}</span>
          {count > 0 && <span>{count}</span>}
        </button>
      )}
    </div>
  )
}
