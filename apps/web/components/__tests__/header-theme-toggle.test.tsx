import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { Header } from '../layout/header'

const mocks = vi.hoisted(() => ({
  logout: vi.fn(),
  setTheme: vi.fn(),
  togglePanel: vi.fn(),
}))

vi.mock('@/components/dashboard/storage-meter', () => ({ StorageMeter: () => null }))

vi.mock('next/navigation', () => ({
  usePathname: () => '/projects',
}))

vi.mock('@/stores/breadcrumb-store', () => ({
  useBreadcrumbStore: (selector?: (s: { labels: Record<string, string>; extraCrumbs: unknown[] }) => unknown) => {
    const s = { labels: {}, extraCrumbs: [] }
    return selector ? selector(s) : s
  },
}))

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (selector?: (s: { user: { name: string; avatar_url: null }; logout: typeof mocks.logout }) => unknown) => {
    const s = {
      user: { name: 'Neya Ko', avatar_url: null },
      logout: mocks.logout,
    }
    return selector ? selector(s) : s
  },
}))

vi.mock('@/stores/upload-store', () => ({
  useUploadStore: (selector?: (s: { files: unknown[]; panelOpen: boolean; togglePanel: typeof mocks.togglePanel; setPanelOpen: ReturnType<typeof vi.fn> }) => unknown) => {
    const s = {
      files: [],
      panelOpen: false,
      togglePanel: mocks.togglePanel,
      setPanelOpen: vi.fn(),
    }
    return selector ? selector(s) : s
  },
}))

vi.mock('@/stores/branding-store', () => ({
  useBrandingStore: () => ({
    orgName: 'freeframed',
    orgLogoDark: null,
    orgLogoLight: null,
  }),
}))

vi.mock('@/stores/theme-store', () => ({
  useThemeStore: (selector?: (s: { theme: string; setTheme: typeof mocks.setTheme }) => unknown) => {
    const s = {
      theme: 'dark',
      setTheme: mocks.setTheme,
    }
    return selector ? selector(s) : s
  },
}))

describe('Header theme toggle', () => {
  beforeEach(() => {
    mocks.logout.mockClear()
    mocks.setTheme.mockClear()
    mocks.togglePanel.mockClear()
  })

  it("switches to light when the current theme is dark", async () => {
    render(<Header onSearchOpen={vi.fn()} />)

    fireEvent.keyDown(screen.getByRole('button', { name: 'Account' }), { key: 'Enter' })
    expect(await screen.findByRole('menuitem', { name: 'Settings' })).toHaveAttribute('href', '/settings')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Light mode' }))

    expect(mocks.setTheme).toHaveBeenCalledWith('light')
  })
})
