import type { PdfTextItem } from '../shared/comment-anchor'
import { characterEdges, SPACE_EM, spaceWeights } from '../shared/pdf-text-edges'

/** Character widths as the window can measure them. */
export interface GlyphSource {
  /** Whether the PDF's own font of this name has been loaded for drawing (PDF.js loads it when a page using it is painted). */
  loaded(font: string): boolean
  /** Width of one character in em for a CSS font list; null when it cannot be measured. */
  advance(fonts: string, character: string): number | null
  /** Fonts may have been loaded since the last look. */
  refresh?(): void
  /** The document went away: its fonts and their measurements are no longer valid. */
  reset?(): void
}

/** PDF.js names its fonts like `g_d0_f12`; anything else from a PDF is never put into a font list. */
const OWN_FONT = /^[A-Za-z0-9_]{1,64}$/
const GENERIC = new Set(['serif', 'sans-serif', 'monospace'])
const LIMITS = Object.freeze({ runCharacters: 4000, cachedWidths: 50_000, rescanMs: 250, sizePx: 100 })
/** Letter groups TeX sets as one narrower glyph when the font has it; PDF.js reports the letters separately. */
const LIGATURES: readonly (readonly [string, string])[] = [['ffi', '\uFB03'], ['ffl', '\uFB04'], ['ff', '\uFB00'], ['fi', '\uFB01'], ['fl', '\uFB02']]
/** A ligature narrower than this share of its letters' widths, or wider than them, is not believed. */
const LIGATURE_MIN_SHARE = 0.5
/** The PDF font's widths count as the run's real widths only when it has at least this share of the run's letters. */
const OWN_COVERAGE = 0.9
/** The characters CSS `word-spacing` widens. */
const WORD_SPACE = new Set([' ', '\u00a0'])
/** Horizontal stretch of a run (font width over font height) outside this range is left to the stock layout. */
const STRETCH = Object.freeze({ min: 0.5, max: 2 })

/** Measures with an off-screen canvas; every step degrades to "cannot measure" where there is no canvas. */
class CanvasGlyphs implements GlyphSource {
  private context: CanvasRenderingContext2D | null | undefined
  private font = ''
  private scanned = Number.NEGATIVE_INFINITY
  private readonly known = new Set<string>()
  private readonly widths = new Map<string, number>()

  loaded(font: string): boolean {
    if (this.known.has(font)) return true
    const now = performance.now() // monotonic: a wall-clock step back must not postpone the next look
    if (now - this.scanned < LIMITS.rescanMs) return false
    this.scanned = now
    try {
      document.fonts.forEach(face => { if (face.status === 'loaded') this.known.add(face.family.replace(/^["']|["']$/g, '')) })
    } catch { return false }
    return this.known.has(font)
  }

  advance(fonts: string, character: string): number | null {
    const key = `${fonts}\n${character}`, known = this.widths.get(key)
    if (known !== undefined) return known
    const context = this.canvas()
    if (!context) return null
    let width: number
    try {
      if (this.font !== fonts) { context.font = `${LIMITS.sizePx}px ${fonts}`; this.font = fonts }
      width = context.measureText(character).width / LIMITS.sizePx
    } catch { return null }
    if (!Number.isFinite(width)) return null
    if (this.widths.size >= LIMITS.cachedWidths) this.widths.clear()
    this.widths.set(key, width)
    return width
  }

  refresh(): void { this.scanned = Number.NEGATIVE_INFINITY }
  reset(): void { this.known.clear(); this.widths.clear(); this.font = ''; this.refresh() }

  private canvas(): CanvasRenderingContext2D | null {
    if (this.context === undefined) {
      try { this.context = document.createElement('canvas').getContext('2d') } catch { this.context = null }
    }
    return this.context ?? null
  }
}

interface RunStyle { fontFamily?: string; vertical?: boolean }
interface TextEntry { str?: string; fontName?: string; width?: number; height?: number; transform?: number[] }
/** Hints for measuring the characters inside one text run; none for vertical, rotated or degenerate runs. */
export function runFont(entry: { fontName?: string; width?: number; transform: number[] }, styles: Record<string, RunStyle | undefined> | undefined): Pick<PdfTextItem, 'font' | 'family' | 'ems'> {
  const style = entry.fontName ? styles?.[entry.fontName] : undefined, size = entry.transform[0]!, width = entry.width ?? 0
  if (!entry.fontName || style?.vertical || !(size > 0) || !(width > 0) || Math.abs(entry.transform[1]!) > size * 1e-3) return {}
  return { font: entry.fontName, ...(style?.fontFamily ? { family: style.fontFamily } : {}), ems: width / size }
}

interface TextStyle { fontFamily: string; vertical?: boolean }
/** A page's text content with each loaded PDF font put in front of its generic family, for PDF.js to lay out the
 * invisible selectable text with: its characters then sit where the painted glyphs are, instead of where a
 * stand-in font stretched to the line's width happens to put them. Vertical text, unexpected families and fonts
 * that are not loaded keep the stock layout. The content passed in is not changed.
 */
export function withOwnFonts<Content extends { styles: Record<string, TextStyle> }>(content: Content, loaded: (font: string) => boolean): Content {
  const styles: Record<string, TextStyle> = {}
  for (const [font, style] of Object.entries(content.styles)) {
    const own = !style.vertical && GENERIC.has(style.fontFamily) && OWN_FONT.test(font) && loaded(font)
    styles[font] = own ? { ...style, fontFamily: `${font}, ${style.fontFamily}` } : style
  }
  return { ...content, styles }
}

/** One run of a page's selectable text as PDF.js laid it out: `stretch` is the font's width over its height
 * (1 for ordinary text), `span` the element holding the run.
 */
export interface LaidOutRun {
  item: PdfTextItem
  stretch: number
  span: { style: { fontFamily: string; wordSpacing: string; setProperty(name: string, value: string): void } }
}

/** Pairs each text run of a page with the element PDF.js made for it: one element per entry that has text, in
 * order (marked-content entries have none; PDF.js stops making elements on an extremely long page). `styles` are
 * the page's ORIGINAL styles, with the generic families. The font height is rounded the way PDF.js rounds it.
 */
export function laidOutRuns(content: { items: readonly unknown[]; styles: Record<string, RunStyle | undefined> }, spans: ArrayLike<LaidOutRun['span'] | undefined>): LaidOutRun[] {
  const runs: LaidOutRun[] = []
  let made = 0
  for (const entry of content.items as readonly TextEntry[]) {
    if (typeof entry.str !== 'string') continue
    const span = spans[made++], transform = entry.transform
    if (!span || !entry.str || !Array.isArray(transform) || transform.length < 6) continue
    const height = Math.round(Math.hypot(transform[2]!, transform[3]!) * 100) / 100
    runs.push({ span, stretch: height > 0 ? transform[0]! / height : 0,
      item: { str: entry.str, x: 0, y: 0, width: entry.width ?? 0, height: entry.height ?? 0, ...runFont({ ...entry, transform }, content.styles) } })
  }
  return runs
}

/** The first family of a CSS font list, without quotes. */
const firstFamily = (list: string): string => (list.split(',')[0] ?? '').trim().replace(/^["']|["']$/g, '')

/** Gives the spaces of each run their real width. PDF.js stretches a whole run evenly to its width, which moves
 * every letter when the font's space is not the width the line was actually set with (a justified line never is).
 * With the run in its own font, widening only the spaces puts each letter where the page paints it.
 * Only a run whose element really is in the run's own font is touched (the measurement assumes it); a run that
 * cannot be measured exactly keeps the stock layout too. Returns how many runs were adjusted.
 */
export function fitWordSpaces(measure: Pick<PdfTextMeasure, 'wordSpacing'>, runs: Iterable<LaidOutRun>): number {
  let fitted = 0
  for (const run of runs) {
    if (!(run.stretch >= STRETCH.min && run.stretch <= STRETCH.max)) continue
    if (!run.item.font || firstFamily(run.span.style.fontFamily) !== run.item.font) continue
    const extra = measure.wordSpacing(run.item)
    if (extra === null) continue
    run.span.style.wordSpacing = `${extra.toFixed(4)}em`
    run.span.style.setProperty('--scale-x', run.stretch.toFixed(5))
    fitted++
  }
  return fitted
}

/** `own`: the run's own font was loaded when it was measured, so measuring again cannot improve on it. */
interface Measured { own: boolean; edges: Float64Array }

/** Character boundaries of PDF text runs, measured with the PDF's own font when the window has it and with the
 * run's generic family until then. A run measured the second-best way is measured again once its font arrives.
 */
export class PdfTextMeasure {
  private readonly runs = new WeakMap<PdfTextItem, Measured>()

  constructor(private readonly glyphs: GlyphSource = new CanvasGlyphs()) {}

  /** `characters + 1` fractions of the run's width, or null when the run cannot be measured. */
  readonly edges = (item: PdfTextItem): ArrayLike<number> | null => {
    const own = item.font && OWN_FONT.test(item.font) && this.glyphs.loaded(item.font) ? item.font : null
    const known = this.runs.get(item)
    if (known && (known.own || !own)) return known.edges
    const edges = this.measure(item, own)
    // A measurement that failed is not remembered, so a passing canvas hiccup does not leave the run unmeasured.
    if (edges) this.runs.set(item, { own: Boolean(own), edges })
    return edges
  }

  /** Whether a PDF.js font of this name is loaded in the window (and the name is safe to put in a font list). */
  hasFont(font: string): boolean { return OWN_FONT.test(font) && this.glyphs.loaded(font) }

  /** How much wider (em; negative for narrower) each word space of the run must be than the space the window
   * draws, for the run set in its own font to be exactly as wide as the PDF says. Null when the font is not loaded
   * or lacks too many of the run's letters, when there is no space, or when the result is not a plausible space.
   */
  wordSpacing(item: PdfTextItem): number | null {
    const own = item.font && this.hasFont(item.font) ? item.font : null, run = item.ems ?? Number.NaN
    const characters = [...item.str]
    // The window draws a missing character in the family that follows the font; only a generic one is ever put there.
    const family = item.family && GENERIC.has(item.family) ? item.family : null
    if (!own || !family || !(run > 0) || characters.length < 2 || characters.length > LIMITS.runCharacters) return null
    let letters = 0, natural = 0, spaces = 0, glyphs = 0, covered = 0
    for (const character of characters) {
      const inOwn = this.ownAdvance(own, character), advance = inOwn ?? this.glyphs.advance(family, character)
      if (advance === null) return null
      if (WORD_SPACE.has(character)) { spaces++; natural += advance; continue }
      letters += advance; glyphs++
      if (inOwn !== null) covered++
    }
    if (spaces === 0 || glyphs === 0 || covered < glyphs * OWN_COVERAGE) return null
    const space = (run - letters) / spaces
    return space >= SPACE_EM.min && space <= SPACE_EM.max ? space - natural / spaces : null
  }

  fontsChanged(): void { this.glyphs.refresh?.() }
  reset(): void { this.glyphs.reset?.() }

  private measure(item: PdfTextItem, own: string | null): Float64Array | null {
    const characters = [...item.str]
    if (characters.length < 2 || characters.length > LIMITS.runCharacters) return null
    const family = item.family && GENERIC.has(item.family) ? item.family : 'sans-serif'
    const spaces = spaceWeights(characters), advances: number[] = []
    let letters = 0, covered = 0
    for (const [index, character] of characters.entries()) {
      // A character the PDF font lacks is drawn by the window in another font: measure it in the generic family.
      const inOwn = own ? this.ownAdvance(own, character) : null
      const advance = inOwn ?? this.glyphs.advance(family, character)
      if (advance === null) return null
      advances.push(advance)
      if (spaces[index] === 0) { letters++; if (inOwn !== null) covered++ }
    }
    const exact = own !== null && letters > 0 && covered >= letters * OWN_COVERAGE
    return characterEdges(own && exact ? this.withLigatures(own, characters, advances) : advances, spaces, item.ems ?? Number.NaN, exact)
  }

  /** Where the run's own font has a ligature glyph (a subset font only has it if the document uses it), its
   * letters together take the ligature's width instead of the sum of their own.
   */
  private withLigatures(own: string, characters: readonly string[], advances: readonly number[]): number[] {
    const widths = [...advances]
    for (let index = 0; index < characters.length; index++) {
      if (characters[index] !== 'f') continue
      for (const [letters, glyph] of LIGATURES) {
        if (![...letters].every((letter, offset) => characters[index + offset] === letter)) continue
        const together = this.ownAdvance(own, glyph)
        let apart = 0
        for (let offset = 0; offset < letters.length; offset++) apart += widths[index + offset]!
        if (together === null || !(apart > 0) || together > apart || together < apart * LIGATURE_MIN_SHARE) continue
        for (let offset = 0; offset < letters.length; offset++) widths[index + offset] = widths[index + offset]! * together / apart
        index += letters.length - 1
        break
      }
    }
    return widths
  }

  /** Width of a character only if the PDF's own font has it: then the fallback behind it makes no difference. */
  private ownAdvance(own: string, character: string): number | null {
    const serif = this.glyphs.advance(`"${own}", serif`, character), mono = this.glyphs.advance(`"${own}", monospace`, character)
    return serif !== null && mono !== null && serif > 0 && Math.abs(serif - mono) < 1e-6 ? serif : null
  }
}
