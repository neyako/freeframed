'use client'

import { useEffect, useMemo } from 'react'
import { useUploadStore } from '@/stores/upload-store'
import { useSSE } from '@/hooks/use-sse'

/**
 * Bridges SSE transcode events to the upload store.
 * Renders one SSE connection per project that has processing uploads.
 * Also polls every 5s as a fallback for missed SSE events (e.g. fast-processing files).
 */
export function UploadSSEBridge() {
  const files = useUploadStore((s) => s.files)
  const refreshProcessingItems = useUploadStore((s) => s.refreshProcessingItems)

  const processingProjectIds = useMemo(() => {
    const ids = new Set<string>()
    for (const f of files) {
      if (f.status === 'processing' && f.projectId) {
        ids.add(f.projectId)
      }
    }
    return Array.from(ids)
  }, [files])

  useEffect(() => {
    if (processingProjectIds.length === 0) return
    const tick = () => {
      if (typeof document !== 'undefined' && document.hidden) return
      refreshProcessingItems()
    }
    const timer = setInterval(tick, 5000)
    const onVisibility = () => {
      if (!document.hidden) refreshProcessingItems()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [processingProjectIds.length, refreshProcessingItems])

  return (
    <>
      {processingProjectIds.map((pid) => (
        <SSEListener key={pid} projectId={pid} />
      ))}
    </>
  )
}

function SSEListener({ projectId }: { projectId: string }) {
  const updateProcessingProgress = useUploadStore((s) => s.updateProcessingProgress)
  const markProcessingComplete = useUploadStore((s) => s.markProcessingComplete)
  const markProcessingFailed = useUploadStore((s) => s.markProcessingFailed)

  useSSE(projectId, {
    onTranscodeProgress: (data) => {
      updateProcessingProgress(data.asset_id, data.percent)
    },
    onTranscodeComplete: (data) => {
      markProcessingComplete(data.asset_id)
    },
    onTranscodeFailed: (data) => {
      markProcessingFailed(data.asset_id, data.error)
    },
  })

  return null
}
