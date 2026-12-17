// Zoom and pan for the page in the print preview (PrintPreviewDialog.tsx), kept free of React because it
// moves the image on every wheel and pointer event. `scale` is screen px per image px: 1 is "full detail"
// (every pixel of the ~300dpi page shown), and the page opens at "fit" (the whole page in view). Zooming
// keeps the point under the cursor (or the view's centre, for the buttons and keys) in place. While the
// page is smaller than the view it is kept centred; once larger, panning stops at its edges.

const MARGIN = 24
const STEP = 1.25
const MAX_SCALE = 2
const PAN_PX = 60

export interface PageViewer {
  zoomIn: () => void
  zoomOut: () => void
  fit: () => void
  fullDetail: () => void
  // Returns true when the key is one of the viewer's own and has been used.
  handleKey: (evt: KeyboardEvent) => boolean
  destroy: () => void
}

// Centres the page on an axis where it's smaller than the view; otherwise keeps it covering the view.
export function clampAxis (position: number, size: number, view: number): number {
  if (size + MARGIN * 2 <= view) return (view - size) / 2
  return Math.min(MARGIN, Math.max(view - size - MARGIN, position))
}

// `onZoom` gets the zoom as a percentage of the fitted page.
export function createPageViewer (wrap: HTMLElement, img: HTMLImageElement, onZoom: (percent: number) => void): PageViewer {
  let scale = 1
  let x = 0
  let y = 0
  let fitted = true

  const fitScale = (): number => {
    const w = img.naturalWidth || 1
    const h = img.naturalHeight || 1
    return Math.max(0.01, Math.min((wrap.clientWidth - MARGIN * 2) / w, (wrap.clientHeight - MARGIN * 2) / h))
  }
  const minScale = (): number => Math.min(fitScale() * 0.5, 1)

  const apply = (): void => {
    x = clampAxis(x, img.naturalWidth * scale, wrap.clientWidth)
    y = clampAxis(y, img.naturalHeight * scale, wrap.clientHeight)
    img.style.width = `${img.naturalWidth}px`
    img.style.height = `${img.naturalHeight}px`
    img.style.transform = `translate(${x}px, ${y}px) scale(${scale})`
    onZoom(Math.round(scale / fitScale() * 100))
  }
  const fit = (): void => {
    fitted = true
    scale = fitScale()
    apply()
  }
  // Sets the zoom so the image point under (px, py) in view coordinates stays under it.
  const zoomTo = (next: number, px = wrap.clientWidth / 2, py = wrap.clientHeight / 2): void => {
    const clamped = Math.max(minScale(), Math.min(MAX_SCALE, next))
    x = px - (px - x) * (clamped / scale)
    y = py - (py - y) * (clamped / scale)
    scale = clamped
    fitted = false
    apply()
  }
  const panBy = (dx: number, dy: number): void => {
    x += dx
    y += dy
    fitted = false
    apply()
  }
  const viewPoint = (evt: MouseEvent): { x: number, y: number } => {
    const rect = wrap.getBoundingClientRect()
    return { x: evt.clientX - rect.left, y: evt.clientY - rect.top }
  }

  const onWheel = (evt: WheelEvent): void => {
    evt.preventDefault()
    const point = viewPoint(evt)
    // Trackpad pinch arrives as a ctrl+wheel with small deltas; a mouse wheel as larger steps.
    zoomTo(scale * Math.exp(-evt.deltaY * (evt.ctrlKey ? 0.01 : 0.0015)), point.x, point.y)
  }

  let drag: { id: number, x: number, y: number } | null = null
  const onPointerDown = (evt: PointerEvent): void => {
    if (evt.button !== 0) return
    drag = { id: evt.pointerId, x: evt.clientX, y: evt.clientY }
    wrap.setPointerCapture(evt.pointerId)
    wrap.style.cursor = 'grabbing'
  }
  const onPointerMove = (evt: PointerEvent): void => {
    if (!drag || evt.pointerId !== drag.id) return
    const dx = evt.clientX - drag.x
    const dy = evt.clientY - drag.y
    drag.x = evt.clientX
    drag.y = evt.clientY
    panBy(dx, dy)
  }
  const onPointerEnd = (evt: PointerEvent): void => {
    if (!drag || evt.pointerId !== drag.id) return
    drag = null
    wrap.style.cursor = 'grab'
  }
  // Double-click zooms in on that spot; double-click again when zoomed in goes back to the whole page.
  const onDoubleClick = (evt: MouseEvent): void => {
    const point = viewPoint(evt)
    if (scale > fitScale() * 1.05) fit()
    else zoomTo(fitScale() * 3, point.x, point.y)
  }

  wrap.style.cursor = 'grab'
  wrap.addEventListener('wheel', onWheel, { passive: false })
  wrap.addEventListener('pointerdown', onPointerDown)
  wrap.addEventListener('pointermove', onPointerMove)
  wrap.addEventListener('pointerup', onPointerEnd)
  wrap.addEventListener('pointercancel', onPointerEnd)
  wrap.addEventListener('dblclick', onDoubleClick)
  img.addEventListener('load', fit)
  if (img.complete && img.naturalWidth) fit()
  const resizeObserver = new ResizeObserver(() => {
    if (!img.naturalWidth) return
    if (fitted) fit()
    else apply()
  })
  resizeObserver.observe(wrap)

  const zoomIn = (): void => { zoomTo(scale * STEP) }
  const zoomOut = (): void => { zoomTo(scale / STEP) }
  const fullDetail = (): void => { zoomTo(1) }
  const keys: { [key: string]: (() => void) | undefined } = {
    '+': zoomIn,
    '=': zoomIn,
    '-': zoomOut,
    _: zoomOut,
    0: fit,
    1: fullDetail,
    ArrowLeft: () => { panBy(PAN_PX, 0) },
    ArrowRight: () => { panBy(-PAN_PX, 0) },
    ArrowUp: () => { panBy(0, PAN_PX) },
    ArrowDown: () => { panBy(0, -PAN_PX) }
  }

  return {
    zoomIn,
    zoomOut,
    fit,
    fullDetail,
    handleKey: (evt) => {
      const action = keys[evt.key]
      if (evt.ctrlKey || evt.metaKey || evt.altKey || !action) return false
      action()
      return true
    },
    destroy: () => {
      resizeObserver.disconnect()
      wrap.removeEventListener('wheel', onWheel)
      wrap.removeEventListener('pointerdown', onPointerDown)
      wrap.removeEventListener('pointermove', onPointerMove)
      wrap.removeEventListener('pointerup', onPointerEnd)
      wrap.removeEventListener('pointercancel', onPointerEnd)
      wrap.removeEventListener('dblclick', onDoubleClick)
      img.removeEventListener('load', fit)
    }
  }
}
