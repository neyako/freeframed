'use client'

import { use } from 'react'

import { InviteAccept } from '@/components/auth/invite-accept'

interface InvitePageProps {
  params: Promise<{ token: string }>
}

export default function InvitePage(props: InvitePageProps) {
  const params = use(props.params)
  const { token } = params
  return <InviteAccept token={token} />
}
