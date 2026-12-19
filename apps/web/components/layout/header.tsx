'use client'

import * as React from 'react'
import { usePathname } from 'next/navigation'
import Link from 'next/link'
import { Wordmark } from '@/components/shared/wordmark'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { Search, Upload, Settings, LogOut, Moon, Sun, Folder, Clapperboard } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useBreadcrumbStore } from '@/stores/breadcrumb-store'
import { useAuthStore } from '@/stores/auth-store'
import { useUploadStore } from '@/stores/upload-store'
import { useThemeStore } from '@/stores/theme-store'
import { Avatar } from '@/components/shared/avatar'
import { IconButton } from '@/components/affect/icon-button'
import { Kbd } from '@/components/affect/kbd'
import { useHomeModeStore } from '@/stores/home-mode-store'
import { StorageMeter } from '@/components/dashboard/storage-meter'
import { menuContentClass, menuItemClass, menuItemDangerClass, menuSeparatorClass } from '@/components/ui/surface'

interface HeaderProps {
  onSearchOpen: () => void
}

const LABEL_MAP: Record<string, string> = {
  projects: 'Projects',
  settings: 'Settings',
  new: 'New',
  upload: 'Upload',
}

/** Looks like a UUID (8-4-4-4-12 hex) */
function isUuid(s: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)
}

/**
 * Route path segments that are structural only and should not appear in the breadcrumb.
 * e.g. /projects/{id}/assets/{assetId} — "assets" is just a route prefix, not a meaningful label.
 */
const SKIP_SEGMENTS = new Set(['assets'])

function buildBreadcrumbs(pathname: string, dynamicLabels: Record<string, string>): { label: string; href: string }[] {
  const segments = pathname.split('/').filter(Boolean)
  const crumbs: { label: string; href: string }[] = []

  let path = ''
  for (const segment of segments) {
    path += `/${segment}`
    // Skip structural route segments
    if (SKIP_SEGMENTS.has(segment)) continue
    // Skip UUID segments that don't have a label registered
    if (isUuid(segment) && !dynamicLabels[segment]) continue
    const label =
      dynamicLabels[segment] ??
      LABEL_MAP[segment] ??
      segment.charAt(0).toUpperCase() + segment.slice(1).replace(/-/g, ' ')
    crumbs.push({ label, href: path })
  }

  return crumbs
}

export function Header({ onSearchOpen }: HeaderProps) {
  const pathname = usePathname()
  // Library page renders its own contextual app bar on mobile (spec 1b)
  const isProjectLibrary = /^\/projects\/[^/]+$/.test(pathname ?? '')
  const labels = useBreadcrumbStore((s) => s.labels)
  const extraCrumbs = useBreadcrumbStore((s) => s.extraCrumbs)
  const user = useAuthStore((s) => s.user)
  const logout = useAuthStore((s) => s.logout)
  const uploadFiles = useUploadStore((s) => s.files)
  const togglePanel = useUploadStore((s) => s.togglePanel)
  const panelOpen = useUploadStore((s) => s.panelOpen)
  const setPanelOpen = useUploadStore((s) => s.setPanelOpen)
  const theme = useThemeStore((s) => s.theme)
  const setTheme = useThemeStore((s) => s.setTheme)
  // Controlled so the account menu can drive the shared scrim below; Radix
  // still owns open/close, we only mirror its state.
  const [accountOpen, setAccountOpen] = React.useState(false)
  // One shared scrim for every header popover, so switching between them keeps
  // the dim steady instead of per-panel scrims cross-fading (which flickered
  // the background).
  const anyPopupOpen = panelOpen || accountOpen
  const [resolvedTheme, setResolvedTheme] = React.useState<'dark' | 'light'>(
    theme === 'light' ? 'light' : 'dark',
  )

  React.useEffect(() => {
    if (theme !== 'system') {
      setResolvedTheme(theme)
      return
    }

    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const syncTheme = () => setResolvedTheme(media.matches ? 'dark' : 'light')
    syncTheme()
    media.addEventListener('change', syncTheme)
    return () => media.removeEventListener('change', syncTheme)
  }, [theme])

  const isLight = resolvedTheme === 'light'

  const activeUploads = uploadFiles.filter(
    (f) => f.status === 'uploading' || f.status === 'pending' || f.status === 'processing',
  ).length

  const urlCrumbs = buildBreadcrumbs(pathname, labels)
  const breadcrumbs = [...urlCrumbs, ...extraCrumbs.map((c) => ({ label: c.label, href: c.href ?? '' }))]

  const setHome = useHomeModeStore(s => s.setMode)

  return (
    <>
      <header className={cn(
        'sticky top-0 z-20 h-14 shrink-0 items-center justify-between gap-4 bg-bg-primary px-4 lg:h-16 lg:px-7',
        isProjectLibrary ? 'hidden lg:flex' : 'flex',
      )}>
        {/* Left: logo + breadcrumbs */}
        <div className="flex min-w-0 items-center gap-2 text-[13px]">
          <Link href="/" className="flex shrink-0 items-center">
            <Wordmark className="gap-2 text-[17px] tracking-[-0.04em]" />
          </Link>

          <nav aria-label="Workspace" className="ml-6 hidden items-center gap-1 lg:flex">
            <Link href="/" onClick={() => setHome('review')} aria-current={pathname === '/' ? 'page' : undefined} className="workspace-link">
              <Clapperboard size={16} /> Review
            </Link>
            <Link href="/projects" aria-current={pathname.startsWith('/projects') ? 'page' : undefined} className="workspace-link">
              <Folder size={16} /> Projects
            </Link>
          </nav>
          {isProjectLibrary && <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2">
            {breadcrumbs.slice(1).map((crumb, index) => {
              const isLast = index === breadcrumbs.length - 2
              return (
                <React.Fragment key={`${crumb.href}-${index}`}>
                  <span className="text-text-tertiary">/</span>
                  {isLast ? (
                    <span className="max-w-[200px] truncate text-text-primary">{crumb.label}</span>
                  ) : crumb.href ? (
                    <Link
                      href={crumb.href}
                      className="max-w-[200px] truncate text-text-secondary transition-colors duration-100 hover:text-text-primary"
                    >
                      {crumb.label}
                    </Link>
                  ) : (
                    <span className="max-w-[200px] truncate text-text-secondary">{crumb.label}</span>
                  )}
                </React.Fragment>
              )
            })}
          </nav>}
        </div>

        <div className="flex shrink-0 items-center gap-3">
          <button
            onClick={onSearchOpen}
            className="hidden h-8 items-center gap-2 rounded-md px-2 text-[13px] text-text-tertiary hover:bg-bg-tertiary hover:text-text-primary lg:flex"
          >
            <Search size={16} />
            Search
            <Kbd keys={['mod', 'K']} />
          </button>
          <div className="relative hidden lg:flex">
            <IconButton
              data-popup-trigger
              label={activeUploads ? `Uploads, ${activeUploads} active` : 'Uploads'}
              icon={<Upload />}
              pressed={panelOpen}
              onClick={() => { setAccountOpen(false); togglePanel() }}
            />
            {activeUploads > 0 && <span className="pointer-events-none absolute right-0 top-0 h-2 w-2 rounded-full bg-accent" />}
          </div>

          {/* User dropdown */}
          <DropdownMenu.Root
            open={accountOpen}
            // Non-modal: a modal menu puts `pointer-events: none` on the body,
            // so clicking uploads while this was open got swallowed as a
            // dismiss and needed a second click.
            modal={false}
            onOpenChange={(open) => {
              // Both header popups share one corner and one scrim, so they
              // must be mutually exclusive or they stack on top of each other.
              if (open) setPanelOpen(false)
              setAccountOpen(open)
            }}
          >
            <DropdownMenu.Trigger asChild>
              <button
                className="ml-1 flex h-7 w-7 items-center justify-center rounded-full"
                title={user?.name ?? 'Account'}
                aria-label="Account"
              >
                <Avatar src={user?.avatar_url} name={user?.name} size="sm" />
              </button>
            </DropdownMenu.Trigger>

            <DropdownMenu.Portal>
              <DropdownMenu.Content
                side="bottom"
                align="end"
                onInteractOutside={(e) => {
                  // Radix dismisses on `pointerdown`, but the uploads button
                  // only swaps popups on `click`. Let the trigger's own click
                  // handler close this menu so both state updates land in one
                  // render and the shared scrim never dips.
                  const target = (e.detail as { originalEvent?: Event } | undefined)
                    ?.originalEvent?.target
                  if (target instanceof Element && target.closest('[data-popup-trigger]')) {
                    e.preventDefault()
                  }
                }}
                sideOffset={12}
                className={menuContentClass}
              >
                <DropdownMenu.Label className="p-2">
                  <StorageMeter className="w-48" />
                </DropdownMenu.Label>
                <DropdownMenu.Separator className={menuSeparatorClass} />
                <DropdownMenu.Item onSelect={() => setTheme(isLight ? 'dark' : 'light')} className={menuItemClass}>
                  {isLight ? <Moon /> : <Sun />} {isLight ? 'Dark mode' : 'Light mode'}
                </DropdownMenu.Item>
                <DropdownMenu.Item asChild className={menuItemClass}>
                  <Link href="/settings">
                    <Settings />
                    Settings
                  </Link>
                </DropdownMenu.Item>
                <DropdownMenu.Separator className={menuSeparatorClass} />
                <DropdownMenu.Item onSelect={logout} className={menuItemDangerClass}>
                  <LogOut />
                  Log out
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
      </header>

      {/* Always mounted; only its opacity changes, so it cannot flash however
          fast the popups are opened, closed, or swapped. */}
      <div
        aria-hidden
        onClick={() => { setPanelOpen(false); setAccountOpen(false) }}
        className={cn(
          'fixed inset-x-0 bottom-0 top-14 lg:top-16 z-40 bg-black/40 transition-opacity duration-150',
          anyPopupOpen ? 'opacity-100' : 'pointer-events-none opacity-0',
        )}
      />
    </>
  )
}
