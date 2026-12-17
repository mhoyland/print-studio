import { React } from 'jimu-core'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { withStoreThemeIntlRender, mockTheme } from 'jimu-for-test'
import PrintPreviewDialog from '../src/runtime/PrintPreviewDialog'
import { clampAxis } from '../src/runtime/pageViewer'
import { prepareLayout } from '../src/runtime/exportRenderer'
import messages from '../src/translations/default'

jest.mock('../src/runtime/exportRenderer', () => ({ prepareLayout: jest.fn(), paintToCanvas: jest.fn(() => ({})) }))
jest.mock('../src/runtime/exportFile', () => ({ canvasToImageBlob: jest.fn(async () => await Promise.resolve(new Blob(['x']))) }))

const prepareMock = prepareLayout as jest.Mock
const render = withStoreThemeIntlRender(true, mockTheme as any, 'en', messages)
const options: any = { layout: { name: 'Site plan', pageSize: 'a4', orientation: 'landscape', elements: [] } }

const open = () => {
  const handlers = { onClose: jest.fn(), onWarnings: jest.fn(), onError: jest.fn() }
  const dialog = (isOpen: boolean) => (
    <PrintPreviewDialog isOpen={isOpen} options={options} describeProgress={(p) => p.step === 'drawing' ? `${p.drawn} of ${p.total}` : p.step} {...handlers} />
  )
  const { rerender } = render(dialog(true))
  return { ...handlers, close: () => { rerender(dialog(false)) } }
}

beforeAll(() => {
  // Set by the app's page in a browser; jimu-ui's dialog reads it.
  const globals = globalThis as any
  globals.jimuUA = { browser: { name: 'Chrome' }, os: {} }
  globals.ResizeObserver = class { observe = jest.fn(); unobserve = jest.fn(); disconnect = jest.fn() }
  URL.createObjectURL = jest.fn(() => 'blob:page')
  URL.revokeObjectURL = jest.fn()
})
beforeEach(() => { jest.clearAllMocks() })

describe('print preview dialog', () => {
  it('follows the steps, then shows the page and passes on warnings', async () => {
    let finish: (value: unknown) => void
    prepareMock.mockImplementation(async (opts) => {
      opts.onProgress({ step: 'drawing', drawn: 5, total: 12 })
      return await new Promise((resolve) => { finish = resolve })
    })
    const { onWarnings, close } = open()
    expect(await screen.findByText('5 of 12')).toBeTruthy()
    expect(screen.getByText('Preview: Site plan')).toBeTruthy()

    const warnings = [{ kind: 'scaleNotSupportedIn3d' }]
    await act(async () => { finish({ captureWarnings: warnings }); await Promise.resolve() })
    const page = await screen.findByAltText('Site plan')
    expect(page.getAttribute('src')).toBe('blob:page')
    expect(onWarnings).toHaveBeenCalledWith(warnings)

    close()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:page')
  })

  it('says so when the page cannot be made', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    prepareMock.mockRejectedValue(new Error('no map'))
    const { onError } = open()
    expect(await screen.findByText('Print preview failed')).toBeTruthy()
    expect(onError).toHaveBeenCalled()
  })

  it('drops the result when closed while preparing', async () => {
    let finish: (value: unknown) => void
    prepareMock.mockImplementation(async () => await new Promise((resolve) => { finish = resolve }))
    const { onWarnings, close } = open()
    close()
    await act(async () => { finish({ captureWarnings: [] }); await Promise.resolve() })
    expect(onWarnings).not.toHaveBeenCalled()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })

  it('keeps Delete and arrow keys from reaching Experience Builder, and closes on Escape', async () => {
    prepareMock.mockResolvedValue({ captureWarnings: [] })
    const { onClose } = open()
    const page = await screen.findByAltText('Site plan')
    const onDocumentKey = jest.fn()
    document.addEventListener('keydown', onDocumentKey)
    fireEvent.keyDown(page, { key: 'Delete' })
    fireEvent.keyDown(page, { key: 'ArrowLeft' })
    document.removeEventListener('keydown', onDocumentKey)
    expect(onDocumentKey).not.toHaveBeenCalled()
    fireEvent.keyDown(page, { key: 'Escape', code: 'Escape', keyCode: 27 })
    fireEvent.keyUp(page, { key: 'Escape', code: 'Escape', keyCode: 27 })
    await waitFor(() => { expect(onClose).toHaveBeenCalled() })
  })
})

describe('clampAxis', () => {
  it('centres a small page and stops a large one at its edges', () => {
    expect(clampAxis(999, 100, 500)).toBe(200)
    expect(clampAxis(999, 1000, 500)).toBe(24)
    expect(clampAxis(-9999, 1000, 500)).toBe(-524)
  })
})
