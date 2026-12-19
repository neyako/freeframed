'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { FolderOpen, Clapperboard, Search, Upload } from 'lucide-react'
import { useUploadStore } from '@/stores/upload-store'
import { useHomeModeStore } from '@/stores/home-mode-store'
import { cn } from '@/lib/utils'

interface MobileNavProps {
  onSearchOpen: () => void
}

export function MobileNav({ onSearchOpen }: MobileNavProps) {
  const pathname = usePathname()
  const router = useRouter()
  const togglePanel = useUploadStore((s) => s.togglePanel)
  const setHomeMode = useHomeModeStore((s) => s.setMode)

  const tab = 'flex flex-col items-center gap-1 py-1 text-[11px] transition-colors'
  const active = 'text-text-primary'
  const inactive = 'text-text-tertiary hover:text-text-secondary'

  const reviewActive = pathname === '/'
  const projectsActive = pathname.startsWith('/projects')

  return (
    <nav className="mobile-nav relative grid grid-cols-4 shrink-0 items-center border-t border-border bg-bg-primary pb-[max(10px,env(safe-area-inset-bottom))] pt-2 lg:hidden">
      <button
        type="button"
        onClick={() => {
          setHomeMode('review')
          router.push('/')
        }}
        aria-current={reviewActive ? 'page' : undefined}
        className={cn(tab, reviewActive ? active : inactive)}
      >
        <Clapperboard className="h-5 w-5" strokeWidth={1.75} />
        Review
      </button>
      <Link href="/projects" aria-current={projectsActive ? 'page' : undefined} className={cn(tab, projectsActive ? active : inactive)}>
        <FolderOpen className="h-5 w-5" strokeWidth={1.75} />
        Projects
      </Link>
      <button type="button" onClick={onSearchOpen} className={cn(tab, inactive)}>
        <Search className="h-5 w-5" strokeWidth={1.75} />
        Search
      </button>
      <button type="button" onClick={togglePanel} className={cn(tab, inactive)}>
        <Upload className="h-5 w-5" strokeWidth={1.75} />
        Uploads
      </button>
    </nav>
  )
}
