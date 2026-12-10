import { formatScale } from './printScale'

// Dynamic text tags: typed into any text element (in the layout editor, or into a runtime-editable
// text box when printing) and replaced in the preview, the PNG/JPG and the PDF. The layout editor's
// own canvas shows them as typed, so it stays clear which text is dynamic.
//
// Kept deliberately small. Tags are matched case-insensitively ({Date} works too); anything else in
// braces is left exactly as typed, so a mistyped tag shows up on the page instead of vanishing.
export const TEXT_TAGS = ['date', 'time', 'scale', 'user'] as const
export type TextTag = typeof TEXT_TAGS[number]
export type TextTagValues = { [tag in TextTag]: string }

export interface TextTagSources {
  printedAt: Date
  // The printed map's true scale denominator (printGeometry.scale), or null when there's no map frame
  // or it couldn't be measured — {scale} then prints nothing.
  scale: number | null
  // The signed-in user's full name (or username); empty for an anonymous viewer.
  userName: string
}

// Dates and times are written the Australian way (10/12/2026, 4:35 pm) whatever the browser's own
// language setting, so a browser left on US English doesn't print 12/10/2026.
const DATE_FORMAT = new Intl.DateTimeFormat('en-AU', { day: '2-digit', month: '2-digit', year: 'numeric' })
const TIME_FORMAT = new Intl.DateTimeFormat('en-AU', { hour: 'numeric', minute: '2-digit', hour12: true })

export function getTextTagValues (sources: TextTagSources): TextTagValues {
  return {
    date: DATE_FORMAT.format(sources.printedAt),
    time: TIME_FORMAT.format(sources.printedAt),
    scale: sources.scale && sources.scale > 0 ? formatScale(sources.scale) : '',
    user: sources.userName ?? ''
  }
}

const TAG_PATTERN = new RegExp(`\\{(${TEXT_TAGS.join('|')})\\}`, 'gi')

export function resolveTextTags (text: string, values: TextTagValues): string {
  if (!text || !text.includes('{')) return text
  return text.replace(TAG_PATTERN, (_match: string, tag: string) => values[tag.toLowerCase() as TextTag] ?? '')
}
