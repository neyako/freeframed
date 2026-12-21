import { useReviewStore } from '@/stores/review-store'
import type { AssetResponse } from '@/types'

interface OpenedClip {
  asset: AssetResponse
  scrollTop: number
  reviewed: boolean
}

const NAME = 'open-clip'
const ARRIVAL_TIMEOUT = 700

let opened: OpenedClip | null = null
let running: ViewTransition | null = null
let arrive: (() => void) | null = null
let marked: HTMLElement[] = []

function mark(el: HTMLElement | null) {
  if (!el) return
  el.style.setProperty('view-transition-name', NAME)
  marked.push(el)
}

function findTile(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-clip="${id}"]`)
}

function findFrame(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.video-frame')
}

function findScroller(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(node).overflowY)) return node
  }
  return null
}

function play(kind: 'open' | 'close', from: HTMLElement | null, navigate: () => void) {
  const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  if (!from || calm || !document.startViewTransition) {
    navigate()
    return
  }

  mark(from)
  const root = document.documentElement
  root.dataset.clipMotion = kind

  const transition = document.startViewTransition(() => new Promise<void>((resolve) => {
    arrive = resolve
    setTimeout(resolve, ARRIVAL_TIMEOUT)
    navigate()
  }))
  running = transition

  const finish = () => {
    if (running !== transition) return
    running = null
    arrive = null
    delete root.dataset.clipMotion
    marked.forEach((el) => el.style.removeProperty('view-transition-name'))
    marked = []
  }
  transition.ready.catch(() => undefined)
  transition.finished.then(finish, finish)
}

export function openedAsset(id: string): AssetResponse | null {
  return opened?.asset.id === id ? opened.asset : null
}

export function openClip(asset: AssetResponse, navigate: () => void) {
  if (running) return

  const tile = findTile(asset.id)
  opened = { asset, scrollTop: (tile && findScroller(tile)?.scrollTop) ?? 0, reviewed: false }

  const ready = asset.latest_version?.processing_status === 'ready'
  if (ready && asset.latest_version) {
    const { setCurrentAsset, setCurrentVersion } = useReviewStore.getState()
    setCurrentAsset(asset)
    setCurrentVersion(asset.latest_version)
  }

  play('open', ready && asset.asset_type === 'video' ? tile : null, navigate)
}

export function closeClip(id: string, navigate: () => void) {
  play('close', !running && openedAsset(id) ? findFrame() : null, navigate)
}

export function reviewArrived() {
  if (opened) opened.reviewed = true
  if (!arrive) return
  mark(findFrame())
  arrive()
}

export function wallArrived() {
  if (!opened?.reviewed) return

  const tile = findTile(opened.asset.id)
  const scroller = tile && findScroller(tile)
  if (scroller) scroller.scrollTop = opened.scrollTop
  opened = null

  if (!arrive) return
  mark(tile)
  arrive()
}
