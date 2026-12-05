import { describe, expect, it, vi } from 'vitest'
import { EditorState, Text } from '@codemirror/state'
import { diffSequences, wordDiff, wordTokens } from '../src/shared/sequence-diff'
import { changeAtLine, changeRange, compareChanges, compareExtension, lineChanges, revertChange, setCompareBaseline } from '../src/renderer/editor-compare'
import { CompareBaseline } from '../src/renderer/compare-baseline'
import type { RevisionEntry } from '../src/shared/workspace-contracts'

describe('diffSequences', () => {
  it('reports nothing for equal input and one chunk per changed stretch', () => {
    expect(diffSequences(['a', 'b'], ['a', 'b'])).toEqual([])
    expect(diffSequences(['a', 'b', 'c', 'd'], ['a', 'X', 'c', 'd', 'e'])).toEqual([
      { fromA: 1, toA: 2, fromB: 1, toB: 2 }, { fromA: 4, toA: 4, fromB: 4, toB: 5 }])
    expect(diffSequences(['a', 'b', 'c'], ['a', 'c'])).toEqual([{ fromA: 1, toA: 2, fromB: 1, toB: 1 }])
  })
  it('falls back to one chunk for the middle when the table would be too large', () => {
    expect(diffSequences(['p', 'x', 'y', 's'], ['p', 'y', 'x', 's'], 4)).toEqual([{ fromA: 1, toA: 3, fromB: 1, toB: 3 }])
  })
})

describe('wordDiff', () => {
  it('keeps shared words and marks only the changed ones, in English and Chinese', () => {
    expect(wordDiff('which is much faster than previous methods.', 'which is 2x faster than the baseline.')).toEqual([
      { kind: 'same', text: 'which is ' }, { kind: 'removed', text: 'much' }, { kind: 'added', text: '2x' },
      { kind: 'same', text: ' faster than ' }, { kind: 'removed', text: 'previous methods' }, { kind: 'added', text: 'the baseline' },
      { kind: 'same', text: '.' }])
    expect(wordTokens('求解器收敛')).toEqual(['求', '解', '器', '收', '敛'])
    expect(wordDiff('求解器收敛很快', '求解器收敛较快')).toEqual([
      { kind: 'same', text: '求解器收敛' }, { kind: 'removed', text: '很' }, { kind: 'added', text: '较' }, { kind: 'same', text: '快' }])
  })
})

const BASE = ['\\section{Results}', 'The solver converges in 40 steps,', 'which is much faster than previous methods.', 'Old closing line.', 'End.'].join('\n')
const NOW = ['\\section{Results}', 'The solver converges in 40 steps,', 'which is 2x faster than the baseline.', 'A brand new line.', 'End.', 'Appendix.'].join('\n')

describe('lineChanges and revertChange', () => {
  it('finds changed, added and deleted lines with both sides\' text', () => {
    const changes = lineChanges(BASE, NOW)
    expect(changes.map(({ fromB, toB, before, after }) => ({ fromB, toB, before, after }))).toEqual([
      { fromB: 2, toB: 4, before: 'which is much faster than previous methods.\nOld closing line.', after: 'which is 2x faster than the baseline.\nA brand new line.' },
      { fromB: 5, toB: 6, before: '', after: 'Appendix.' }])
  })

  it('puts back exactly the old lines of one change and leaves the rest alone', () => {
    const [sentence, appendix] = lineChanges(BASE, NOW)
    const apply = (doc: string, edit: { from: number; to: number; insert: string }): string => doc.slice(0, edit.from) + edit.insert + doc.slice(edit.to)
    expect(apply(NOW, revertChange(NOW, BASE, appendix!))).toBe(NOW.replace('\nAppendix.', ''))
    const reverted = apply(NOW, revertChange(NOW, BASE, sentence!))
    expect(reverted).toBe(BASE + '\nAppendix.')
    expect(lineChanges(BASE, reverted)).toHaveLength(1)
  })

  it('restores deleted lines, including at the start and the end of the file', () => {
    for (const [before, after] of [['a\nb\nc', 'a\nc'], ['a\nb\nc', 'b\nc'], ['a\nb\nc', 'a\nb'], ['a\nb', ''], ['', 'x\ny']]) {
      let doc = after!
      for (const change of lineChanges(before!, after!).reverse()) {
        const edit = revertChange(doc, before!, change)
        doc = doc.slice(0, edit.from) + edit.insert + doc.slice(edit.to)
      }
      expect(doc, `${JSON.stringify(before)} <- ${JSON.stringify(after)}`).toBe(before)
    }
  })

  it('places markers on changed lines and a deletion on the line after it', () => {
    const doc = Text.of(NOW.split('\n')), changes = lineChanges(BASE, NOW)
    expect(changeRange(doc, changes[0]!)).toEqual({ from: doc.line(3).from, to: doc.line(4).to })
    expect([1, 2, 3, 4, 5, 6].map(line => changeAtLine(changes, doc.lines, line))).toEqual([-1, -1, 0, 0, -1, 1])
    const deletion = lineChanges('a\nb\nc', 'a\nc')
    expect(changeAtLine(deletion, 2, 2)).toBe(0)
    expect(changeRange(Text.of(['a', 'c']), deletion[0]!)).toEqual({ from: 2, to: 2 })
  })
})

describe('compare field', () => {
  it('compares a CRLF baseline line by line, not as one changed block', () => {
    const host = { options: () => [], current: () => 'saved', choose: () => undefined }
    let state = EditorState.create({ doc: 'a\nb\nc', extensions: compareExtension(host) })
    state = state.update({ effects: setCompareBaseline.of('a\r\nB\r\nc') }).state
    expect(compareChanges(state).map(({ fromB, toB, before }) => ({ fromB, toB, before }))).toEqual([{ fromB: 1, toB: 2, before: 'B' }])
  })
})

describe('CompareBaseline', () => {
  const entry = (id: string, path: string): RevisionEntry =>
    ({ id, path, author: 'leo', date: '2026-12-05T06:00:00.000Z', kind: 'save', summary: '', beforeRevision: null, afterRevision: id })
  function make() {
    const buffer = { path: 'main.tex', savedContent: 'v1' }
    const api = { revisions: vi.fn(async () => [entry('h2', 'main.tex'), entry('x', 'other.tex'), entry('h1', 'main.tex')]),
      revisionDetail: vi.fn(async (id: string) => ({ entry: entry(id, 'main.tex'), before: null, after: `text-${id}` })) }
    const sink = { baseline: vi.fn(), refresh: vi.fn(), notify: vi.fn() }
    return { buffer, api, sink, host: new CompareBaseline(api, () => buffer, sink) }
  }

  it('compares with the last save by default and follows each save', () => {
    const { buffer, sink, host } = make()
    host.sync()
    expect(sink.baseline).toHaveBeenLastCalledWith('v1')
    buffer.savedContent = 'v2'; host.sync()
    expect(sink.baseline).toHaveBeenLastCalledWith('v2')
    expect(host.current()).toBe('saved')
  })

  it('can keep comparing with the file as it was opened, and resets when another file opens', () => {
    const { buffer, sink, host } = make()
    host.sync(); host.choose('opened')
    buffer.savedContent = 'v2'; host.sync()
    expect(sink.baseline).toHaveBeenLastCalledWith('v1')
    Object.assign(buffer, { path: 'intro.tex', savedContent: 'i1' }); host.sync()
    expect(host.current()).toBe('saved'); expect(sink.baseline).toHaveBeenLastCalledWith('i1')
  })

  it('offers this file\'s own history once asked and compares with a chosen version', async () => {
    const { api, sink, host } = make()
    host.sync()
    expect(host.options().map(option => option.id)).toEqual(['saved', 'opened'])
    await vi.waitFor(() => expect(sink.refresh).toHaveBeenCalled())
    expect(host.options().map(option => option.id)).toEqual(['saved', 'opened', 'h2', 'h1'])
    expect(api.revisions).toHaveBeenCalledTimes(1)
    host.choose('h1')
    await vi.waitFor(() => expect(sink.baseline).toHaveBeenLastCalledWith('text-h1'))
    expect(host.current()).toBe('h1')
  })

  it('drops a history reply that arrives after switching files', async () => {
    const { buffer, api, sink, host } = make()
    let finish!: (value: unknown) => void
    api.revisionDetail.mockImplementationOnce(() => new Promise(done => { finish = done }) as never)
    host.sync(); host.choose('h1')
    Object.assign(buffer, { path: 'intro.tex', savedContent: 'i1' }); host.sync()
    finish({ entry: entry('h1', 'main.tex'), before: null, after: 'late' }); await Promise.resolve(); await Promise.resolve()
    expect(sink.baseline).toHaveBeenLastCalledWith('i1')
  })

  it('keeps the latest pick when an earlier history read finishes after it', async () => {
    const { api, sink, host } = make()
    let finish!: (value: unknown) => void
    api.revisionDetail.mockImplementationOnce(() => new Promise(done => { finish = done }) as never)
    host.sync(); host.choose('h1'); host.choose('saved')
    finish({ entry: entry('h1', 'main.tex'), before: null, after: 'late' }); await Promise.resolve(); await Promise.resolve()
    expect(host.current()).toBe('saved'); expect(sink.baseline).toHaveBeenLastCalledWith('v1')
  })

  it('rebuilds the menu after a failed history read so it shows what is really compared', async () => {
    const { api, sink, host } = make()
    api.revisionDetail.mockRejectedValueOnce(new Error('gone'))
    host.sync(); host.choose('h1')
    await vi.waitFor(() => expect(sink.notify).toHaveBeenCalled())
    expect(sink.refresh).toHaveBeenCalled(); expect(host.current()).toBe('saved')
  })

  it('tries to load the history list again after it failed once', async () => {
    const { api, host } = make()
    api.revisions.mockRejectedValueOnce(new Error('offline'))
    host.sync(); host.options()
    await vi.waitFor(() => expect(api.revisions).toHaveBeenCalledTimes(1))
    await Promise.resolve()
    host.options()
    expect(api.revisions).toHaveBeenCalledTimes(2)
  })

  it('sends no comparison when no file is open', () => {
    const { buffer, sink, host } = make()
    buffer.path = ''; host.sync()
    expect(sink.baseline).toHaveBeenLastCalledWith(null)
  })
})
