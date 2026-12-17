import { createProgressReporter, progressPercent, type ProgressView, type RenderProgress } from '../src/runtime/progress'

describe('progress', () => {
  it('moves forward through the steps of a print-scale page', () => {
    const steps: RenderProgress[] = [
      { step: 'drawing', drawn: 0, total: 0 },
      { step: 'drawing', drawn: 1, total: 4 },
      { step: 'drawing', drawn: 4, total: 4 },
      { step: 'picture', afterDrawing: true },
      { step: 'contents' },
      { step: 'legend' },
      { step: 'page' },
      { step: 'file' }
    ]
    const percents = steps.map(progressPercent)
    expect(percents).toEqual([...percents].sort((a, b) => a - b))
    expect(new Set(percents).size).toBe(steps.length)
    expect(Math.max(...percents)).toBeLessThan(100)
  })

  it('never goes backwards when more layers are found while drawing', () => {
    const seen: ProgressView[] = []
    const report = createProgressReporter((p) => p.step === 'drawing' ? `${p.drawn} of ${p.total}` : p.step, (view) => { seen.push(view) })
    report({ step: 'drawing', drawn: 2, total: 2 })
    report({ step: 'drawing', drawn: 2, total: 8 })
    expect(seen.map((view) => view.text)).toEqual(['2 of 2', '2 of 8'])
    expect(seen[1].percent).toBe(seen[0].percent)
  })
})
