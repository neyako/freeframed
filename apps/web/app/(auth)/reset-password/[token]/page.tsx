'use client'

import { use } from 'react'

import { ResetPasswordForm } from '@/components/auth/reset-password-form'

interface ResetPasswordPageProps {
  params: Promise<{ token: string }>
}

export default function ResetPasswordPage(props: ResetPasswordPageProps) {
  const params = use(props.params)
  const { token } = params
  return <ResetPasswordForm token={token} />
}
