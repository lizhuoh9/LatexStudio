/** The toolbar's own margin above it (8px) and the space the page keeps below it, as in --pdf-toolbar-space in glass-style.css. */
const AROUND = 14

/** The PDF starts below the toolbar floating over it. A very narrow column can wrap that toolbar, so the space follows its height. */
export function followPdfToolbar(toolbar: HTMLElement, panel: HTMLElement): () => void {
  if (typeof ResizeObserver === 'undefined') return () => undefined
  const observer = new ResizeObserver(() => {
    // Zero while the PDF or the whole editor is hidden: keep the last real height.
    if (toolbar.offsetHeight > 0) panel.style.setProperty('--pdf-toolbar-space', `${toolbar.offsetHeight + AROUND}px`)
  })
  observer.observe(toolbar)
  return () => observer.disconnect()
}
