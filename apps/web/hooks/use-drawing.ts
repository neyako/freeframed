'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useReviewStore } from '@/stores/review-store'

// ─── Types ────────────────────────────────────────────────────────────────────

export type DrawingTool = 'pen' | 'rectangle' | 'arrow' | 'line'

export interface UseDrawingReturn {
  canvasRef: React.RefObject<HTMLCanvasElement>
  resize: (width: number, height: number) => void
  clear: () => void
  undo: () => void
  getJSON: () => Record<string, unknown>
}

const MAX_HISTORY = 20

// ─── Shared singleton state ───────────────────────────────────────────────────

let sharedFabric: import('fabric').Canvas | null = null
let sharedHistory: string[] = []
let sharedSuppressHistoryDepth = 0
let sharedPendingSize: { w: number; h: number } | null = null

function withoutHistory(fn: () => void) {
  sharedSuppressHistoryDepth++
  try {
    fn()
  } finally {
    sharedSuppressHistoryDepth = Math.max(0, sharedSuppressHistoryDepth - 1)
  }
}

// Notify all hook consumers when canvas becomes ready or changes
let readyListeners: Array<() => void> = []
function onCanvasReady(cb: () => void) {
  readyListeners.push(cb)
  return () => { readyListeners = readyListeners.filter((l) => l !== cb) }
}
function notifyCanvasReady() {
  readyListeners.forEach((cb) => cb())
}

type ChangeListener = (data: Record<string, unknown> | null) => void
let changeListeners: ChangeListener[] = []
export function subscribeDrawingChanges(cb: ChangeListener): () => void {
  changeListeners.push(cb)
  return () => { changeListeners = changeListeners.filter((l) => l !== cb) }
}
function snapshotCanvas(): Record<string, unknown> | null {
  if (!sharedFabric) return null
  const json = sharedFabric.toJSON() as Record<string, unknown>
  json._canvasWidth = sharedFabric.width
  json._canvasHeight = sharedFabric.height
  const objects = (json as { objects?: unknown[] }).objects
  return Array.isArray(objects) && objects.length > 0 ? json : null
}
function notifyCanvasChange() {
  const snapshot = snapshotCanvas()
  changeListeners.forEach((cb) => cb(snapshot))
}
function saveHistory() {
  if (sharedSuppressHistoryDepth > 0 || !sharedFabric) return
  const json = JSON.stringify(sharedFabric.toJSON())
  if (sharedHistory[sharedHistory.length - 1] !== json) {
    if (sharedHistory.length >= MAX_HISTORY) sharedHistory.shift()
    sharedHistory.push(json)
  }
  notifyCanvasChange()
}

// ─── Hook ─────────────────────────────────────────────────────────────────────

let cachedFabric: typeof import('fabric') | null = null

async function loadFabric(): Promise<typeof import('fabric')> {
  if (!cachedFabric) {
    cachedFabric = await import('fabric')
  }
  return cachedFabric
}

export function useDrawing(): UseDrawingReturn {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [canvasVersion, setCanvasVersion] = useState(0)

  const drawingTool = useReviewStore((s) => s.drawingTool)
  const drawingColor = useReviewStore((s) => s.drawingColor)
  const brushSize = useReviewStore((s) => s.brushSize)
  const isDrawingMode = useReviewStore((s) => s.isDrawingMode)

  // Listen for canvas (re-)initialization notifications (including late-mounted or replaced canvases)
  useEffect(() => {
    return onCanvasReady(() => setCanvasVersion((v) => v + 1))
  }, [])

  // ─── Bootstrap Fabric.js ────────────────────────────────────────────────────
  // Re-runs when isDrawingMode toggles so late-mounted canvas elements get initialized.
  useEffect(() => {
    if (typeof window === 'undefined') return
    const el = canvasRef.current
    if (!el) return

    // If Fabric is already attached to THIS element, skip re-init
    if (sharedFabric && sharedFabric.lowerCanvasEl === el) return

    let disposed = false

    // Capture parent container dimensions BEFORE Fabric wraps the element
    const parent = el.parentElement
    const parentW = parent?.clientWidth ?? 0
    const parentH = parent?.clientHeight ?? 0

    const init = async () => {
      const mod = await loadFabric()
      if (disposed) return

      // Dispose any existing canvas (might be on a stale/detached element)
      if (sharedFabric) {
        try { sharedFabric.dispose() } catch { /* already disposed */ }
        sharedFabric = null
      }

      const canvas = new mod.Canvas(el, {
        selection: false,
        renderOnAddRemove: true,
        skipTargetFind: true,
        hoverCursor: 'crosshair',
        moveCursor: 'crosshair',
        defaultCursor: 'crosshair',
      })

      sharedFabric = canvas
      notifyCanvasReady()

      // Use pre-captured parent dimensions, or pending size, or fallback
      const w = sharedPendingSize?.w ?? parentW
      const h = sharedPendingSize?.h ?? parentH
      if (w && h) {
        canvas.setDimensions({ width: w, height: h })
      }
      sharedPendingSize = null

      // Apply initial drawing settings immediately
      if (isDrawingMode) {
        canvas.isDrawingMode = true
        const brush = new mod.PencilBrush(canvas)
        brush.color = drawingColor
        brush.width = brushSize
        canvas.freeDrawingBrush = brush
      }

      sharedHistory = [JSON.stringify(canvas.toJSON())]

      canvas.on('object:added', saveHistory)
      canvas.on('object:modified', saveHistory)
      canvas.on('object:removed', saveHistory)
    }

    init()

    return () => {
      disposed = true
    }
  }, [isDrawingMode])

  // ─── Sync tool / color / brush size ─────────────────────────────────────────
  useEffect(() => {
    if (typeof window === 'undefined') return
    const canvas = sharedFabric
    const el = canvasRef.current
    // Only the canvas-owning hook instance mutates Fabric tool state
    if (!canvas || !el || canvas.lowerCanvasEl !== el) return

    if (!isDrawingMode) {
      canvas.isDrawingMode = false
      return
    }

    const applyTool = async () => {
      const mod = await loadFabric()

      // Deselect any active object
      canvas.discardActiveObject()
      canvas.renderAll()

      if (drawingTool === 'pen') {
        canvas.isDrawingMode = true
        const brush = new mod.PencilBrush(canvas)
        brush.color = drawingColor
        brush.width = brushSize
        canvas.freeDrawingBrush = brush
      } else {
        // For shapes (rectangle, arrow, line) we handle via mouse events
        canvas.isDrawingMode = false
      }
    }

    applyTool()
  }, [drawingTool, drawingColor, brushSize, isDrawingMode, canvasVersion])

  // ─── Shape drawing (rectangle, arrow, line) ─────────────────────────────────
  useEffect(() => {
    if (typeof window === 'undefined') return
    if (!isDrawingMode) return
    if (drawingTool !== 'rectangle' && drawingTool !== 'arrow' && drawingTool !== 'line') return

    const canvas = sharedFabric
    const el = canvasRef.current
    // Only the canvas-owning hook instance binds shape gesture handlers; non-canvas
    // consumers (e.g. CommentInput calling useDrawing for undo/clear) must not duplicate them.
    if (!canvas || !el || canvas.lowerCanvasEl !== el) return

    let startX = 0
    let startY = 0
    let activeShape: import('fabric').FabricObject | null = null
    let drawing = false

    const handleMouseDown = async (opt: import('fabric').TPointerEventInfo) => {
      const mod = cachedFabric ?? (await loadFabric())
      const pointer = canvas.getScenePoint(opt.e as MouseEvent)
      startX = pointer.x
      startY = pointer.y
      drawing = true

      if (drawingTool === 'rectangle') {
        const rect = new mod.Rect({
          left: pointer.x,
          top: pointer.y,
          originX: 'left',
          originY: 'top',
          width: 0,
          height: 0,
          stroke: drawingColor,
          strokeWidth: 2,
          fill: 'transparent',
          selectable: false,
          evented: false,
          hasControls: false,
          hasBorders: false,
        })
        withoutHistory(() => canvas.add(rect))
        activeShape = rect
      }

      if (drawingTool === 'arrow' || drawingTool === 'line') {
        const line = new mod.Line([pointer.x, pointer.y, pointer.x, pointer.y], {
          stroke: drawingColor,
          strokeWidth: 2,
          selectable: false,
          evented: false,
          hasControls: false,
          hasBorders: false,
        })
        withoutHistory(() => canvas.add(line))
        activeShape = line
      }
    }

    const handleMouseMove = (opt: import('fabric').TPointerEventInfo) => {
      if (!drawing || !activeShape || !cachedFabric) return
      const mod = cachedFabric
      const pointer = canvas.getScenePoint(opt.e as MouseEvent)

      if (drawingTool === 'rectangle' && activeShape instanceof mod.Rect) {
        activeShape.set({
          left: Math.min(startX, pointer.x),
          top: Math.min(startY, pointer.y),
          width: Math.abs(pointer.x - startX),
          height: Math.abs(pointer.y - startY),
        })
        if (typeof canvas.requestRenderAll === 'function') canvas.requestRenderAll()
        else canvas.renderAll()
      }

      if ((drawingTool === 'arrow' || drawingTool === 'line') && activeShape instanceof mod.Line) {
        activeShape.set({ x2: pointer.x, y2: pointer.y })
        if (typeof canvas.requestRenderAll === 'function') canvas.requestRenderAll()
        else canvas.renderAll()
      }
    }

    const handleMouseUp = async () => {
      if (drawing && activeShape) {
        const mod = cachedFabric ?? (await loadFabric())
        if (drawingTool === 'rectangle' && activeShape instanceof mod.Rect) {
          if ((activeShape.width ?? 0) === 0 && (activeShape.height ?? 0) === 0) {
            withoutHistory(() => canvas.remove(activeShape!))
            canvas.renderAll()
          } else {
            saveHistory()
          }
        } else if ((drawingTool === 'arrow' || drawingTool === 'line') && activeShape instanceof mod.Line) {
          const x1 = activeShape.x1 ?? 0
          const y1 = activeShape.y1 ?? 0
          const x2 = activeShape.x2 ?? 0
          const y2 = activeShape.y2 ?? 0
          if (x1 === x2 && y1 === y2) {
            withoutHistory(() => canvas.remove(activeShape!))
            canvas.renderAll()
          } else if (drawingTool === 'arrow') {
            const angle = Math.atan2(y2 - y1, x2 - x1)
            const headLen = 12
            const head = new mod.Polygon(
              [
                { x: x2, y: y2 },
                {
                  x: x2 - headLen * Math.cos(angle - Math.PI / 6),
                  y: y2 - headLen * Math.sin(angle - Math.PI / 6),
                },
                {
                  x: x2 - headLen * Math.cos(angle + Math.PI / 6),
                  y: y2 - headLen * Math.sin(angle + Math.PI / 6),
                },
              ],
              {
                fill: drawingColor,
                selectable: false,
                evented: false,
                hasControls: false,
                hasBorders: false,
              },
            )
            canvas.add(head)
          } else {
            saveHistory()
          }
        }
      }

      drawing = false
      activeShape = null
    }

    const disposeDown = canvas.on('mouse:down', handleMouseDown)
    const disposeMove = canvas.on('mouse:move', handleMouseMove)
    const disposeUp = canvas.on('mouse:up', handleMouseUp)

    return () => {
      disposeDown()
      disposeMove()
      disposeUp()
    }
  }, [isDrawingMode, drawingTool, drawingColor, canvasVersion])

  // ─── Methods ─────────────────────────────────────────────────────────────────

  const resize = useCallback((width: number, height: number) => {
    if (sharedFabric) {
      sharedFabric.setDimensions({ width, height })
      sharedFabric.renderAll()
    } else {
      sharedPendingSize = { w: width, h: height }
    }
  }, [])

  const clear = useCallback(() => {
    if (!sharedFabric) return
    sharedFabric.clear()
    sharedHistory = [JSON.stringify(sharedFabric.toJSON())]
    notifyCanvasChange()
  }, [])

  const undo = useCallback(() => {
    if (!sharedFabric) return
    if (sharedHistory.length <= 1) return
    sharedHistory.pop()
    const previous = sharedHistory[sharedHistory.length - 1]
    sharedSuppressHistoryDepth++
    sharedFabric
      .loadFromJSON(JSON.parse(previous) as Record<string, unknown>)
      .then(() => {
        sharedFabric?.renderAll()
      })
      .finally(() => {
        sharedSuppressHistoryDepth = Math.max(0, sharedSuppressHistoryDepth - 1)
        notifyCanvasChange()
      })
  }, [])

  const getJSON = useCallback((): Record<string, unknown> => {
    if (!sharedFabric) return {}
    const json = sharedFabric.toJSON() as Record<string, unknown>
    // Store canvas dimensions so the overlay can scale coordinates
    // when the container size differs from when the annotation was drawn.
    json._canvasWidth = sharedFabric.width
    json._canvasHeight = sharedFabric.height
    return json
  }, [])

  return { canvasRef, resize, clear, undo, getJSON }
}
