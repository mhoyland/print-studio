import { EDITOR_CONTENT_CLASS, getEditorKeyAction, nudgePosition, type EditorKeyAction } from '../src/runtime/layoutEditor/editorKeys'

// Dispatches a real key event from an element in `html` and returns the editor's answer to it.
function press (key: string, init: KeyboardEventInit = {}, html = '<div id="t"></div>', dialogClass = EDITOR_CONTENT_CLASS): EditorKeyAction | null {
  document.body.innerHTML = `<div class="modal-content ${dialogClass}">${html}</div>`
  let action: EditorKeyAction | null = null
  const listener = (evt: KeyboardEvent): void => { action = getEditorKeyAction(evt) }
  document.documentElement.addEventListener('keydown', listener)
  document.getElementById('t').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
  document.documentElement.removeEventListener('keydown', listener)
  return action
}

describe('getEditorKeyAction', () => {
  it('deletes on Delete and Backspace', () => {
    expect(press('Delete')).toEqual({ type: 'delete' })
    expect(press('Backspace')).toEqual({ type: 'delete' })
    expect(press('Delete', {}, '<button id="t"></button>')).toEqual({ type: 'delete' })
  })

  it('leaves text fields alone', () => {
    for (const html of ['<input id="t">', '<textarea id="t"></textarea>', '<select id="t"></select>', '<div contenteditable="true"><b id="t"></b></div>']) {
      expect(press('Backspace', {}, html)).toBeNull()
      expect(press('z', { ctrlKey: true }, html)).toBeNull()
      expect(press('ArrowLeft', {}, html)).toBeNull()
    }
  })

  it('undoes, redoes and nudges', () => {
    expect(press('z', { ctrlKey: true })).toEqual({ type: 'undo' })
    expect(press('Z', { ctrlKey: true, shiftKey: true })).toEqual({ type: 'redo' })
    expect(press('y', { ctrlKey: true })).toEqual({ type: 'redo' })
    expect(press('ArrowUp')).toEqual({ type: 'nudge', dx: 0, dy: -1 })
    expect(press('ArrowRight', { shiftKey: true })).toEqual({ type: 'nudge', dx: 10, dy: 0 })
  })

  it('only blocks copy and paste, keys a menu uses, and keys from a dialog on top', () => {
    expect(press('c', { ctrlKey: true })).toEqual({ type: 'block' })
    expect(press('v', { ctrlKey: true })).toEqual({ type: 'block' })
    expect(press('ArrowDown', {}, '<div role="listbox"><div role="option" id="t"></div></div>')).toEqual({ type: 'block' })
    expect(press('Delete', {}, '<div id="t"></div>', 'portal-picker')).toEqual({ type: 'block' })
  })

  it('lets every other key through', () => {
    for (const key of ['Escape', 'Tab', 'Enter', ' ', 'a']) expect(press(key)).toBeNull()
    expect(press('s', { ctrlKey: true })).toBeNull()
  })
})

describe('nudgePosition', () => {
  const page = { w: 100, h: 200 }
  it('moves, stops at the page edges, and never moves the opposite way', () => {
    expect(nudgePosition({ x: 10, y: 10, w: 20, h: 20 }, 1, 0, page)).toEqual({ x: 11, y: 10 })
    expect(nudgePosition({ x: 75, y: 5, w: 20, h: 20 }, 10, 0, page)).toEqual({ x: 80, y: 5 })
    expect(nudgePosition({ x: 75, y: 5, w: 20, h: 20 }, 0, -10, page)).toEqual({ x: 75, y: 0 })
    expect(nudgePosition({ x: 95, y: 5, w: 20, h: 20 }, 10, 0, page)).toEqual({ x: 95, y: 5 })
  })
})
