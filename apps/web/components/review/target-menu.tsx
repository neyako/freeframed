'use client'

import * as React from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { Check, Flag } from 'lucide-react'
import { menuItemClass } from '@/components/ui/surface'
import { cn, formatTime } from '@/lib/utils'
import { TARGET_PRESETS } from '@/lib/cuts'

interface TargetMenuProps {
  after: number
  target: number | null
  onChange: (seconds: number | null) => void
}

function parseDuration(text: string): number | null {
  const parts = text.trim().split(':').map(Number)
  if (parts.some((n) => !Number.isFinite(n) || n < 0) || parts.length > 3) return null
  const seconds = parts.reduce((total, n) => total * 60 + n, 0)
  return seconds >= 1 && seconds <= 86400 ? Math.round(seconds) : null
}

export function TargetStatus({ after, target }: { after: number; target: number }) {
  const left = target - Math.floor(after)
  const over = after > target

  return (
    <span className={cn('tabular-nums', over ? 'text-accent' : 'text-text-tertiary')}>
      {over ? `${formatTime(Math.max(1, -left))} over` : `${formatTime(left)} left`}
    </span>
  )
}

export function TargetMenu({ after, target, onChange }: TargetMenuProps) {
  const inputRef = React.useRef<HTMLInputElement>(null)
  const custom = target !== null && !TARGET_PRESETS.some((p) => p.seconds === target)
  const saved = custom ? formatTime(target) : ''
  const [text, setText] = React.useState(saved)
  const seconds = parseDuration(text)
  const itemClass = cn(menuItemClass, 'target-option')

  function saveCustom() {
    if (seconds === null) return
    onChange(seconds)
    setText(formatTime(seconds))
    inputRef.current?.closest<HTMLElement>('[role=menuitem]')?.focus()
  }

  function keepTyping(e: React.PointerEvent) {
    if (document.activeElement === inputRef.current) e.preventDefault()
  }

  return (
    <DropdownMenu.Group>
      <DropdownMenu.Label className="flex h-9 items-center gap-2.5 px-2.5 text-[13px] text-text-secondary">
        <Flag className="h-[15px] w-[15px]" />
        Target length
        {target !== null && (
          <span className="ml-auto">
            <TargetStatus after={after} target={target} />
          </span>
        )}
      </DropdownMenu.Label>
      <div className="target-options">
        {[{ label: 'None', seconds: null }, ...TARGET_PRESETS].map((p) => (
          <DropdownMenu.Item
            key={p.label}
            className={itemClass}
            data-current={p.seconds === target || undefined}
            onSelect={() => onChange(p.seconds)}
          >
            {p.label}
            <span className="ml-auto flex items-center gap-2 tabular-nums">
              {p.seconds !== null && formatTime(p.seconds)}
              {p.seconds === target && <Check aria-label="Current" />}
            </span>
          </DropdownMenu.Item>
        ))}
        <DropdownMenu.Item
          className={itemClass}
          data-current={custom || undefined}
          onPointerMove={keepTyping}
          onPointerLeave={keepTyping}
          onSelect={(e) => {
            e.preventDefault()
            inputRef.current?.focus()
          }}
        >
          Custom
          <span className="ml-auto flex items-center gap-2">
            <input
              ref={inputRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onFocus={(e) => e.target.select()}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                e.stopPropagation()
                if (e.key === 'Enter') saveCustom()
              }}
              placeholder="m:ss"
              aria-label="Custom target length"
              enterKeyHint="done"
              autoComplete="off"
            />
            {custom && text === saved && <Check aria-label="Current" />}
            {text !== saved && seconds !== null && (
              <button
                type="button"
                className="font-medium text-text-primary"
                onClick={(e) => {
                  e.stopPropagation()
                  saveCustom()
                }}
              >
                Set
              </button>
            )}
          </span>
        </DropdownMenu.Item>
      </div>
    </DropdownMenu.Group>
  )
}
