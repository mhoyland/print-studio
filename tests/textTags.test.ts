import { getTextTagValues, resolveTextTags, tagScale } from '../src/runtime/textTags'
import type { PrintGeometry } from '../src/runtime/printGeometry'

describe('{scale} value', () => {
  const measured = { scale: 499837 } as unknown as PrintGeometry
  it('prints the scale asked for when the map was drawn at it', () => {
    expect(tagScale(500000, measured, [])).toBe(500000)
  })
  it('prints the measured scale when the map could not be drawn at the scale asked for', () => {
    expect(tagScale(500000, measured, [{ kind: 'scaleAdjusted', requestedScale: 500000, actualScale: 480000 }])).toBe(499837)
    expect(tagScale(500000, measured, [{ kind: 'scaleNotSupportedIn3d' }])).toBe(499837)
  })
  it('prints the measured scale for the current map extent', () => {
    expect(tagScale(undefined, measured, [])).toBe(499837)
    expect(tagScale(undefined, null, [])).toBeNull()
  })
})

describe('text tags', () => {
  const values = getTextTagValues({ printedAt: new Date(2026, 11, 10, 16, 35), scale: 10000.4, userName: 'Jane Citizen' })

  it('formats the date and time the Australian way, and the scale as 1:N', () => {
    expect(values.date).toBe('10/12/2026')
    expect(values.time.replace(/\s/g, ' ').toLowerCase()).toBe('4:35 pm')
    expect(values.scale).toMatch(/^1:10.?000$/)
    expect(values.user).toBe('Jane Citizen')
  })

  it('replaces known tags in any letter case, and leaves everything else as typed', () => {
    expect(resolveTextTags('Printed {date} by {USER}', values)).toBe('Printed 10/12/2026 by Jane Citizen')
    expect(resolveTextTags('Ref {job} and {dat}', values)).toBe('Ref {job} and {dat}')
    expect(resolveTextTags('No tags here', values)).toBe('No tags here')
  })

  it('prints nothing for a scale that could not be measured', () => {
    const noScale = getTextTagValues({ printedAt: new Date(), scale: null, userName: '' })
    expect(resolveTextTags('Scale {scale}', noScale)).toBe('Scale ')
  })
})
