import { React, hooks } from 'jimu-core'
import { Button, Modal, ModalBody, ModalHeader, Progress } from 'jimu-ui'
import { PlusOutlined } from 'jimu-icons/outlined/editor/plus'
import { MinusOutlined } from 'jimu-icons/outlined/editor/minus'
import { paintToCanvas, prepareLayout, type RenderOptions } from './exportRenderer'
import { canvasToImageBlob } from './exportFile'
import type { CaptureWarning } from './mapCapture'
import { createPageViewer, type PageViewer } from './pageViewer'
import { createProgressReporter, reportBlockingStep, type ProgressView, type RenderProgress } from './progress'
import { getEditorKeyAction } from './layoutEditor/editorKeys'
import defaultMessages from '../translations/default'

export interface PrintPreviewDialogProps {
  isOpen: boolean
  // What to show. Each new object starts a new preview.
  options: RenderOptions | null
  describeProgress: (progress: RenderProgress) => string
  onClose: () => void
  // Capture warnings (reduced resolution, adjusted scale) for the widget to show.
  onWarnings: (warnings: CaptureWarning[]) => void
  onError: () => void
}

type PreviewState =
  | { status: 'preparing', progress: ProgressView | null }
  | { status: 'ready', imageUrl: string }
  | { status: 'failed' }

const DIALOG_CLASS = 'print-studio-preview-dialog'
const CONTENT_CLASS = 'print-studio-preview-content'
// 95% of the window, so the dimmed app stays visible around it. !important for the same reason as the
// layout editor's MODAL_STYLE (LayoutEditor.tsx).
const DIALOG_STYLE = `
  .${DIALOG_CLASS} { width: 95vw !important; max-width: 95vw !important; margin: 2.5vh auto !important; }
  .${CONTENT_CLASS} { height: 95vh !important; }
  /* The theme's dialog title is large; here the page is what matters. */
  .${CONTENT_CLASS} .modal-header { padding: 10px 16px !important; min-height: 0 !important; align-items: center !important; }
  .${CONTENT_CLASS} .modal-title { font-size: 1rem !important; line-height: 1.5 !important; font-weight: 500 !important; }
  @media (max-width: 900px) { .${CONTENT_CLASS} .print-studio-preview-hint { visibility: hidden; width: 0; white-space: nowrap; } }
`

// Preview only: shows the composed page over the app so the viewer can check it, with zoom, pan and a
// Close button. Files are made by the widget's own Print button (in the chosen format), not from here —
// one place to export keeps the widget simple. The page image is the same ~300dpi composite the PNG
// export makes.
//
// It uses Experience Builder's own dialog and buttons so it follows the app's theme. It must not become
// a new browser tab: with a print scale the map is redrawn in a hidden MapView (mapCapture.ts), and
// browsers stop drawing in a background tab, so the page would never finish.
const PrintPreviewDialog = (props: PrintPreviewDialogProps): React.ReactElement => {
  const { isOpen, options, onClose } = props
  const translate = hooks.useTranslation(defaultMessages)
  const [state, setState] = React.useState<PreviewState>({ status: 'preparing', progress: null })
  const [zoomPercent, setZoomPercent] = React.useState(100)
  const viewerRef = React.useRef<PageViewer>(null)
  const propsRef = hooks.useLatest(props)

  // Closing while still preparing just discards the result when it arrives.
  React.useEffect(() => {
    if (!isOpen || !options) return
    let cancelled = false
    let imageUrl: string | null = null
    setState({ status: 'preparing', progress: null })
    const onProgress = createProgressReporter(
      (progress) => propsRef.current.describeProgress(progress),
      (progress) => { if (!cancelled) setState({ status: 'preparing', progress }) }
    )
    const run = async (): Promise<void> => {
      try {
        const prepared = await prepareLayout({ ...options, onProgress })
        if (cancelled) return
        await reportBlockingStep(onProgress, { step: 'page' })
        const blob = await canvasToImageBlob(paintToCanvas(prepared), 'png')
        if (cancelled) return
        imageUrl = URL.createObjectURL(blob)
        setState({ status: 'ready', imageUrl })
        propsRef.current.onWarnings(prepared.captureWarnings)
      } catch (error) {
        if (cancelled) return
        console.error('Print preview failed', error)
        setState({ status: 'failed' })
        propsRef.current.onError()
      }
    }
    void run()
    return () => {
      cancelled = true
      if (imageUrl) URL.revokeObjectURL(imageUrl)
    }
  }, [isOpen, options, propsRef])

  // On <html>, one step before Experience Builder's own listener on `document`, which would apply Delete,
  // arrows and the like to the widget selected behind the dialog (see editorKeys.ts).
  React.useEffect(() => {
    if (!isOpen) return
    const root = document.documentElement
    const onKeyDown = (evt: KeyboardEvent): void => {
      if (viewerRef.current?.handleKey(evt)) {
        evt.preventDefault()
        evt.stopPropagation()
      } else if (getEditorKeyAction(evt)) {
        evt.stopPropagation()
      }
    }
    root.addEventListener('keydown', onKeyDown)
    return () => { root.removeEventListener('keydown', onKeyDown) }
  }, [isOpen])

  const pageName = options?.layout.name
  const progress = state.status === 'preparing' ? state.progress : null

  return (
    <Modal isOpen={isOpen} toggle={onClose} className={DIALOG_CLASS} contentClassName={CONTENT_CLASS}>
      <style>{DIALOG_STYLE}</style>
      <ModalHeader toggle={onClose}>
        {pageName ? translate('previewTitleOf', { name: pageName }) : translate('preview')}
      </ModalHeader>
      <ModalBody className="d-flex flex-column" style={{ padding: 0, flex: 1, minHeight: 0, overflow: 'hidden' }}>
        {state.status === 'ready' && (
          <>
            <div
              className="d-flex align-items-center"
              style={{ gap: 8, flexShrink: 0, padding: '8px 16px', fontSize: '0.8125rem', borderBottom: '1px solid var(--sys-color-divider-primary)' }}
            >
              <span className="print-studio-preview-hint" style={{ marginRight: 'auto', color: 'var(--sys-color-surface-paper-hint)' }}>{translate('previewZoomHint')}</span>
              <Button icon size="sm" type="tertiary" title={translate('previewZoomOut')} aria-label={translate('previewZoomOut')} onClick={() => { viewerRef.current?.zoomOut() }}>
                <MinusOutlined size={16} />
              </Button>
              <span style={{ minWidth: 48, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>{zoomPercent}%</span>
              <Button icon size="sm" type="tertiary" title={translate('previewZoomIn')} aria-label={translate('previewZoomIn')} onClick={() => { viewerRef.current?.zoomIn() }}>
                <PlusOutlined size={16} />
              </Button>
              <Button size="sm" type="secondary" onClick={() => { viewerRef.current?.fit() }}>{translate('previewFitPage')}</Button>
              <Button size="sm" type="secondary" onClick={() => { viewerRef.current?.fullDetail() }}>{translate('previewFullDetail')}</Button>
            </div>
            <PreviewPage imageUrl={state.imageUrl} name={pageName || translate('preview')} viewerRef={viewerRef} onZoom={setZoomPercent} />
          </>
        )}
        {state.status === 'preparing' && (
          <div className="d-flex flex-column align-items-center justify-content-center" style={{ flex: 1, gap: 12, padding: 24 }}>
            <strong>{translate('preparingPreviewTitle')}</strong>
            <div style={{ width: 'min(360px, 80%)' }}>
              <Progress type="linear" value={progress?.percent ?? 0} thickness={4} />
            </div>
            <div role="status" aria-live="polite" style={{ minHeight: '1.5em' }}>{progress?.text}</div>
          </div>
        )}
        {state.status === 'failed' && (
          <div role="alert" className="d-flex flex-column align-items-center justify-content-center" style={{ flex: 1, gap: 12, padding: 24, textAlign: 'center' }}>
            <strong>{translate('printPreviewFailedTitle')}</strong>
            <div>{translate('printPreviewFailedBody')}</div>
          </div>
        )}
      </ModalBody>
    </Modal>
  )
}

interface PreviewPageProps {
  imageUrl: string
  name: string
  viewerRef: React.MutableRefObject<PageViewer | null>
  onZoom: (percent: number) => void
}

const PreviewPage = ({ imageUrl, name, viewerRef, onZoom }: PreviewPageProps): React.ReactElement => {
  const wrapRef = React.useRef<HTMLDivElement>(null)
  const imgRef = React.useRef<HTMLImageElement>(null)

  React.useEffect(() => {
    const viewer = createPageViewer(wrapRef.current, imgRef.current, onZoom)
    viewerRef.current = viewer
    return () => {
      viewer.destroy()
      viewerRef.current = null
    }
  }, [imageUrl, viewerRef, onZoom])

  return (
    // The grey matches the layout editor's canvas, so a white page stands out in any theme.
    <div
      ref={wrapRef}
      style={{ flex: 1, minHeight: 0, position: 'relative', overflow: 'hidden', touchAction: 'none', userSelect: 'none', backgroundColor: '#e8e8e8' }}
    >
      <img
        ref={imgRef}
        src={imageUrl}
        alt={name}
        draggable={false}
        style={{ position: 'absolute', left: 0, top: 0, maxWidth: 'none', transformOrigin: '0 0', background: '#ffffff', boxShadow: '0 2px 12px rgba(0, 0, 0, 0.25)' }}
      />
    </div>
  )
}

export default PrintPreviewDialog
