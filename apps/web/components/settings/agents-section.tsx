'use client'

import * as React from 'react'
import useSWR from 'swr'
import { api } from '@/lib/api'
import { agentSetupPrompt, type AgentInfo } from '@/lib/agent-setup'
import { copyToClipboard, formatRelativeTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'

const AGENTS_KEY = '/agents'
const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'

/** Machines whose AI agents upload cuts and babysit their review through ffd. */
export function AgentsSection() {
  const { data: agents, error: loadError, mutate } = useSWR<AgentInfo[]>(AGENTS_KEY, () =>
    api.get<AgentInfo[]>(AGENTS_KEY),
  )
  const [error, setError] = React.useState('')
  const [connecting, setConnecting] = React.useState(false)
  const [setup, setSetup] = React.useState<{ id: string; prompt: string } | null>(null)
  const [copied, setCopied] = React.useState(false)
  const [toRemove, setToRemove] = React.useState<AgentInfo | null>(null)

  async function connect() {
    setError('')
    setConnecting(true)
    try {
      const { agent, token } = await api.post<{ agent: AgentInfo; token: string }>(AGENTS_KEY)
      setSetup({
        id: agent.id,
        prompt: agentSetupPrompt({ token, origin: window.location.origin, apiUrl: API_URL }),
      })
      setCopied(false)
      void mutate()
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to connect')
    } finally {
      setConnecting(false)
    }
  }

  async function remove(agent: AgentInfo) {
    setError('')
    try {
      await api.delete(`${AGENTS_KEY}/${agent.id}`)
      setSetup((cur) => (cur?.id === agent.id ? null : cur))
      void mutate()
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to remove')
    }
  }

  function closeSetup() {
    setSetup(null)
    // The machine has reported its name by now
    void mutate()
  }

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-medium">Agents</h2>
        <Button variant="secondary" size="sm" className="h-7 px-2.5" disabled={connecting} onClick={connect}>
          {connecting ? 'Connecting…' : 'Connect a machine'}
        </Button>
      </div>
      <p className="text-xs text-text-secondary">Every AI agent on a machine shares its login.</p>

      {setup && (
        <div className="space-y-2 rounded border border-border bg-bg-secondary px-3 py-3">
          <p className="text-xs text-text-secondary">
            Paste this into any agent on that machine. The token is shown once.
          </p>
          <pre className="whitespace-pre-wrap break-all font-mono text-[11.5px] leading-relaxed text-text-primary">
            {setup.prompt}
          </pre>
          <div className="flex gap-2">
            <Button size="sm" onClick={async () => setCopied(await copyToClipboard(setup.prompt))}>
              {copied ? 'Copied' : 'Copy setup'}
            </Button>
            <Button variant="ghost" size="sm" onClick={closeSetup}>
              Done
            </Button>
          </div>
        </div>
      )}

      {loadError ? (
        <p className="text-xs text-status-error">Couldn&apos;t load agents.</p>
      ) : !agents ? (
        <p className="text-xs text-text-tertiary">Loading…</p>
      ) : agents.length > 0 && (
        <ul className="divide-y divide-border rounded border border-border">
          {agents.map((agent) => (
            <li key={agent.id} className="flex items-center gap-3 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="truncate">{agent.name}</div>
                <div className="truncate text-xs text-text-secondary">
                  Connected {formatRelativeTime(agent.connected_at)}
                </div>
              </div>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2.5 text-accent hover:bg-accent-muted"
                aria-label={`Remove ${agent.name}`}
                onClick={() => setToRemove(agent)}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}

      {error && <p className="text-xs text-status-error">{error}</p>}

      <ConfirmDialog
        open={toRemove !== null}
        onOpenChange={(open) => !open && setToRemove(null)}
        title={`Remove ${toRemove?.name ?? ''}?`}
        description="Agents on this machine lose access. Their uploads and comments stay."
        confirmLabel="Remove"
        variant="danger"
        onConfirm={() => (toRemove ? remove(toRemove) : undefined)}
      />
    </section>
  )
}
