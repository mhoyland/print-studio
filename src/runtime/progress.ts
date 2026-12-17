// The steps of making a page, for the progress shown in the preview and under the Print button.
export type RenderProgress =
  // The hidden map drawing at a print scale: how many of its layers have finished.
  | { step: 'drawing'; drawn: number; total: number }
  // The map screenshot; `afterDrawing` when a hidden map had to draw first.
  | { step: 'picture'; afterDrawing: boolean }
  | { step: 'contents' }
  | { step: 'legend' }
  | { step: 'page' }
  | { step: 'file' }

export type OnRenderProgress = (progress: RenderProgress) => void

export interface ProgressView {
  text: string
  percent: number
}

// Drawing the map takes most of the time when a print scale is used, so it gets the largest share.
export function progressPercent (progress: RenderProgress): number {
  switch (progress.step) {
    case 'drawing':
      return 5 + (progress.total > 0 ? Math.round(50 * progress.drawn / progress.total) : 0)
    case 'picture':
      return progress.afterDrawing ? 60 : 15
    case 'contents':
      return 70
    case 'legend':
      return 75
    case 'page':
      return 85
    case 'file':
      return 95
  }
}

// Turns steps into text and a percentage that never goes backwards (layers are found as the map draws,
// so the number still to draw can grow).
export function createProgressReporter (describe: (progress: RenderProgress) => string, report: (view: ProgressView) => void): OnRenderProgress {
  let percent = 0
  return (progress) => {
    percent = Math.max(percent, progressPercent(progress))
    report({ text: describe(progress), percent })
  }
}

// Reports a step whose work blocks the browser, first giving it a moment to show the step.
export async function reportBlockingStep (onProgress: OnRenderProgress | undefined, progress: RenderProgress): Promise<void> {
  if (!onProgress) return
  onProgress(progress)
  await new Promise((resolve) => { setTimeout(resolve, 50) })
}
