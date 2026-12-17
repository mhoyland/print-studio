// Keyboard shortcuts of the layout editor, kept free of React so they can be unit tested.
//
// Experience Builder listens for keys on `document` and applies them to whatever is selected on the
// app canvas, which while this editor is open is the Print Studio widget behind it: Delete removed the
// whole widget, arrows nudged it, Ctrl+Z also undid an app change. LayoutEditor therefore stops every
// key in this list one step before `document`, whether or not the editor has a use for it.

// The editor's content card; also how a key from a dialog opened on top of it is told apart.
export const EDITOR_CONTENT_CLASS = 'print-export-layout-editor-content'

const NUDGE_PX = 1
const NUDGE_LARGE_PX = 10

export type EditorKeyAction =
  | { type: 'delete' }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'nudge', dx: number, dy: number }
  // Nothing to do, but the key must still not reach Experience Builder.
  | { type: 'block' }

const ARROWS: { [key: string]: [number, number] } = {
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0]
}

// Returns null for a key that should carry on as normal (typing, Escape, Tab, Ctrl+S to save the app).
export function getEditorKeyAction (evt: KeyboardEvent): EditorKeyAction | null {
  const target = evt.target instanceof Element ? evt.target : null
  // Experience Builder ignores keys typed in these itself, and the browser's own editing (including
  // its undo) has to keep working.
  if (target?.closest('input, textarea, select, [contenteditable="true"]')) return null

  const action = matchKey(evt)
  if (!action) return null
  // A control that already used the key (a menu, a color picker), or a dialog on top of the editor.
  if (evt.defaultPrevented || isInOtherDialog(target)) return { type: 'block' }
  // Arrows inside a menu or list move through its options rather than the selected element.
  if (action.type === 'nudge' && target?.closest('[role="listbox"], [role="menu"], [role="combobox"], [role="slider"], [role="radiogroup"], [aria-haspopup]')) {
    return { type: 'block' }
  }
  return action
}

function matchKey (evt: KeyboardEvent): EditorKeyAction | null {
  const key = evt.key.toLowerCase()
  if (evt.ctrlKey || evt.metaKey) {
    if (key === 'z') return { type: evt.shiftKey ? 'redo' : 'undo' }
    if (key === 'y') return { type: 'redo' }
    // Experience Builder would copy the widget, or paste a second one into the app.
    if (key === 'c' || key === 'v') return { type: 'block' }
  }
  const hasModifier = evt.ctrlKey || evt.metaKey || evt.altKey
  if (evt.key === 'Delete' || evt.key === 'Backspace') return { type: hasModifier ? 'block' : 'delete' }
  const arrow = ARROWS[evt.key]
  if (arrow) {
    if (hasModifier) return { type: 'block' }
    const step = evt.shiftKey ? NUDGE_LARGE_PX : NUDGE_PX
    return { type: 'nudge', dx: arrow[0] * step, dy: arrow[1] * step }
  }
  return null
}

function isInOtherDialog (target: Element | null): boolean {
  const content = target?.closest('.modal-content')
  return !!content && !content.classList.contains(EDITOR_CONTENT_CLASS)
}

// Moves a box, stopping at the page edges as dragging does. A box already past an edge (a page size
// change can leave one there) is never pushed the opposite way to the arrow pressed.
export function nudgePosition (
  box: { x: number, y: number, w: number, h: number },
  dx: number,
  dy: number,
  page: { w: number, h: number }
): { x: number, y: number } {
  return { x: nudgeAxis(box.x, dx, page.w - box.w), y: nudgeAxis(box.y, dy, page.h - box.h) }
}

function nudgeAxis (position: number, delta: number, max: number): number {
  if (delta > 0) return Math.max(position, Math.min(position + delta, max))
  if (delta < 0) return Math.min(position, Math.max(position + delta, 0))
  return position
}
