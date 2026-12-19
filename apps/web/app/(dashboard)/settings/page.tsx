'use client'

import { useState } from 'react'
import { SegmentedControl } from '@/components/affect/segmented-control'
import { useAuthStore } from '@/stores/auth-store'
import { WorkspaceNameSection } from '@/components/settings/workspace-name-section'
import { PeopleSection } from '@/components/settings/people-section'
import { AgentsSection } from '@/components/settings/agents-section'
import { ProfileSection } from '@/components/settings/profile-section'
import { AppearanceSection } from '@/components/settings/appearance-section'

const sections = [
  { value: 'personal', label: 'Personal', id: 'tab-personal', controls: 'panel-personal' },
  { value: 'workspace', label: 'Workspace', id: 'tab-workspace', controls: 'panel-workspace' },
  { value: 'agents', label: 'Agents', id: 'tab-agents', controls: 'panel-agents' },
] as const

export default function SettingsPage() {
  const isOwner = useAuthStore((s) => s.user?.is_superadmin ?? false)
  const [section, setSection] = useState<typeof sections[number]['value']>('personal')
  const panels = {
    personal: <><ProfileSection /><AppearanceSection /></>,
    workspace: <><WorkspaceNameSection /><PeopleSection /></>,
    agents: <AgentsSection />,
  }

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
          options={sections}
        />
      )}
      {isOwner ? sections.map(tab => (
        <div
          key={tab.value}
          role="tabpanel"
          id={tab.controls}
          aria-labelledby={tab.id}
          hidden={section !== tab.value}
          tabIndex={0}
          className="space-y-7"
        >
          {section === tab.value && panels[section]}
        </div>
      )) : panels.personal}
    </div>
  )
}
