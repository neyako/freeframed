'use client'

import { useState } from 'react'
import { SegmentedControl } from '@/components/affect/segmented-control'
import { useAuthStore } from '@/stores/auth-store'
import { WorkspaceNameSection } from '@/components/settings/workspace-name-section'
import { PeopleSection } from '@/components/settings/people-section'
import { AgentsSection } from '@/components/settings/agents-section'
import { ProfileSection } from '@/components/settings/profile-section'
import { AppearanceSection } from '@/components/settings/appearance-section'

export default function SettingsPage() {
  const isOwner = useAuthStore((s) => s.user?.is_superadmin ?? false)

  const [section, setSection] = useState<'personal' | 'workspace' | 'agents'>('personal')

  return (
    <div className="settings-page mx-auto w-full max-w-[680px] space-y-7 px-5 py-8 text-[13px] text-text-primary">
      <h1 className="text-display">Settings</h1>
      {isOwner && (
        <SegmentedControl
          aria-label="Settings"
          variant="underline"
          kind="tabs"
          value={section}
          onChange={setSection}
          options={[
            { value: 'personal', label: 'Personal' },
            { value: 'workspace', label: 'Workspace' },
            { value: 'agents', label: 'Agents' },
          ]}
        />
      )}
      {(!isOwner || section === 'personal') && <><ProfileSection /><AppearanceSection /></>}
      {isOwner && section === 'workspace' && <><WorkspaceNameSection /><PeopleSection /></>}
      {isOwner && section === 'agents' && <AgentsSection />}
    </div>
  )
}
