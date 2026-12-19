import { Wordmark } from '@/components/shared/wordmark'
import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Sign in · freeframed',
}

export default function AuthLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-bg-primary px-4 py-10">
      <div className="auth-page w-full max-w-[352px] space-y-8 [&_input]:h-10 [&_h2]:text-2xl [&_h2]:tracking-tight">
        <h1 className="text-[18px]">
          <Wordmark />
        </h1>
        {children}
      </div>
    </div>
  )
}
