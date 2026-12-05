/** Keeps a drag selection in the PDF's invisible text where the pointer has been.
 * The selectable text is a set of absolutely placed spans with nothing between them. Without help, moving the
 * pointer off a span (the margin beside a line, the gap between two columns, below the last line) makes the
 * browser extend the selection to the end of the page's text, so a few words become half a page.
 * The remedy is the PDF.js viewer's: every page's text gets a cover the browser will not select
 * (`.endOfContent`), and while a selection touches the page (`.selecting`) the stylesheet stretches the cover
 * under all of its text. A pointer that is off the text is then over the cover, and the selection stays at the
 * last text it reached. The viewer's extra element-moving step is for Chromium before 148 and is left out:
 * this app ships its own, newer Chromium.
 */
const LAYER = '.textLayer', SELECTING = 'selecting', COVER = 'endOfContent'
/** On <body> for as long as a press that began in PDF text is held: the stylesheet then keeps everything outside
 * the PDF text out of the selection, so a drag that strays onto a toolbar or a button changes nothing.
 */
const DRAGGING = 'pdf-text-selecting'

export interface SelectionPages { querySelectorAll(selector: string): Iterable<Element>; contains(node: Node | null): boolean }
export type SelectionDocument = Pick<Document, 'addEventListener' | 'removeEventListener' | 'getSelection' | 'createElement'> & { readonly body: Pick<HTMLElement, 'classList'> }
type SelectionWindow = Pick<Window, 'addEventListener' | 'removeEventListener'>

export class PdfTextSelection {
  private pointerDown = false
  private readonly cleanups: (() => void)[] = []

  constructor(private readonly pages: SelectionPages, private readonly doc: SelectionDocument, view: SelectionWindow) {
    this.listen(doc, 'pointerdown', event => this.pressed(event))
    this.listen(doc, 'pointerup', () => this.lifted())
    // A press can end without a pointerup: the browser takes it over for a pan (touch, pen), for dragging the
    // selected text away, or for a context menu. Each of these ends the drag selection just the same.
    for (const type of ['pointercancel', 'dragstart', 'contextmenu']) this.listen(doc, type, () => this.lifted())
    this.listen(doc, 'keyup', () => { if (!this.pointerDown) this.release() })
    this.listen(doc, 'selectionchange', () => this.changed())
    this.listen(view, 'blur', () => this.lifted())
  }

  /** Adds the cover to one page's text; call once its spans are in place. */
  cover(layer: HTMLElement): void {
    const cover = this.doc.createElement('div')
    cover.className = COVER
    layer.append(cover)
  }

  dispose(): void {
    for (const cleanup of this.cleanups.splice(0)) cleanup()
    this.lifted()
  }

  private listen(target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>, type: string, handler: (event: Event) => void): void {
    target.addEventListener(type, handler)
    this.cleanups.push(() => target.removeEventListener(type, handler))
  }

  /** Covered from the first moment of a press, before the selection has changed at all. */
  private pressed(event: Event): void {
    this.pointerDown = true
    const target = event.target as Partial<Element> | null
    const layer = typeof target?.closest === 'function' ? target.closest(LAYER) : null
    if (!layer || !this.pages.contains(layer)) return
    layer.classList.add(SELECTING)
    this.doc.body.classList.add(DRAGGING)
  }

  private lifted(): void {
    this.pointerDown = false
    this.doc.body.classList.remove(DRAGGING)
    this.release()
  }

  private changed(): void {
    const selection = this.doc.getSelection()
    if (!selection || selection.rangeCount === 0) { this.release(); return }
    for (const layer of this.pages.querySelectorAll(LAYER)) {
      let reached = false
      for (let index = 0; index < selection.rangeCount && !reached; index++) {
        const range = selection.getRangeAt(index)
        reached = (!range.collapsed || this.pointerDown) && range.intersectsNode(layer)
      }
      layer.classList.toggle(SELECTING, reached)
    }
  }

  private release(): void {
    for (const layer of this.pages.querySelectorAll(LAYER)) layer.classList.remove(SELECTING)
  }
}
