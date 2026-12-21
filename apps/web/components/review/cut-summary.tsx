'use client'

import * as React from 'react'
import { formatTime } from '@/lib/utils'
import { afterCutSeconds, type CutRange } from '@/lib/cuts'
import { TargetStatus } from './target-menu'

interface TimelineChoiceProps {
  after: number
  duration: number
  edited: boolean
  onChange: (edited: boolean) => void
}

interface CutSummaryProps {
  cuts: CutRange[]
  duration: number
  target: number | null
}

/** Counts toward a changed value over 160ms (one-shot; instant on first render
 * and when the user prefers reduced motion). */
function useTweened(value: number): number {
  const [shown, setShown] = React.useState(value)
  const shownRef = React.useRef(value)
  React.useEffect(() => {
    const from = shownRef.current
    if (from === value || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      shownRef.current = value
      setShown(value)
      return
    }
    const start = performance.now()
    let frame = 0
    const step = (now: number) => {
      const p = Math.min(1, (now - start) / 160)
      const eased = 1 - (1 - p) ** 3
      shownRef.current = from + (value - from) * eased
      setShown(shownRef.current)
      if (p < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [value])
  return shown
}

export function TimelineChoice({ after, duration, edited, onChange }: TimelineChoiceProps) {
  const shownAfter = useTweened(after)

  return (
    <div className="timeline-row flex items-center">
      <div className="timeline-choice flex overflow-hidden rounded-md border border-border text-xs" role="group" aria-label="Timeline">
        {([false, true] as const).map(edit => (
          <button
            key={String(edit)}
            onClick={() => onChange(edit)}
            aria-pressed={edited === edit}
            title={edit ? 'Play it as cut' : 'Original timeline'}
            className="flex items-center justify-center gap-1.5 whitespace-nowrap px-2.5 text-text-secondary transition-colors hover:text-text-primary aria-pressed:bg-bg-elevated aria-pressed:text-text-primary"
          >
            {edit ? 'Cut' : 'Original'}
            <span className="tabular-nums">{formatTime(edit ? shownAfter : duration)}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

export function CutSummary({ cuts, duration, target }: CutSummaryProps) {
  const after = afterCutSeconds(duration, cuts)
  const shownAfter = useTweened(after)

  return (
    <div className="cut-summary flex shrink-0 items-center gap-2 text-[13px] tabular-nums text-text-secondary">
      <span className="min-w-0 truncate">
        {formatTime(shownAfter)} {cuts.length ? `after cuts · ${formatTime(duration)} original` : 'runtime'}
      </span>
      {target !== null && <TargetStatus after={after} target={target} />}
    </div>
  )
}
