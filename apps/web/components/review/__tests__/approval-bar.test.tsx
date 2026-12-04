import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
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

function openRequestChanges() {
  render(<ApprovalBar assetId="asset-1" versionId="version-1" currentUserId="user-1" />)
  fireEvent.click(screen.getByRole('button', { name: 'Request changes' }))
  return screen.getByRole('textbox')
}

describe('ApprovalBar', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.data = []
    mocks.error = null
    mocks.post.mockResolvedValue({})
    mocks.del.mockResolvedValue(undefined)
    mocks.mutate.mockResolvedValue(undefined)
    mocks.copy.mockResolvedValue(true)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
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

  it('copies the page link from the change request, saying Copied briefly', async () => {
    vi.useFakeTimers()
    openRequestChanges()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy review link' }))
    })
    expect(mocks.copy).toHaveBeenCalledWith(window.location.href)
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(screen.getByRole('button', { name: 'Copy review link' })).toBeInTheDocument()
  })

  it('does not say Copied when the clipboard refuses', async () => {
    mocks.copy.mockResolvedValue(false)
    openRequestChanges()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy review link' }))
    })
    expect(mocks.copy).toHaveBeenCalledOnce()
    expect(screen.queryByRole('button', { name: 'Copied' })).not.toBeInTheDocument()
  })

  it('sends the change request once on desktop Enter, not on Shift+Enter, an IME commit, or touch Return', async () => {
    let coarsePointer = false
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: coarsePointer && query.includes('coarse'),
    }))
    const note = openRequestChanges()
    fireEvent.change(note, { target: { value: 'Tighten the intro' } })

    fireEvent.keyDown(note, { key: 'Enter', shiftKey: true })
    fireEvent.keyDown(note, { key: 'Enter', isComposing: true })
    // Safari commits a composition with keyCode 229 and isComposing false
    fireEvent.keyDown(note, { key: 'Enter', keyCode: 229 })
    coarsePointer = true
    fireEvent.keyDown(note, { key: 'Enter' })
    expect(mocks.post).not.toHaveBeenCalled()

    coarsePointer = false
    fireEvent.keyDown(note, { key: 'Enter' })
    fireEvent.keyDown(note, { key: 'Enter' })
    expect(mocks.post).toHaveBeenCalledOnce()
    expect(mocks.post).toHaveBeenCalledWith('/assets/asset-1/reject', {
      version_id: 'version-1',
      note: 'Tighten the intro',
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('grows the note with its text, in 16px type on phones so iOS Safari does not zoom', () => {
    const note = openRequestChanges()
    expect(note).toHaveClass('text-[16px]')

    Object.defineProperty(note, 'scrollHeight', { configurable: true, value: 132 })
    fireEvent.change(note, { target: { value: 'One\nTwo\nThree\nFour' } })
    expect(note.style.height).toBe('132px')
  })
})
