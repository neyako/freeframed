import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApprovalBar } from '../approval-bar'

const approved = {
  id: 'approval-1',
  asset_id: 'asset-1',
  version_id: 'version-1',
  user_id: 'user-1',
  status: 'approved' as const,
  note: null,
  created_at: '2026-07-12T00:00:00Z',
}

const mocks = vi.hoisted(() => ({
  data: [] as typeof approved[],
  mutate: vi.fn(),
  post: vi.fn(),
  del: vi.fn(),
  copy: vi.fn(),
  error: null as Error | null,
}))

vi.mock('swr', () => ({
  default: () => ({ data: mocks.data, error: mocks.error, isLoading: false, mutate: mocks.mutate }),
}))
vi.mock('@/lib/api', () => ({ api: { get: vi.fn(), post: mocks.post, delete: mocks.del } }))
vi.mock('@/lib/utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/utils')>()),
  copyToClipboard: mocks.copy,
}))
vi.mock('@/components/shared/avatar', () => ({ Avatar: () => <span>Avatar</span> }))

describe('ApprovalBar', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.data = []
    mocks.error = null
    mocks.post.mockResolvedValue({})
    mocks.del.mockResolvedValue(undefined)
    mocks.mutate.mockResolvedValue(undefined)
  })

  it('reads the API bare-list response and shows the current approval', () => {
    mocks.data = [approved]
    render(<ApprovalBar assetId="asset-1" versionId="version-1" currentUserId="user-1" />)

    expect(screen.getByText('You approved')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Request changes' })).not.toBeInTheDocument()
  })

  it('refreshes after approving and renders the refreshed list state', async () => {
    const { rerender } = render(
      <ApprovalBar assetId="asset-1" versionId="version-1" currentUserId="user-1" />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/assets/asset-1/approve', {
      version_id: 'version-1',
    }))
    expect(mocks.mutate).toHaveBeenCalledOnce()

    mocks.data = [approved]
    rerender(<ApprovalBar assetId="asset-1" versionId="version-1" currentUserId="user-1" />)
    expect(screen.getByText('You approved')).toBeInTheDocument()
  })

  it('undoes the current approval', async () => {
    mocks.data = [approved]
    render(<ApprovalBar assetId="asset-1" versionId="version-1" currentUserId="user-1" />)

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(mocks.del).toHaveBeenCalledWith(
      '/assets/asset-1/approval?version_id=version-1',
    ))
    expect(mocks.mutate).toHaveBeenCalledOnce()
  })

  it('hides approval actions when the approval list fails to load', () => {
    mocks.error = new Error('Access denied')
    render(<ApprovalBar assetId="asset-1" versionId="version-1" currentUserId="user-1" />)

    expect(screen.getByText('Unable to load approvals')).toHaveClass('text-accent')
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Request changes' })).not.toBeInTheDocument()
  })

  it('keeps the reviewer list but hides actions for the version uploader', () => {
    mocks.data = [{ ...approved, id: 'approval-2', user_id: 'reviewer-2' }]

    render(
      <ApprovalBar
        assetId="asset-1"
        versionId="version-1"
        currentUserId="user-1"
        versionCreatedBy="user-1"
      />,
    )

    expect(screen.getByText('Avatar')).toBeInTheDocument()
    expect(screen.getByText('1 approved')).toBeInTheDocument()
    expect(screen.getByText('Your upload')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Request changes' })).not.toBeInTheDocument()
  })
})

describe('ApprovalBar request-changes dialog', () => {
  let coarse = false

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.data = []
    mocks.error = null
    mocks.post.mockResolvedValue({})
    mocks.mutate.mockResolvedValue(undefined)
    mocks.copy.mockResolvedValue(true)
    coarse = false
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: coarse && query === '(pointer: coarse)' }))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  function openDialog() {
    render(<ApprovalBar assetId="asset-1" versionId="version-1" currentUserId="user-1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Request changes' }))
    const dialog = screen.getByRole('dialog')
    return { dialog, textarea: within(dialog).getByRole('textbox') }
  }

  it('copies the current page link and briefly shows Copied', async () => {
    vi.useFakeTimers()
    const { dialog } = openDialog()

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Copy review link' }))
    })
    expect(mocks.copy).toHaveBeenCalledWith(window.location.href)
    expect(within(dialog).getByRole('button', { name: 'Copied' })).toBeInTheDocument()

    act(() => { vi.advanceTimersByTime(2000) })
    expect(within(dialog).getByRole('button', { name: 'Copy review link' })).toBeInTheDocument()
  })

  it('sends the note on desktop Enter', async () => {
    const { textarea } = openDialog()
    fireEvent.change(textarea, { target: { value: 'Tighten the intro' } })
    fireEvent.keyDown(textarea, { key: 'Enter' })

    await waitFor(() => expect(mocks.post).toHaveBeenCalledWith('/assets/asset-1/reject', {
      version_id: 'version-1',
      note: 'Tighten the intro',
    }))
  })

  it('keeps Enter as text during IME composition, with Shift, and on touch keyboards', () => {
    const { textarea } = openDialog()
    fireEvent.keyDown(textarea, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(textarea, { key: 'Enter', keyCode: 229 })
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true })
    coarse = true
    fireEvent.keyDown(textarea, { key: 'Enter' })

    expect(mocks.post).not.toHaveBeenCalled()
  })

  it('grows with the note and is 16px on phones so iOS does not zoom', () => {
    const { textarea } = openDialog()
    Object.defineProperty(textarea, 'scrollHeight', { configurable: true, value: 120 })
    fireEvent.change(textarea, { target: { value: 'line 1\nline 2\nline 3' } })

    expect(textarea.style.height).toBe('120px')
    expect(textarea).toHaveClass('text-[16px]')
  })
})
