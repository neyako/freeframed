import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  copyToClipboard: vi.fn(),
  get: vi.fn(),
  post: vi.fn(),
  del: vi.fn(),
  mutate: vi.fn(),
}))

vi.mock('swr', () => ({
  default: () => ({
    data: [
      { preset: 'claude', name: 'Claude', avatar_url: null, connected_at: null },
      { preset: 'gemini', name: 'Gemini', avatar_url: null, connected_at: '2026-12-01T00:00:00Z' },
    ],
    error: null,
    mutate: mocks.mutate,
  }),
}))
vi.mock('@/lib/api', () => ({ api: { get: mocks.get, post: mocks.post, delete: mocks.del } }))
vi.mock('@/components/shared/avatar', () => ({ Avatar: () => <span>Avatar</span> }))
vi.mock('@/lib/utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/utils')>()
  return { ...actual, copyToClipboard: mocks.copyToClipboard }
})

import { AgentsSection } from '../agents-section'

describe('AgentsSection copySetup', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.post.mockResolvedValue({
      agent: { preset: 'claude', name: 'Claude', avatar_url: null, connected_at: '2026-12-01T00:00:00Z' },
      token: 'ffd_secret_once',
    })
  })

  it('shows Copied only when copyToClipboard succeeds', async () => {
    mocks.copyToClipboard.mockResolvedValue(true)
    render(<AgentsSection />)

    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    const copyBtn = await screen.findByRole('button', { name: 'Copy setup' })
    fireEvent.click(copyBtn)

    await waitFor(() => expect(mocks.copyToClipboard).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument()
  })

  it('clears Copied and shows an error if a subsequent copy fails, then clears error on retry', async () => {
    mocks.copyToClipboard
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
    render(<AgentsSection />)

    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Copy setup' }))
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument()

    // Subsequent failure clears Copied and displays error
    fireEvent.click(screen.getByRole('button', { name: 'Copied' }))
    await waitFor(() => expect(mocks.copyToClipboard).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('button', { name: 'Copied' })).not.toBeInTheDocument()
    expect(await screen.findByText('Could not copy setup prompt')).toBeInTheDocument()

    // Retry succeeds: clears prior copy error and switches button label to Copied
    fireEvent.click(screen.getByRole('button', { name: 'Copy setup' }))
    await waitFor(() => expect(mocks.copyToClipboard).toHaveBeenCalledTimes(3))
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument()
    expect(screen.queryByText('Could not copy setup prompt')).not.toBeInTheDocument()
  })

  it('keeps an unrelated agent token-rotation error visible when copying another setup prompt succeeds', async () => {
    mocks.post
      .mockResolvedValueOnce({
        agent: { preset: 'claude', name: 'Claude', avatar_url: null, connected_at: '2026-12-01T00:00:00Z' },
        token: 'ffd_secret_once',
      })
      .mockRejectedValueOnce(new Error('Gemini rotation failed'))
    mocks.copyToClipboard.mockResolvedValue(true)
    render(<AgentsSection />)

    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    await screen.findByRole('button', { name: 'Copy setup' })

    fireEvent.click(screen.getByRole('button', { name: 'New token' }))
    expect(await screen.findByText('Gemini rotation failed')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Copy setup' }))
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument()
    expect(screen.getByText('Gemini rotation failed')).toBeInTheDocument()
  })

  it('discards a stale clipboard result when another agent setup panel opens before copy resolves', async () => {
    let resolveGeminiRotate!: (val: unknown) => void
    let resolveClaudeCopy!: (ok: boolean) => void
    mocks.post
      .mockResolvedValueOnce({
        agent: { preset: 'claude', name: 'Claude', avatar_url: null, connected_at: '2026-12-01T00:00:00Z' },
        token: 'ffd_claude_token',
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveGeminiRotate = resolve
          }),
      )
    mocks.copyToClipboard.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveClaudeCopy = resolve
        }),
    )

    render(<AgentsSection />)

    // Open Claude setup panel
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    await screen.findByText(/Paste this into Claude/)

    // Start Gemini token rotation, then click Copy setup on Claude while clipboard write is pending
    fireEvent.click(screen.getByRole('button', { name: 'New token' }))
    fireEvent.click(screen.getByRole('button', { name: 'Copy setup' }))

    // Gemini rotation finishes first and replaces the active setup panel
    resolveGeminiRotate({
      agent: { preset: 'gemini', name: 'Gemini', avatar_url: null, connected_at: '2026-12-02T00:00:00Z' },
      token: 'ffd_gemini_token',
    })
    await screen.findByText(/Paste this into Gemini/)

    // Now Claude's stale clipboard promise resolves (success or failure): Gemini panel must stay clean
    resolveClaudeCopy(true)
    await waitFor(() => expect(mocks.copyToClipboard).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('button', { name: 'Copy setup' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Copied' })).not.toBeInTheDocument()
    expect(screen.queryByText('Could not copy setup prompt')).not.toBeInTheDocument()
  })
})
