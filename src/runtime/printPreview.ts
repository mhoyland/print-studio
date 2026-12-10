import type { Layout } from '../config'
import { paintToCanvas, prepareLayout, type RenderOptions } from './exportRenderer'
import type { CaptureWarning } from './mapCapture'

// The generated preview document runs in its own frame, entirely outside the React/ExB tree (see
// openPrintPreview below), so it can't call hooks.useTranslation itself — the caller (widget.tsx)
// translates these labels and passes the finished strings in instead.
export interface PrintPreviewLabels {
  preparingPreviewTitle: string
  preparingPreviewBody: string
  printPreviewFailedTitle: string
  printPreviewFailedBody: string
  close: string
  zoomIn: string
  zoomOut: string
  fitPage: string
  fullDetail: string
  zoomHint: string
}

// Preview only: shows the composed page in a full-window overlay over the app so the viewer can check
// it, with zoom, pan and a Close button. Files are made by the widget's own Export button (in the chosen
// Format), not from here — one place to export keeps the widget simple. The page image is the same
// ~300dpi composite the PNG export makes.
//
// Why an overlay and not a new tab: with a print scale ("Current map scale" / "Set map scale") the map
// is redrawn in a hidden MapView (mapCapture.ts), and browsers stop drawing in a background tab. A tab
// has to be opened before any await (pop-up blockers), which put the app's tab in the background, so
// the off-screen map never finished and the preview failed. The overlay keeps the app's tab in front.
//
// The preview document keeps @page print styles sized to the physical page, harmless in the frame.
const CSS_PAGE_SIZE: { [size in Layout['pageSize']]: string } = {
  letter: 'letter',
  // "Tabloid" and "ledger" are the same physical 11×17in page, named for portrait vs landscape use —
  // but only "ledger" is an actual CSS @page size keyword ("tabloid" isn't recognized at all). The
  // explicit `${orientation}` keyword appended below still controls the final portrait/landscape
  // result regardless, so this doesn't depend on ledger's own "landscape by default" convention.
  tabloid: 'ledger',
  a4: 'A4',
  a3: 'A3'
}

// The message the preview frame posts to ask the overlay to close (its Close button, or Escape).
const CLOSE_MESSAGE = 'print-studio-preview-close'
const OVERLAY_ID = 'print-studio-preview-overlay'

// Shows the overlay at once with a "Preparing preview…" page, then swaps in the finished page.
// Resolves with any capture warnings (reduced resolution, adjusted scale) for the widget to show.
export async function openPrintPreview (options: RenderOptions & { labels: PrintPreviewLabels }): Promise<CaptureWarning[]> {
  const overlay = createOverlay(options.labels)
  overlay.show(buildLoadingHtml(options.labels))

  try {
    const prepared = await prepareLayout(options)
    const dataUrl = paintToCanvas(prepared).toDataURL('image/png')
    if (overlay.isOpen()) overlay.show(buildPreviewHtml(options.layout, dataUrl, options.labels))
    return prepared.captureWarnings
  } catch (error) {
    if (overlay.isOpen()) overlay.show(buildErrorHtml(options.labels))
    throw error
  }
}

// A fixed, full-window layer over the app holding a sandboxed frame (scripts only: it can't reach the
// app, and only talks back by posting CLOSE_MESSAGE). Closing it while still preparing just discards
// the result when it arrives.
function createOverlay (labels: PrintPreviewLabels): { show: (html: string) => void, isOpen: () => boolean } {
  document.getElementById(OVERLAY_ID)?.remove()
  const previouslyFocused = document.activeElement as HTMLElement | null

  const overlay = document.createElement('div')
  overlay.id = OVERLAY_ID
  overlay.setAttribute('role', 'dialog')
  overlay.setAttribute('aria-modal', 'true')
  overlay.setAttribute('aria-label', labels.preparingPreviewTitle)
  Object.assign(overlay.style, {
    position: 'fixed', inset: '0', zIndex: '2147483000', background: '#cccccc', display: 'flex'
  })
  const frame = document.createElement('iframe')
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.setAttribute('title', labels.preparingPreviewTitle)
  Object.assign(frame.style, { flex: '1', width: '100%', height: '100%', border: '0', display: 'block' })
  overlay.appendChild(frame)
  document.body.appendChild(overlay)

  let open = true
  const close = (): void => {
    if (!open) return
    open = false
    window.removeEventListener('message', onMessage)
    window.removeEventListener('keydown', onKeyDown, true)
    overlay.remove()
    previouslyFocused?.focus?.()
  }
  const onMessage = (event: MessageEvent): void => {
    if (event.source === frame.contentWindow && event.data === CLOSE_MESSAGE) close()
  }
  // Escape while focus is still in the app (before the frame has taken it).
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') { event.preventDefault(); close() }
  }
  window.addEventListener('message', onMessage)
  window.addEventListener('keydown', onKeyDown, true)

  return {
    show: (html: string) => {
      frame.srcdoc = html
      frame.addEventListener('load', () => { frame.contentWindow?.focus() }, { once: true })
    },
    isOpen: () => open
  }
}

function buildLoadingHtml (labels: PrintPreviewLabels): string {
  return baseHtml(labels.preparingPreviewTitle, `<p>${escapeHtml(labels.preparingPreviewBody)}</p>`, labels)
}

function buildErrorHtml (labels: PrintPreviewLabels): string {
  return baseHtml(labels.printPreviewFailedTitle, `<p>${escapeHtml(labels.printPreviewFailedBody)}</p>`, labels)
}

// The loading and error pages: a message, and the same Close button (and Escape) as the preview.
function baseHtml (title: string, bodyHtml: string, labels: PrintPreviewLabels): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>
  html, body { margin: 0; height: 100%; background: #cccccc; font-family: sans-serif; color: #333; }
  .toolbar { display: flex; justify-content: flex-end; padding: 10px 16px; background: #2b2b2b; }
  .toolbar button { padding: 6px 14px; border-radius: 4px; border: none; cursor: pointer; font-size: 13px; color: #fff; background: #555; }
  .message { padding: 24px; font-size: 15px; }
</style>
</head><body>
  <div class="toolbar"><button id="closeButton" type="button">${escapeHtml(labels.close)}</button></div>
  <div class="message">${bodyHtml}</div>
  <script>${closeScript()}</script>
</body></html>`
}

function closeScript (): string {
  return `
(function () {
  function closePreview () { parent.postMessage('${CLOSE_MESSAGE}', '*') }
  document.getElementById('closeButton').addEventListener('click', closePreview)
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { e.preventDefault(); closePreview() } })
})()`
}

function buildPreviewHtml (layout: Layout, imageDataUrl: string, labels: PrintPreviewLabels): string {
  const pageSize = CSS_PAGE_SIZE[layout.pageSize] ?? CSS_PAGE_SIZE.letter
  const orientation = layout.orientation === 'landscape' ? 'landscape' : 'portrait'
  const title = escapeHtml(layout.name || 'Preview')

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>${title}</title>
<style>
  @page { size: ${pageSize} ${orientation}; margin: 0; }
  html, body { margin: 0; padding: 0; background: #cccccc; height: 100%; }
  body { display: flex; flex-direction: column; min-height: 100vh; box-sizing: border-box; }
  .toolbar {
    position: sticky; top: 0; z-index: 1; flex-shrink: 0;
    display: flex; justify-content: flex-end; align-items: center; gap: 6px;
    padding: 10px 16px; background: #2b2b2b; color: #ddd;
    font-family: sans-serif; font-size: 13px;
  }
  .toolbar button {
    padding: 6px 14px; border-radius: 4px; border: none; cursor: pointer;
    font-size: 13px; color: #fff; background: #555;
  }
  .toolbar button:hover { background: #666; }
  .toolbar .icon { padding: 6px 10px; min-width: 32px; font-weight: bold; }
  .toolbar .hint { margin-right: auto; color: #aaa; }
  .toolbar .zoom-level { min-width: 48px; text-align: center; font-variant-numeric: tabular-nums; }
  .toolbar .spacer { width: 12px; }
  /* The page is positioned and scaled by the script below: it opens fitted to the tab, then the wheel,
     a drag, double-click, the toolbar or the keyboard zoom and pan it. */
  .page-wrap {
    flex: 1; min-height: 0; overflow: hidden; position: relative;
    cursor: grab; touch-action: none; user-select: none;
  }
  .page-wrap.dragging { cursor: grabbing; }
  img {
    position: absolute; left: 0; top: 0; transform-origin: 0 0;
    box-shadow: 0 0 0 1px rgba(0,0,0,0.2), 0 2px 12px rgba(0,0,0,0.25); background: #fff; display: block;
    max-width: none; -webkit-user-drag: none;
  }
  @media print {
    .toolbar { display: none; }
    html, body { background: #fff; height: auto; }
    body { display: block; }
    .page-wrap { flex: none; overflow: visible; display: block; position: static; }
    img { position: static; transform: none !important; width: 100% !important; height: auto !important; box-shadow: none; }
  }
</style>
</head>
<body>
  <div class="toolbar">
    <span class="hint">${escapeHtml(labels.zoomHint)}</span>
    <button id="zoomOut" class="icon" type="button" title="${escapeHtml(labels.zoomOut)}" aria-label="${escapeHtml(labels.zoomOut)}">&minus;</button>
    <span id="zoomLevel" class="zoom-level"></span>
    <button id="zoomIn" class="icon" type="button" title="${escapeHtml(labels.zoomIn)}" aria-label="${escapeHtml(labels.zoomIn)}">+</button>
    <button id="fitPage" type="button">${escapeHtml(labels.fitPage)}</button>
    <button id="fullDetail" type="button">${escapeHtml(labels.fullDetail)}</button>
    <span class="spacer"></span>
    <button id="closeButton" type="button">${escapeHtml(labels.close)}</button>
  </div>
  <div class="page-wrap" id="pageWrap">
    <img id="page" src="${imageDataUrl}" alt="${title}" draggable="false">
  </div>
  <script>${VIEWER_SCRIPT}</script>
  <script>${closeScript()}</script>
</body>
</html>`
}

// Zoom and pan for the preview tab. `scale` is screen px per image px: 1 is "full detail" (every pixel of
// the ~300dpi page shown), and the page opens at "fit" (the whole page in view). Zooming keeps the point
// under the cursor (or the view's centre, for the buttons and keys) in place. While the page is smaller
// than the view it is kept centred; once larger, panning stops at its edges.
const VIEWER_SCRIPT = `
(function () {
  var wrap = document.getElementById('pageWrap')
  var img = document.getElementById('page')
  var levelLabel = document.getElementById('zoomLevel')
  var MARGIN = 24
  var STEP = 1.25
  var MAX_SCALE = 2
  var scale = 1, x = 0, y = 0, fitted = true

  function fitScale () {
    var w = img.naturalWidth || 1, h = img.naturalHeight || 1
    return Math.max(0.01, Math.min((wrap.clientWidth - MARGIN * 2) / w, (wrap.clientHeight - MARGIN * 2) / h))
  }
  function minScale () { return Math.min(fitScale() * 0.5, 1) }

  // Centres the page on an axis where it's smaller than the view; otherwise keeps it covering the view.
  function clampAxis (pos, size, view) {
    if (size + MARGIN * 2 <= view) return (view - size) / 2
    return Math.min(MARGIN, Math.max(view - size - MARGIN, pos))
  }
  function apply () {
    var w = img.naturalWidth * scale, h = img.naturalHeight * scale
    x = clampAxis(x, w, wrap.clientWidth)
    y = clampAxis(y, h, wrap.clientHeight)
    img.style.width = img.naturalWidth + 'px'
    img.style.height = img.naturalHeight + 'px'
    img.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')'
    levelLabel.textContent = Math.round(scale / fitScale() * 100) + '%'
  }
  function fit () {
    fitted = true
    scale = fitScale()
    x = (wrap.clientWidth - img.naturalWidth * scale) / 2
    y = (wrap.clientHeight - img.naturalHeight * scale) / 2
    apply()
  }
  // Sets the zoom so the image point under (px, py) in view coordinates stays under it.
  function zoomTo (next, px, py) {
    next = Math.max(minScale(), Math.min(MAX_SCALE, next))
    if (px === undefined) { px = wrap.clientWidth / 2; py = wrap.clientHeight / 2 }
    x = px - (px - x) * (next / scale)
    y = py - (py - y) * (next / scale)
    scale = next
    fitted = false
    apply()
  }
  function viewPoint (e) {
    var r = wrap.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  wrap.addEventListener('wheel', function (e) {
    e.preventDefault()
    var p = viewPoint(e)
    // Trackpad pinch arrives as a ctrl+wheel with small deltas; a mouse wheel as larger steps.
    var factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015))
    zoomTo(scale * factor, p.x, p.y)
  }, { passive: false })

  var drag = null
  wrap.addEventListener('pointerdown', function (e) {
    if (e.button !== 0) return
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY }
    wrap.setPointerCapture(e.pointerId)
    wrap.classList.add('dragging')
  })
  wrap.addEventListener('pointermove', function (e) {
    if (!drag || e.pointerId !== drag.id) return
    x += e.clientX - drag.x
    y += e.clientY - drag.y
    drag.x = e.clientX
    drag.y = e.clientY
    fitted = false
    apply()
  })
  function endDrag (e) {
    if (!drag || e.pointerId !== drag.id) return
    drag = null
    wrap.classList.remove('dragging')
  }
  wrap.addEventListener('pointerup', endDrag)
  wrap.addEventListener('pointercancel', endDrag)

  // Double-click zooms in on that spot; double-click again when zoomed in goes back to the whole page.
  wrap.addEventListener('dblclick', function (e) {
    var p = viewPoint(e)
    if (scale > fitScale() * 1.05) fit()
    else zoomTo(Math.min(MAX_SCALE, fitScale() * 3), p.x, p.y)
  })

  document.getElementById('zoomIn').addEventListener('click', function () { zoomTo(scale * STEP) })
  document.getElementById('zoomOut').addEventListener('click', function () { zoomTo(scale / STEP) })
  document.getElementById('fitPage').addEventListener('click', fit)
  document.getElementById('fullDetail').addEventListener('click', function () { zoomTo(1) })

  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    var pan = 60
    if (e.key === '+' || e.key === '=') zoomTo(scale * STEP)
    else if (e.key === '-' || e.key === '_') zoomTo(scale / STEP)
    else if (e.key === '0') fit()
    else if (e.key === '1') zoomTo(1)
    else if (e.key === 'ArrowLeft') { x += pan; fitted = false; apply() }
    else if (e.key === 'ArrowRight') { x -= pan; fitted = false; apply() }
    else if (e.key === 'ArrowUp') { y += pan; fitted = false; apply() }
    else if (e.key === 'ArrowDown') { y -= pan; fitted = false; apply() }
    else return
    e.preventDefault()
  })

  window.addEventListener('resize', function () { if (fitted) fit(); else apply() })
  if (img.complete && img.naturalWidth) fit()
  else img.addEventListener('load', fit)
})()
`

function escapeHtml (value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}
