'use client'

import { flushSync } from 'react-dom'
import { LayoutGrid, List } from 'lucide-react'
import { SegmentedControl } from './segmented-control'

const views = [
  { value: 'grid', ariaLabel: 'Grid view', icon: <LayoutGrid size={15} /> },
  { value: 'list', ariaLabel: 'List view', icon: <List size={16} /> },
] as const

type View = typeof views[number]['value']

export function ViewSwitcher({ value, onChange }: { value: View; onChange: (value: View) => void }) {
  function switchView(next: View) {
    if (next === value) return
    if (!document.startViewTransition || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      onChange(next)
      return
    }

    document.startViewTransition(() => flushSync(() => onChange(next)))
  }

  return <SegmentedControl aria-label="View" options={views} value={value} onChange={switchView} variant="tray" />
}
