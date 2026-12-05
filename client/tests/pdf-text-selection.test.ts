import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { PdfTextSelection, type SelectionDocument, type SelectionPages } from '../src/renderer/pdf-text-selection'
import { fitWordSpaces, laidOutRuns, PdfTextMeasure, withOwnFonts, type GlyphSource, type LaidOutRun } from '../src/renderer/pdf-text-measure'
import type { PdfTextItem } from '../src/shared/comment-anchor'

class Layer {
  readonly names = new Set<string>(['textLayer'])
  readonly children: { className: string }[] = []
  readonly classList = {
    add: (name: string) => { this.names.add(name) },
    remove: (name: string) => { this.names.delete(name) },
    toggle: (name: string, force?: boolean) => { if (force ?? !this.names.has(name)) this.names.add(name); else this.names.delete(name); return this.names.has(name) }
  }
  append(node: { className: string }): void { this.children.push(node) }
  closest(selector: string): Layer | null { return selector === '.textLayer' ? this : null }
  get selecting(): boolean { return this.names.has('selecting') }
}
interface FakeRange { collapsed: boolean; touches: Layer[] }

function fixture(count = 2) {
  const layers = Array.from({ length: count }, () => new Layer()), outside = new Layer()
  const handlers = new Map<string, Set<(event: unknown) => void>>()
  const target = (prefix: string) => ({
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      if (!handlers.has(prefix + type)) handlers.set(prefix + type, new Set())
      handlers.get(prefix + type)!.add(handler)
    },
    removeEventListener: (type: string, handler: (event: unknown) => void) => { handlers.get(prefix + type)?.delete(handler) }
  })
  let ranges: FakeRange[] = []
  const selection = { get rangeCount() { return ranges.length },
    getRangeAt: (index: number) => ({ collapsed: ranges[index]!.collapsed, intersectsNode: (node: unknown) => ranges[index]!.touches.includes(node as Layer) }) }
  const body = new Layer()
  const doc = { ...target('document:'), getSelection: () => selection, createElement: () => ({ className: '' }), body }
  const pages = { querySelectorAll: () => layers, contains: (node: unknown) => layers.includes(node as Layer) }
  const tracker = new PdfTextSelection(pages as unknown as SelectionPages, doc as unknown as SelectionDocument, target('window:') as unknown as Pick<Window, 'addEventListener' | 'removeEventListener'>)
  const emit = (type: string, event: unknown = {}): void => { for (const handler of handlers.get(type) ?? []) handler(event) }
  return { tracker, layers, outside, emit, dragging: () => body.names.has('pdf-text-selecting'), select: (...next: FakeRange[]) => { ranges = next; emit('document:selectionchange') },
    listeners: () => [...handlers.values()].reduce((sum, set) => sum + set.size, 0) }
}

describe('keeping a drag selection where the pointer has been in the PDF text', () => {
  it('puts the cover under a page\'s text as soon as the pointer goes down on it, and takes it away on release', () => {
    // Arrange
    const { layers, emit } = fixture()

    // Act + Assert: only the page that was pressed is covered; releasing uncovers every page.
    emit('document:pointerdown', { target: layers[0] })
    expect(layers.map(layer => layer.selecting)).toEqual([true, false])
    emit('document:pointerup')
    expect(layers.map(layer => layer.selecting)).toEqual([false, false])
  })

  it('marks the window as dragging PDF text only between a press on a page\'s text and its release', () => {
    const { layers, outside, emit, dragging, select } = fixture()
    emit('document:pointerdown', { target: outside })
    expect(dragging()).toBe(false) // a press elsewhere is not a PDF text drag
    emit('document:pointerup')
    emit('document:pointerdown', { target: layers[0] })
    expect(dragging()).toBe(true)
    select({ collapsed: false, touches: [layers[0]!] })
    expect(dragging()).toBe(true)
    emit('document:pointerup')
    expect(dragging()).toBe(false)
    select({ collapsed: false, touches: [layers[0]!] }) // the finished selection is still there, the drag is not
    expect(dragging()).toBe(false)
    emit('document:pointerdown', { target: layers[0] }); emit('window:blur')
    expect(dragging()).toBe(false)
  })

  it.each(['pointercancel', 'dragstart', 'contextmenu'])('ends the drag when the browser takes the press over with %s and no release follows', type => {
    const { layers, emit, dragging, select } = fixture()
    emit('document:pointerdown', { target: layers[0] })
    emit(`document:${type}`)
    expect(dragging()).toBe(false)
    expect(layers[0]!.selecting).toBe(false)
    select({ collapsed: true, touches: [layers[0]!] }) // the press is over: a bare caret no longer counts
    expect(layers[0]!.selecting).toBe(false)
  })

  it('covers exactly the pages a selection reaches while it is being dragged across them', () => {
    const { layers, emit, select } = fixture(3)
    emit('document:pointerdown', { target: layers[0] })
    select({ collapsed: false, touches: [layers[0]!, layers[1]!] })
    expect(layers.map(layer => layer.selecting)).toEqual([true, true, false])
    select({ collapsed: false, touches: [layers[0]!] })
    expect(layers.map(layer => layer.selecting)).toEqual([true, false, false])
  })

  it('counts a collapsed selection only while the pointer is down', () => {
    const { layers, emit, select } = fixture()
    select({ collapsed: true, touches: [layers[0]!] })
    expect(layers[0]!.selecting).toBe(false)
    emit('document:pointerdown', { target: layers[1] })
    select({ collapsed: true, touches: [layers[0]!] })
    expect(layers.map(layer => layer.selecting)).toEqual([true, false])
  })

  it('uncovers the pages when the selection goes away, the window loses focus, or a key is released with no button held', () => {
    const { layers, emit, select } = fixture()
    const cover = (): void => { emit('document:pointerdown', { target: layers[0] }); emit('document:pointerup'); select({ collapsed: false, touches: [layers[0]!] }) }
    cover(); expect(layers[0]!.selecting).toBe(true)
    select(); expect(layers[0]!.selecting).toBe(false)
    cover(); emit('window:blur'); expect(layers[0]!.selecting).toBe(false)
    cover(); emit('document:keyup'); expect(layers[0]!.selecting).toBe(false)
    emit('document:pointerdown', { target: layers[0] }); emit('document:keyup')
    expect(layers[0]!.selecting).toBe(true) // a key released mid-drag (Shift, say) must not end the drag's protection
  })

  it('ignores presses outside its own pages and adds one cover element per page', () => {
    const { tracker, layers, outside, emit } = fixture()
    emit('document:pointerdown', { target: outside })
    emit('document:pointerdown', { target: null })
    expect([...layers, outside].some(layer => layer.selecting)).toBe(false)
    tracker.cover(layers[0] as unknown as HTMLElement)
    expect(layers[0]!.children).toEqual([{ className: 'endOfContent' }])
  })

  it('stops listening when disposed', () => {
    const { tracker, layers, emit, listeners } = fixture()
    expect(listeners()).toBe(8)
    tracker.dispose()
    expect(listeners()).toBe(0)
    emit('document:pointerdown', { target: layers[0] })
    expect(layers[0]!.selecting).toBe(false)
  })

  it('has the styles the cover depends on: unselectable, below the text, full-page only while selecting', () => {
    const css = readFileSync(new URL('../src/renderer/pdf-preview-style.css', import.meta.url), 'utf8')
    expect(css).toMatch(/#pdf-pages \.textLayer \.endOfContent \{[^}]*inset: 100% 0 0;[^}]*z-index: 0;[^}]*user-select: none;[^}]*\}/)
    expect(css).toMatch(/#pdf-pages \.textLayer\.selecting \.endOfContent \{ top: 0; \}/)
    // Nothing in the PDF area but the text spans is selectable, and during a drag nothing in the window but them.
    expect(css).toMatch(/\.preview-panel > \.pdf-scroll \{[^}]*user-select: none;[^}]*\}/)
    expect(css).toMatch(/#pdf-pages \.textLayer :is\(span, br\) \{[^}]*user-select: text;[^}]*\}/)
    expect(css).toMatch(/body\.pdf-text-selecting :not\(\.textLayer \*\) \{ user-select: none !important; \}/)
    expect(css).toMatch(/body\.pdf-text-selecting :is\(\.cm-editor, input, textarea, \[contenteditable\]\) \{ pointer-events: none !important; \}/)
    // The strip between two lines is split between them without moving the text.
    expect(css).toMatch(/#pdf-pages \.textLayer span:not\(\.markedContent\) \{ padding-block: 0\.12em; margin-block: -0\.12em; transform-origin: 0 0\.12em; \}/)
    // While dragging, every page is covered, not only the ones the selection has reached.
    expect(css).toMatch(/body\.pdf-text-selecting #pdf-pages \.textLayer \.endOfContent \{ top: 0; \}/)
  })
})

describe('laying out the selectable text with the fonts the page was painted with', () => {
  const content = { lang: 'en', items: [{ str: 'a', fontName: 'g_d0_f1' }], styles: {
    g_d0_f1: { fontFamily: 'serif', ascent: 0.7, descent: -0.2, vertical: false },
    g_d0_f2: { fontFamily: 'sans-serif', ascent: 0.7, descent: -0.2, vertical: false },
    'bad"name': { fontFamily: 'serif', ascent: 0.7, descent: -0.2, vertical: false },
    g_d0_f3: { fontFamily: 'Fancy, "x"', ascent: 0.7, descent: -0.2, vertical: false },
    g_d0_f4: { fontFamily: 'serif', ascent: 0.7, descent: -0.2, vertical: true } } }

  it('puts each loaded PDF font in front of its generic family and leaves everything else as it was', () => {
    // Act
    const result = withOwnFonts(content, font => font !== 'g_d0_f2')

    // Assert
    expect(result.styles.g_d0_f1).toEqual({ fontFamily: 'g_d0_f1, serif', ascent: 0.7, descent: -0.2, vertical: false })
    expect(result.styles.g_d0_f2!.fontFamily).toBe('sans-serif') // not loaded
    expect(result.styles['bad"name']!.fontFamily).toBe('serif') // a name that is not a PDF.js font name is never used
    expect(result.styles.g_d0_f3!.fontFamily).toBe('Fancy, "x"') // an unexpected family is left alone
    expect(result.styles.g_d0_f4!.fontFamily).toBe('serif') // vertical text keeps the stock layout
    expect(result.items).toBe(content.items)
    expect(result.lang).toBe('en')
  })

  it('does not change the content it was given', () => {
    const before = JSON.stringify(content)
    withOwnFonts(content, () => true)
    expect(JSON.stringify(content)).toBe(before)
  })
})

describe('giving the spaces of a run their real width', () => {
  /** Fonts f1 and f3 have every letter (0.5em); f3 also has its own space (0.3em). A missing character is drawn by
   * the fallback: 0.25em for a space and 0.5em for a letter in serif, 0.6em for anything in monospace.
   */
  const glyphs: GlyphSource = { loaded: font => font !== 'g_d0_f9', advance: (fonts, character) => {
    const own = fonts.startsWith('"g_d0_f1"') || fonts.startsWith('"g_d0_f3"'), space = character === ' ' || character === '\u00a0'
    if (own && !space) return 0.5
    if (space && fonts.startsWith('"g_d0_f3"')) return 0.3
    return fonts.endsWith('monospace') ? 0.6 : space ? 0.25 : 0.5
  } }
  const run = (str: string, ems: number | undefined, font = 'g_d0_f1'): PdfTextItem => ({ str, x: 0, y: 0, width: 100, height: 10, font, family: 'serif', ...(ems === undefined ? {} : { ems }) })
  const measure = new PdfTextMeasure(glyphs)

  it('widens each space by what the line needs beyond the space the window would draw', () => {
    // Six letters are 3em; a 4em run leaves 0.5em per space, 0.25em more than the fallback's space.
    expect(measure.wordSpacing(run('ab cd ef', 4))).toBeCloseTo(0.25, 12)
    expect(measure.wordSpacing(run('ab cd\u00a0ef', 4))).toBeCloseTo(0.25, 12)
    expect(measure.wordSpacing(run('ab cd ef', 3.4))).toBeCloseTo(-0.05, 12) // a tight line narrows them
    expect(measure.wordSpacing(run('ab cd ef', 4, 'g_d0_f3'))).toBeCloseTo(0.2, 12) // measured against the font's own space
  })

  it('leaves a run alone when it cannot be measured exactly or the result is not a plausible space', () => {
    expect(measure.wordSpacing(run('ab cd ef', 4, 'g_d0_f9'))).toBeNull() // font not loaded
    expect(measure.wordSpacing(run('ab cd ef', 4, 'g_d0_f2'))).toBeNull() // loaded, but it has none of the letters
    expect(measure.wordSpacing(run('abcdef', 4))).toBeNull() // no space to adjust
    expect(measure.wordSpacing(run('ab cd ef', 3))).toBeNull() // no room for a space
    expect(measure.wordSpacing(run('ab cd ef', 20))).toBeNull() // an 8.5em space
    expect(measure.wordSpacing(run('ab cd ef', undefined))).toBeNull() // width unknown
    expect(measure.wordSpacing(run('ab cd ef', 4, 'bad"name'))).toBeNull()
    expect(measure.wordSpacing({ ...run('ab cd ef', 4), family: 'Fancy, "x"' })).toBeNull() // the element is not in this font
    expect(measure.wordSpacing({ str: 'ab cd ef', x: 0, y: 0, width: 100, height: 10, font: 'g_d0_f1', ems: 4 })).toBeNull()
  })

  it('sets the spacing and the run\'s own stretch on the span, and reports how many runs it changed', () => {
    // Arrange
    const span = (fontFamily = 'g_d0_f1, serif') => { const set = new Map<string, string>(); return { style: { fontFamily, wordSpacing: '', setProperty: (name: string, value: string) => { set.set(name, value) } }, set } }
    const spans = [span(), span(), span('"g_d0_f1", serif'), span(), span('serif'), span('g_d0_f12, serif')]
    const runs: LaidOutRun[] = [{ item: run('ab cd ef', 4), stretch: 1, span: spans[0]! }, { item: run('abcdef', 4), stretch: 1, span: spans[1]! },
      { item: run('ab cd ef', 4), stretch: 0.9, span: spans[2]! }, { item: run('ab cd ef', 4), stretch: 3, span: spans[3]! },
      { item: run('ab cd ef', 4), stretch: 1, span: spans[4]! }, { item: run('ab cd ef', 4), stretch: 1, span: spans[5]! }]

    // Act
    const fitted = fitWordSpaces(measure, runs)

    // Assert
    expect(fitted).toBe(2)
    expect(spans[0]!.style.wordSpacing).toBe('0.2500em')
    expect(spans[0]!.set.get('--scale-x')).toBe('1.00000')
    expect(spans[2]!.set.get('--scale-x')).toBe('0.90000') // condensed text keeps its own stretch
    // Untouched: no space to adjust, an extreme stretch, and two elements that are not in the run's own font
    // (the font arrived after PDF.js laid the text out, or is a different font with a similar name).
    expect([spans[1]!, spans[3]!, spans[4]!, spans[5]!].every(entry => entry.style.wordSpacing === '' && entry.set.size === 0)).toBe(true)
  })

  it('pairs each run with the element PDF.js made for it, skipping what has no element', () => {
    // Arrange: PDF.js makes one element per entry that has a string (empty ones too), none for marked content,
    // and stops making them on an extremely long page (the last run here has none).
    const element = (name: string) => ({ name, style: { fontFamily: '', wordSpacing: '', setProperty: () => undefined } })
    const spans = [element('first'), element('empty'), element('second')]
    const content = { styles: { g_d0_f1: { fontFamily: 'serif' } }, items: [
      { type: 'beginMarkedContent' },
      { str: 'ab cd', fontName: 'g_d0_f1', width: 30, height: 10, transform: [10, 0, 0, 10, 0, 0] },
      { str: '', fontName: 'g_d0_f1', width: 0, height: 0, transform: [10, 0, 0, 10, 0, 0] },
      { type: 'endMarkedContent' },
      { str: 'ef gh', fontName: 'g_d0_f1', width: 27, height: 10, transform: [9, 0, 0, 10.004, 0, 0] },
      { str: 'no element', fontName: 'g_d0_f1', width: 50, height: 10, transform: [10, 0, 0, 10, 0, 0] }] }

    // Act
    const runs = laidOutRuns(content, spans)

    // Assert
    expect(runs.map(entry => (entry.span as unknown as { name: string }).name)).toEqual(['first', 'second'])
    expect(runs[0]).toMatchObject({ stretch: 1, item: { str: 'ab cd', font: 'g_d0_f1', family: 'serif', ems: 3 } })
    expect(runs[1]!.stretch).toBe(0.9) // against the font height as PDF.js rounds it (10.00, not 10.004)
    expect(runs[1]!.item.ems).toBe(3)
  })
})
