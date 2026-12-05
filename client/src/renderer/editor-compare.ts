import { Facet, RangeSet, StateEffect, StateField, type EditorState, type Extension, type Text } from '@codemirror/state'
import { Decoration, EditorView, GutterMarker, WidgetType, gutter, keymap, showTooltip, type DecorationSet, type Rect, type Tooltip } from '@codemirror/view'
import { diffSequences, wordDiff, type DiffChunk } from '../shared/sequence-diff'
import { translate } from '../shared/i18n'
import './editor-compare-style.css'

/** A changed stretch of whole lines against the comparison text, with both sides' text. */
export interface LineChange extends DiffChunk { before: string; after: string }

export function lineChanges(baseline: string, doc: string): LineChange[] {
  const a = baseline.split('\n'), b = doc.split('\n')
  return diffSequences(a, b).map(chunk => ({ ...chunk,
    before: a.slice(chunk.fromA, chunk.toA).join('\n'), after: b.slice(chunk.fromB, chunk.toB).join('\n') }))
}

/** The single edit that puts this change's old lines back; derived by rebuilding the text, so line breaks are always right. */
export function revertChange(doc: string, baseline: string, change: LineChange): { from: number; to: number; insert: string } {
  const lines = doc.split('\n'), old = baseline.split('\n')
  const target = [...lines.slice(0, change.fromB), ...old.slice(change.fromA, change.toA), ...lines.slice(change.toB)].join('\n')
  let from = 0
  while (from < doc.length && from < target.length && doc[from] === target[from]) from++
  let toDoc = doc.length, toTarget = target.length
  while (toDoc > from && toTarget > from && doc[toDoc - 1] === target[toTarget - 1]) { toDoc--; toTarget-- }
  return { from, to: toDoc, insert: target.slice(from, toTarget) }
}

/** Where a change sits in the document: its lines, or the start of the line after a pure deletion. */
export function changeRange(doc: Text, change: LineChange): { from: number; to: number } {
  const from = change.fromB < doc.lines ? doc.line(change.fromB + 1).from : doc.length
  return { from, to: change.toB > change.fromB ? doc.line(change.toB).to : from }
}

export interface CompareOption { id: string; label: string }
/** Supplies what to compare with; choosing an option ends in SourceEditor.setCompareBaseline. */
export interface CompareHost { options(): CompareOption[]; current(): string; choose(id: string): void }
const compareHost = Facet.define<CompareHost, CompareHost | null>({ combine: values => values[0] ?? null })

interface CompareState { baseline: string | null; changes: LineChange[]; open: number | null; preview: number | null; sticky: boolean; revision: number }
export const setCompareBaseline = StateEffect.define<string | null>()
/** Rebuilds an open popover, e.g. after more comparison options arrived. */
export const refreshCompare = StateEffect.define<null>()
const openChange = StateEffect.define<number | null>()
const previewChange = StateEffect.define<{ index: number | null; sticky: boolean }>()
const EMPTY: CompareState = { baseline: null, changes: [], open: null, preview: null, sticky: false, revision: 0 }
/** Longest text shown on each side of the popover. */
const POPOVER_CHARS = 4000

const compareField = StateField.define<CompareState>({
  create: () => EMPTY,
  update(value, transaction) {
    let next = value
    for (const effect of transaction.effects) {
      // The editor joins lines with \n whatever the file uses, so the comparison text must too, or every line differs.
      if (effect.is(setCompareBaseline)) next = { ...next, baseline: effect.value === null ? null : effect.value.replace(/\r\n?/g, '\n') }
      else if (effect.is(openChange)) next = { ...next, open: effect.value, preview: null, sticky: false }
      else if (effect.is(previewChange)) next = { ...next, preview: effect.value.index, sticky: effect.value.sticky }
      else if (effect.is(refreshCompare)) next = { ...next, revision: next.revision + 1 }
    }
    const rebased = next.baseline !== value.baseline
    if (rebased || transaction.docChanged) {
      const changes = next.baseline === null ? [] : lineChanges(next.baseline, transaction.state.doc.toString())
      // Positions move with an edit, so an open popover or preview would point at stale text: close them.
      next = { ...next, changes, open: rebased && !transaction.docChanged ? sameLine(value, changes) : null, preview: null, sticky: false, revision: next.revision + 1 }
    }
    return next
  },
  provide: field => [
    EditorView.decorations.compute([field], state => previewDecorations(state)),
    showTooltip.computeN([field], state => { const tip = popoverTooltip(state); return tip ? [tip] : [] })
  ]
})

/** The current changes against the comparison text (read-only). */
export function compareChanges(state: EditorState): readonly LineChange[] { return state.field(compareField, false)?.changes ?? [] }

/** After switching what to compare with, keep the popover on the change at the same line if there still is one. */
function sameLine(before: CompareState, changes: LineChange[]): number | null {
  const open = before.open === null ? undefined : before.changes[before.open]
  if (!open) return null
  const index = changes.findIndex(change => change.fromB <= open.fromB && Math.max(change.toB, change.fromB + 1) > open.fromB)
  return index < 0 ? null : index
}

class ChangeMarker extends GutterMarker {
  constructor(private kind: 'added' | 'modified' | 'deleted') { super() }
  override eq(other: ChangeMarker): boolean { return other.kind === this.kind }
  override toDOM(): HTMLElement {
    const node = document.createElement('div')
    node.className = `cm-compare-mark cm-compare-${this.kind}`
    node.title = translate('点击对比修改前后')
    return node
  }
}
const MARKERS = { added: new ChangeMarker('added'), modified: new ChangeMarker('modified'), deleted: new ChangeMarker('deleted') }

/** Markers only change with the change list (a new array after every edit), not with each cursor move. */
const markerCache = new WeakMap<readonly LineChange[], RangeSet<GutterMarker>>()
function markers(state: EditorState): RangeSet<GutterMarker> {
  const changes = state.field(compareField).changes, cached = markerCache.get(changes)
  if (cached) return cached
  const built = buildMarkers(state.doc, changes)
  markerCache.set(changes, built)
  return built
}

function buildMarkers(doc: Text, changes: readonly LineChange[]): RangeSet<GutterMarker> {
  const ranges = []
  for (const change of changes) {
    if (change.toB === change.fromB) {
      ranges.push(MARKERS.deleted.range(doc.line(Math.min(change.fromB + 1, doc.lines)).from))
      continue
    }
    const marker = change.toA === change.fromA ? MARKERS.added : MARKERS.modified
    for (let line = change.fromB + 1; line <= change.toB; line++) ranges.push(marker.range(doc.line(line).from))
  }
  return RangeSet.of(ranges, true)
}

/** The change shown on this line's marker (1-based line), or -1. */
export function changeAtLine(changes: readonly LineChange[], lines: number, lineNumber: number): number {
  return changes.findIndex(change => change.toB === change.fromB
    ? Math.min(change.fromB + 1, lines) === lineNumber
    : change.fromB < lineNumber && lineNumber <= change.toB)
}

/** What to show for a side with no visible text: no lines at all, or lines that are blank. */
function emptySide(lines: number, missing: '（旧版没有这几行）' | '（这几行已删除）'): string {
  return translate(lines === 0 ? missing : '（空行）')
}

class OldTextWidget extends WidgetType {
  constructor(private change: LineChange) { super() }
  override eq(other: OldTextWidget): boolean { return other.change.before === this.change.before && other.change.toA - other.change.fromA === this.change.toA - this.change.fromA }
  override toDOM(): HTMLElement {
    const node = document.createElement('div')
    node.className = 'cm-compare-old'
    node.textContent = this.change.before || emptySide(this.change.toA - this.change.fromA, '（旧版没有这几行）')
    return node
  }
  override ignoreEvent(): boolean { return false }
}

/** Shows the old lines in place of the new ones while previewing; the document itself never changes. */
function previewDecorations(state: EditorState): DecorationSet {
  const value = state.field(compareField), change = value.preview === null ? undefined : value.changes[value.preview]
  if (!change) return Decoration.none
  const { from, to } = changeRange(state.doc, change), widget = new OldTextWidget(change)
  if (change.toB > change.fromB) return Decoration.set([Decoration.replace({ widget, block: true }).range(from, to)])
  return Decoration.set([Decoration.widget({ widget, block: true, side: change.fromB < state.doc.lines ? -1 : 1 }).range(from)])
}

function popoverTooltip(state: EditorState): Tooltip | null {
  const value = state.field(compareField), change = value.open === null ? undefined : value.changes[value.open]
  if (!change || value.open === null) return null
  const index = value.open
  // Anchored under the last changed line: it then covers none of the change, and stays visible while the old text replaces it.
  return { pos: changeRange(state.doc, change).to, above: false, create: view => ({ dom: popover(view, change, index, value), getCoords: pos => leftAligned(view, pos), mount: () => keepFocus(view) }) }
}

/** Below the given position but starting at the text's left edge, so the popover does not jump sideways when the old text is shown. */
function leftAligned(view: EditorView, pos: number): Rect {
  const end = view.coordsAtPos(pos)
  // Not drawn (scrolled far away): a rect above the editor makes CodeMirror hide the popover, as it does for a missing position.
  if (!end) return { left: 0, right: 0, top: -1e4, bottom: -1e4 }
  const left = view.contentDOM.getBoundingClientRect().left
  // The real right edge stays: CodeMirror hides a tooltip whose anchor ends left of the text area.
  return { left, right: Math.max(end.right, left + 1), top: end.top, bottom: end.bottom }
}

/** The popover is rebuilt whenever its state changes (flip, more options). CodeMirror mounts the new one before removing
 * the old one, so the control that had focus can hand it to its counterpart and keyboard users stay where they were.
 */
function keepFocus(view: EditorView): void {
  const active = view.dom.ownerDocument.activeElement
  const part = active instanceof HTMLElement && active.closest('.cm-compare-popover') ? active.dataset['part'] : undefined
  if (!part) return
  const popovers = view.dom.querySelectorAll<HTMLElement>('.cm-compare-popover')
  popovers[popovers.length - 1]?.querySelector<HTMLElement>(`[data-part="${part}"]`)?.focus()
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = className
  if (text) node.textContent = text
  return node
}

function popover(view: EditorView, change: LineChange, index: number, value: CompareState): HTMLElement {
  const host = view.state.facet(compareHost), root = element('div', 'cm-compare-popover')
  root.setAttribute('role', 'dialog'); root.setAttribute('aria-label', translate('对比修改前后'))
  const head = element('div', 'cm-compare-head')
  if (host) {
    const label = element('label', 'cm-compare-choice', translate('对比'))
    const select = element('select', 'cm-compare-select')
    select.dataset['part'] = 'select'
    for (const option of host.options()) {
      const item = element('option', '', option.label); item.value = option.id; select.append(item)
    }
    select.value = host.current()
    select.addEventListener('change', () => host.choose(select.value))
    label.append(select); head.append(label)
  }
  const flip = element('button', 'cm-compare-flip', translate('来回对比'))
  flip.type = 'button'; flip.dataset['part'] = 'flip'; flip.title = translate('在原位置切换显示旧版和新版；按住 Alt 也可临时查看旧版')
  flip.setAttribute('aria-pressed', String(value.preview === index))
  flip.addEventListener('click', () => view.dispatch({ effects: previewChange.of(value.preview === index ? { index: null, sticky: false } : { index, sticky: true }) }))
  const revert = element('button', 'cm-compare-revert', translate('换回旧版'))
  revert.type = 'button'; revert.dataset['part'] = 'revert'
  revert.disabled = view.state.readOnly
  revert.addEventListener('click', () => {
    const baseline = view.state.field(compareField).baseline
    if (baseline === null || view.state.readOnly) return
    view.dispatch({ changes: revertChange(view.state.doc.toString(), baseline, change), userEvent: 'input.revert', scrollIntoView: true })
    view.focus()
  })
  const close = element('button', 'cm-compare-close', '×')
  close.type = 'button'; close.dataset['part'] = 'close'; close.setAttribute('aria-label', translate('关闭对比')); close.title = translate('关闭对比')
  close.addEventListener('click', () => { view.dispatch({ effects: openChange.of(null) }); view.focus() })
  head.append(flip, revert, close)
  root.append(head, side('旧', change, 'removed'), side('新', change, 'added'))
  // The editor's own Escape and Alt handlers do not see keys typed while focus is in the popover.
  root.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return
    event.preventDefault(); view.dispatch({ effects: openChange.of(null) }); view.focus()
  })
  root.addEventListener('keyup', event => {
    const state = view.state.field(compareField)
    if (event.key === 'Alt' && state.preview !== null && !state.sticky) view.dispatch({ effects: previewChange.of({ index: null, sticky: false }) })
  })
  return root
}

/** One side of the comparison: the shared words plus only that side's own changes, so each reads as a sentence. */
function side(tag: '旧' | '新', change: LineChange, own: 'removed' | 'added'): HTMLElement {
  const { before, after } = change, row = element('div', 'cm-compare-row'), text = element('div', 'cm-compare-text')
  row.append(element('span', 'cm-compare-tag', translate(tag)), text)
  const clipped = before.length > POPOVER_CHARS || after.length > POPOVER_CHARS
  for (const piece of wordDiff(before.slice(0, POPOVER_CHARS), after.slice(0, POPOVER_CHARS))) {
    if (piece.kind === 'same') text.append(document.createTextNode(piece.text))
    else if (piece.kind === own) text.append(element(own === 'removed' ? 'del' : 'ins', `cm-compare-${own}`, piece.text))
  }
  if (!text.childNodes.length) text.append(element('span', 'cm-compare-empty', own === 'removed'
    ? emptySide(change.toA - change.fromA, '（旧版没有这几行）') : emptySide(change.toB - change.fromB, '（这几行已删除）')))
  if (clipped) text.append(element('span', 'cm-compare-empty', ' …'))
  return row
}

/** The change under the cursor, or the one whose popover is open. */
function activeChange(state: EditorState): number | null {
  const value = state.field(compareField)
  if (value.open !== null) return value.open
  const index = changeAtLine(value.changes, state.doc.lines, state.doc.lineAt(state.selection.main.head).number)
  return index < 0 ? null : index
}

const ESCAPE = keymap.of([{ key: 'Escape', run: view => {
  if (view.state.field(compareField).open === null) return false
  view.dispatch({ effects: openChange.of(null) }); return true
} }])

const altPreview = EditorView.domEventHandlers({
  keydown(event, view) {
    if (event.key !== 'Alt' || event.repeat || view.state.field(compareField).sticky) return false
    const index = activeChange(view.state)
    if (index === null) return false
    view.dispatch({ effects: previewChange.of({ index, sticky: false }) })
    event.preventDefault()
    return true
  },
  keyup(event, view) {
    const value = view.state.field(compareField)
    if (event.key !== 'Alt' || value.sticky || value.preview === null) return false
    view.dispatch({ effects: previewChange.of({ index: null, sticky: false }) })
    event.preventDefault()
    return true
  },
  blur(_event, view) {
    const value = view.state.field(compareField)
    if (value.preview !== null && !value.sticky) view.dispatch({ effects: previewChange.of({ index: null, sticky: false }) })
    return false
  }
})

export function compareExtension(host: CompareHost): Extension {
  return [compareHost.of(host), compareField, ESCAPE, altPreview,
    gutter({ class: 'cm-compare-gutter', markers: view => markers(view.state),
      lineMarkerChange: update => update.startState.field(compareField) !== update.state.field(compareField),
      domEventHandlers: { mousedown(view, line) {
        const index = changeAtLine(view.state.field(compareField).changes, view.state.doc.lines, view.state.doc.lineAt(line.from).number)
        if (index < 0) return false
        view.dispatch({ effects: openChange.of(view.state.field(compareField).open === index ? null : index) })
        return true
      } } })]
}
