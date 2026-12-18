'use client'

import React, { useEffect, useRef } from 'react'
import { cn } from '@/lib/utils'
import { subscribeDrawingChanges, useDrawing } from '@/hooks/use-drawing'
import { useReviewStore } from '@/stores/review-store'

interface AnnotationCanvasProps {
  /** Called with null once the canvas is emptied (e.g. toolbar Clear) */
  onSave?: (drawingData: Record<string, unknown> | null) => void
  className?: string
}

/**
 * Transparent overlay canvas for drawing annotations on the media viewer.
 * The toolbar is rendered separately in the comment input.
 */
export function AnnotationCanvas({ onSave, className }: AnnotationCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const isDrawingMode = useReviewStore((s) => s.isDrawingMode)
  const setPendingAnnotation = useReviewStore((s) => s.setPendingAnnotation)
  const { canvasRef, resize } = useDrawing()
  const onSaveRef = useRef(onSave)
  onSaveRef.current = onSave

  // Keep Fabric canvas dimensions synced with the container
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const sync = () => {
      // offsetWidth/offsetHeight give layout dimensions before CSS zoom transforms
      const w = container.offsetWidth || Math.floor(container.getBoundingClientRect().width)
      const h = container.offsetHeight || Math.floor(container.getBoundingClientRect().height)
      resize(w, h)
    }

    sync()
    const timer = setTimeout(sync, 100)

    const ro = new ResizeObserver(sync)
    ro.observe(container)
    return () => {
      ro.disconnect()
      clearTimeout(timer)
    }
  }, [resize])

  // Push canvas state to parent whenever strokes are added, edited, undone, or cleared
  useEffect(() => {
    if (!isDrawingMode) return
    return subscribeDrawingChanges((data) => {
      onSaveRef.current?.(data)
      setPendingAnnotation(data)
    })
  }, [isDrawingMode, setPendingAnnotation])

  if (!isDrawingMode) return null

  return (
    <div
      ref={containerRef}
      className={cn('absolute inset-0 z-10', className)}
    >
      <canvas
        ref={canvasRef}
        className="absolute inset-0 cursor-crosshair"
        style={{ touchAction: 'none' }}
      />
    </div>
  )
}
