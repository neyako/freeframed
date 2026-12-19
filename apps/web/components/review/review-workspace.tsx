'use client'

import { useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { MessageCircle } from 'lucide-react'
import { useReviewStore } from '@/stores/review-store'
import styles from './review-workspace.module.css'

interface WorkspaceProps {
  children: ReactNode
  summary?: ReactNode
  discussion?: (close: () => void) => ReactNode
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
  const top = controls.getBoundingClientRect().top
  for (const el of [stage, controls]) {
    el.getAnimations().filter(a => a.id === resize.id).forEach(a => a.cancel())
  }

  flushSync(update)

  const after = frame.getBoundingClientRect()
  if (!before.width || !after.width) return
  const x = before.left - after.left + (before.width - after.width) / 2
  const y = before.top - after.top + (before.height - after.height) / 2
  const dy = top - controls.getBoundingClientRect().top

  stage.animate([
    { transform: `translate(${x}px, ${y}px) scale(${before.width / after.width})` },
    { transform: 'none' },
  ], resize)
  controls.animate([{ translate: `0 ${dy}px` }, { translate: 'none' }], resize)
}

export function ReviewWorkspace({ children, summary, discussion, composer, count }: WorkspaceProps) {
  const drawing = useReviewStore(s => s.isDrawingMode)
  const [open, setOpen] = useState(true)
  const visible = !!discussion && open
  const preview = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLElement>(null)
  const drag = useRef<{ id: number; y: number } | null>(null)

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

    drag.current = { id: e.pointerId, y: e.clientY }
  }

  function moveDrag(e: PointerEvent<HTMLElement>) {
    if (drag.current?.id !== e.pointerId) return
    const dy = e.clientY - drag.current.y
    const offset = open ? Math.min(90, Math.max(0, dy)) : Math.max(-40, Math.min(0, dy))
    e.currentTarget.dataset.pulling = ''
    e.currentTarget.style.setProperty('--pull', `${offset * .75}px`)
  }

  function endDrag(e: PointerEvent<HTMLElement>) {
    if (drag.current?.id !== e.pointerId) return
    const distance = (e.clientY - drag.current.y) * (open ? 1 : -1)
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
          <div className={styles.threads}>{discussion(() => showComments(false))}</div>
          {composer}
        </aside>
      )}
      {discussion && !open && (
        <button className={styles.reopen} type="button" onClick={() => showComments(true)} {...swipe}>
          <MessageCircle size={16} /> {count ? `Comments (${count})` : 'Add a comment'}
        </button>
      )}
    </div>
  )
}
