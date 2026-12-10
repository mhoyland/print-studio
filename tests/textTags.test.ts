import { getTextTagValues, resolveTextTags } from '../src/runtime/textTags'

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
