import { render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useReviewStore } from '@/stores/review-store'
import { subscribeDrawingChanges, useDrawing, type DrawingTool } from '../use-drawing'

type Handler = (opt?: unknown) => void | Promise<void>

const fabricMock = vi.hoisted(() => {
  const listeners = new Map<string, Set<Handler>>()
  const objects: Array<Record<string, unknown>> = []

  class FakeRect {
    type = 'rect'
    left = 0
    top = 0
    width = 0
    height = 0
    constructor(props: Record<string, unknown>) {
      Object.assign(this, props)
    }
    set(props: Record<string, unknown>) {
      Object.assign(this, props)
    }
  }

  class FakeLine {
    type = 'line'
    x1 = 0
    y1 = 0
    x2 = 0
    y2 = 0
    constructor(coords: [number, number, number, number], props: Record<string, unknown>) {
      ;[this.x1, this.y1, this.x2, this.y2] = coords
      Object.assign(this, props)
    }
    set(props: Record<string, unknown>) {
      Object.assign(this, props)
    }
  }

  class FakePolygon {
    type = 'polygon'
    points: unknown
    constructor(points: unknown, props: Record<string, unknown>) {
      this.points = points
      Object.assign(this, props)
    }
  }

  class FakePencilBrush {
    color = '#ff0000'
    width = 3
  }

  let instance: FakeCanvas | null = null

  class FakeCanvas {
    lowerCanvasEl: HTMLCanvasElement
    width = 640
    height = 360
    isDrawingMode = false
    freeDrawingBrush: FakePencilBrush | null = null

    constructor(el: HTMLCanvasElement) {
      this.lowerCanvasEl = el
      instance = this
    }

    on(event: string, cb: Handler) {
      let set = listeners.get(event)
      if (!set) {
        set = new Set()
        listeners.set(event, set)
      }
      set.add(cb)
      return () => {
        set?.delete(cb)
      }
    }

    async emit(event: string, opt?: unknown) {
      for (const cb of Array.from(listeners.get(event) ?? [])) {
        await cb(opt)
      }
    }

    add(obj: Record<string, unknown>) {
      objects.push(obj)
      for (const cb of Array.from(listeners.get('object:added') ?? [])) {
        cb({ target: obj })
      }
    }

    remove(obj: Record<string, unknown>) {
      const idx = objects.indexOf(obj)
      if (idx !== -1) objects.splice(idx, 1)
      for (const cb of Array.from(listeners.get('object:removed') ?? [])) {
        cb({ target: obj })
      }
    }

    async loadFromJSON(data: { objects?: Array<Record<string, unknown>> }) {
      objects.length = 0
      for (const obj of data.objects ?? []) {
        objects.push({ ...obj })
      }
    }

    clear() {
      objects.length = 0
    }

    renderAll() {}
    discardActiveObject() {}
    setDimensions({ width, height }: { width: number; height: number }) {
      this.width = width
      this.height = height
    }
    getScenePoint(e: { clientX?: number; clientY?: number }) {
      return { x: e.clientX ?? 0, y: e.clientY ?? 0 }
    }
    toJSON() {
      return { objects: objects.map((obj) => ({ ...obj })) }
    }
    dispose() {
      objects.length = 0
      listeners.clear()
      instance = null
    }
  }

  return {
    Canvas: FakeCanvas,
    Rect: FakeRect,
    Line: FakeLine,
    Polygon: FakePolygon,
    PencilBrush: FakePencilBrush,
    getCanvas: () => instance,
    reset: () => {
      objects.length = 0
      listeners.clear()
      instance = null
    },
  }
})

vi.mock('fabric', () => ({
  Canvas: fabricMock.Canvas,
  Rect: fabricMock.Rect,
  Line: fabricMock.Line,
  Polygon: fabricMock.Polygon,
  PencilBrush: fabricMock.PencilBrush,
}))

function DrawingHarness() {
  const { canvasRef } = useDrawing()
  return <canvas ref={canvasRef} />
}

async function drawShape(tool: DrawingTool) {
  useReviewStore.setState({ isDrawingMode: true, drawingTool: tool, drawingColor: '#ff0000', brushSize: 3 })
  const snapshots: Array<Record<string, unknown> | null> = []
  const unsub = subscribeDrawingChanges((data) => snapshots.push(data))
  const { unmount } = render(<DrawingHarness />)

  await waitFor(() => expect(fabricMock.getCanvas()).not.toBeNull())
  const canvas = fabricMock.getCanvas()!

  // Wait for shape mouse listeners to attach
  await waitFor(async () => {
    await canvas.emit('mouse:down', { e: { clientX: 10, clientY: 20 } })
    expect(canvas.toJSON().objects.length).toBeGreaterThan(0)
  })

  // Intermediate mouse:down should NOT emit a 0x0 shape snapshot
  expect(snapshots).toHaveLength(0)

  await canvas.emit('mouse:move', { e: { clientX: 110, clientY: 140 } })
  await canvas.emit('mouse:up', { e: { clientX: 110, clientY: 140 } })

  unsub()
  unmount()
  return snapshots
}

describe('useDrawing shape completion', () => {
  beforeEach(() => {
    fabricMock.reset()
  })

  it('emits final non-zero rectangle geometry on mouse:up', async () => {
    const snapshots = await drawShape('rectangle')
    expect(snapshots).toHaveLength(1)
    const objects = snapshots[0]?.objects as Array<Record<string, unknown>>
    expect(objects).toHaveLength(1)
    expect(objects[0]).toMatchObject({ type: 'rect', left: 10, top: 20, width: 100, height: 120 })
  })

  it('emits final non-zero line geometry on mouse:up', async () => {
    const snapshots = await drawShape('line')
    expect(snapshots).toHaveLength(1)
    const objects = snapshots[0]?.objects as Array<Record<string, unknown>>
    expect(objects).toHaveLength(1)
    expect(objects[0]).toMatchObject({ type: 'line', x1: 10, y1: 20, x2: 110, y2: 140 })
  })

  it('emits line and arrowhead on mouse:up for arrow tool', async () => {
    const snapshots = await drawShape('arrow')
    expect(snapshots).toHaveLength(1)
    const objects = snapshots[0]?.objects as Array<Record<string, unknown>>
    expect(objects).toHaveLength(2)
    expect(objects[0]).toMatchObject({ type: 'line', x1: 10, y1: 20, x2: 110, y2: 140 })
    expect(objects[1]).toMatchObject({ type: 'polygon' })
  })

  it('does not duplicate shape handlers when a second non-canvas consumer mounts and clears in one undo', async () => {
    useReviewStore.setState({ isDrawingMode: true, drawingTool: 'rectangle', drawingColor: '#ff0000', brushSize: 3 })
    const snapshots: Array<Record<string, unknown> | null> = []
    const unsub = subscribeDrawingChanges((data) => snapshots.push(data))

    let remoteUndo: (() => void) | null = null
    function ControlConsumer() {
      const { undo } = useDrawing()
      remoteUndo = undo
      return null
    }

    const { unmount } = render(
      <>
        <DrawingHarness />
        <ControlConsumer />
      </>,
    )

    await waitFor(() => expect(fabricMock.getCanvas()).not.toBeNull())
    const canvas = fabricMock.getCanvas()!

    await waitFor(async () => {
      await canvas.emit('mouse:down', { e: { clientX: 10, clientY: 20 } })
      expect(canvas.toJSON().objects.length).toBeGreaterThan(0)
    })

    // Only the canvas-owning instance should have created a single rectangle
    expect(canvas.toJSON().objects).toHaveLength(1)

    await canvas.emit('mouse:move', { e: { clientX: 80, clientY: 90 } })
    await canvas.emit('mouse:up', { e: { clientX: 80, clientY: 90 } })

    expect(canvas.toJSON().objects).toHaveLength(1)
    expect(snapshots).toHaveLength(1)

    // One undo from the second consumer clears the shape completely
    remoteUndo!()
    await waitFor(() => expect(canvas.toJSON().objects).toHaveLength(0))
    expect(snapshots[snapshots.length - 1]).toBeNull()

    unsub()
    unmount()
  })

  it('discards zero-size click shapes without emitting a drawing snapshot', async () => {
    useReviewStore.setState({ isDrawingMode: true, drawingTool: 'rectangle', drawingColor: '#ff0000', brushSize: 3 })
    const snapshots: Array<Record<string, unknown> | null> = []
    const unsub = subscribeDrawingChanges((data) => snapshots.push(data))
    const { unmount } = render(<DrawingHarness />)

    await waitFor(() => expect(fabricMock.getCanvas()).not.toBeNull())
    const canvas = fabricMock.getCanvas()!

    await waitFor(async () => {
      await canvas.emit('mouse:down', { e: { clientX: 50, clientY: 50 } })
      expect(canvas.toJSON().objects.length).toBeGreaterThan(0)
    })

    await canvas.emit('mouse:up', { e: { clientX: 50, clientY: 50 } })

    expect(canvas.toJSON().objects).toHaveLength(0)
    expect(snapshots).toHaveLength(0)

    unsub()
    unmount()
  })
})
