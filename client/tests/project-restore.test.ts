import { describe, expect, it, vi } from 'vitest'
import type { RevisionEntry } from '../src/shared/workspace-contracts'
import { applyProjectRestore, listPaths, planProjectRestore, preflightRestore, projectRestorePoint, RESTORE_BYTES } from '../src/main/workspace/project-restore'

const entry = (id: string, path: string): RevisionEntry =>
  ({ id, path, author: 'A', date: '2026-12-01T00:00:00.000Z', kind: 'save', summary: '', beforeRevision: null, afterRevision: id })
// Newest first, as WorkspaceVersions.list() returns: main.tex has a newer save (m2) after the chosen point (c1).
const HISTORY = [entry('m2', 'main.tex'), entry('n1', 'new.tex'), entry('c1', 'ch1.tex'), entry('m1', 'main.tex'), entry('git:x', 'refs.bib')]

describe('projectRestorePoint', () => {
  it('takes each file\'s newest record at or before the chosen one and lists files that only have newer records', () => {
    const point = projectRestorePoint(HISTORY, 'c1')
    expect(point.entry.id).toBe('c1')
    expect(point.targets.map(target => target.id)).toEqual(['c1', 'm1', 'git:x'])
    expect(point.untracked).toEqual(['new.tex'])
  })

  it('treats the newest record as the current state and the oldest as a near-empty one', () => {
    expect(projectRestorePoint(HISTORY, 'm2').targets.map(target => target.id)).toEqual(['m2', 'n1', 'c1', 'git:x'])
    const oldest = projectRestorePoint(HISTORY, 'git:x')
    expect(oldest.targets.map(target => target.id)).toEqual(['git:x'])
    expect(oldest.untracked).toEqual(['ch1.tex', 'main.tex', 'new.tex'])
  })

  it('rejects an id that is no longer listed', () => {
    expect(() => projectRestorePoint(HISTORY, 'missing')).toThrow('不在历史中')
  })
})

describe('planProjectRestore', () => {
  const detail = vi.fn(async (id: string) => ({ entry: HISTORY.find(value => value.id === id)!, before: null, after: `body-${id}` }))

  it('splits targets into files to write, files already matching and files missing now', async () => {
    const read = vi.fn(async (path: string) => path === 'refs.bib' ? null
      : { path, content: path === 'ch1.tex' ? 'body-c1' : 'edited', revision: `rev-${path}` })
    const plan = await planProjectRestore(projectRestorePoint(HISTORY, 'c1'), { detail, read })
    expect(plan.changes).toEqual([{ path: 'main.tex', content: 'body-m1', revision: 'rev-main.tex' }])
    expect(plan.unchanged).toBe(1)
    expect(plan.missing).toEqual(['refs.bib'])
  })

  it('refuses a history detail that belongs to another record or file', async () => {
    const wrong = vi.fn(async () => ({ entry: entry('c1', 'other.tex'), before: null, after: 'x' }))
    const read = vi.fn(async (path: string) => ({ path, content: 'edited', revision: 'changed' }))
    await expect(planProjectRestore(projectRestorePoint(HISTORY, 'c1'), { detail: wrong, read })).rejects.toThrow('不一致')
  })

  it('reads no history for a file whose bytes already hash to the recorded version', async () => {
    detail.mockClear()
    // afterRevision is the record id in these fixtures: ch1.tex and refs.bib already match, main.tex differs.
    const read = vi.fn(async (path: string) => ({ path, content: 'x', revision: { 'ch1.tex': 'c1', 'refs.bib': 'git:x' }[path] ?? 'other' }))
    const plan = await planProjectRestore(projectRestorePoint(HISTORY, 'c1'), { detail, read })
    expect(detail.mock.calls.map(call => call[0])).toEqual(['m1'])
    expect(plan.unchanged).toBe(2)
    expect(plan.changes.map(change => change.path)).toEqual(['main.tex'])
  })

  it('names the file when reading it fails for another reason than being missing', async () => {
    const read = vi.fn(async (path: string) => { if (path === 'ch1.tex') throw new Error('EACCES'); return null })
    await expect(planProjectRestore(projectRestorePoint(HISTORY, 'c1'), { detail, read })).rejects.toThrow('读取 ch1.tex 失败，未恢复任何文件：EACCES')
  })

  it('refuses to hold more recorded text than one project may have', async () => {
    const big = 'x'.repeat(RESTORE_BYTES / 2 + 1)
    const huge = vi.fn(async (id: string) => ({ entry: HISTORY.find(value => value.id === id)!, before: null, after: big }))
    const read = vi.fn(async (path: string) => ({ path, content: 'small', revision: 'other' }))
    await expect(planProjectRestore(projectRestorePoint(HISTORY, 'c1'), { detail: huge, read })).rejects.toThrow('超过 128 MiB')
  })
})

describe('preflightRestore', () => {
  const plan = { point: projectRestorePoint(HISTORY, 'c1'), unchanged: 0, missing: [],
    changes: [{ path: 'main.tex', content: 'a', revision: 'r1' }, { path: 'ch1.tex', content: 'b', revision: 'r2' }] }

  it('passes when every file is still as planned and stops at the first that changed or vanished', async () => {
    const same = vi.fn(async (path: string) => ({ path, content: '', revision: path === 'main.tex' ? 'r1' : 'r2' }))
    await expect(preflightRestore(plan, { read: same })).resolves.toBeUndefined()
    const changed = vi.fn(async (path: string) => ({ path, content: '', revision: path === 'main.tex' ? 'r1' : 'r9' }))
    await expect(preflightRestore(plan, { read: changed })).rejects.toThrow('确认期间 ch1.tex 已变化')
    await expect(preflightRestore(plan, { read: async () => null })).rejects.toThrow('确认期间 main.tex 已变化')
  })
})

describe('applyProjectRestore', () => {
  const point = projectRestorePoint(HISTORY, 'c1')
  const plan = { point, unchanged: 0, missing: [], changes: [
    { path: 'main.tex', content: 'a', revision: 'r1' }, { path: 'ch1.tex', content: 'b', revision: 'r2' }, { path: 'refs.bib', content: 'c', revision: 'r3' }] }

  it('writes in order and reports every outcome', async () => {
    const written = vi.fn()
    const result = await applyProjectRestore(plan, async change => ({ path: change.path, content: change.content, revision: 'new' }), written)
    expect(result).toEqual({ restored: ['main.tex', 'ch1.tex', 'refs.bib'], unchanged: 0, missing: [], untracked: ['new.tex'] })
    expect(written).toHaveBeenCalledWith(['main.tex', 'ch1.tex', 'refs.bib'])
  })

  it('stops at the first failure without touching later files', async () => {
    const write = vi.fn(async (change: { path: string; content: string }) => {
      if (change.path === 'ch1.tex') throw new Error('保存冲突')
      return { path: change.path, content: change.content, revision: 'new' }
    })
    const written = vi.fn()
    await expect(applyProjectRestore(plan, write, written)).rejects.toThrow('项目恢复在 ch1.tex 处停止，已恢复 1 个文件，之后的文件没有写入：保存冲突')
    expect(write).toHaveBeenCalledTimes(2)
    expect(written).toHaveBeenCalledWith(['main.tex', 'ch1.tex'])
  })

  it('counts nothing as restored when the first write fails, but still has that file re-read', async () => {
    const written = vi.fn()
    await expect(applyProjectRestore(plan, async () => { throw new Error('锁超时') }, written)).rejects.toThrow('已恢复 0 个文件')
    expect(written).toHaveBeenCalledWith(['main.tex'])
  })
})

describe('listPaths', () => {
  it('lists up to eight paths and then only how many more', () => {
    expect(listPaths(['a', 'b'])).toBe('a, b')
    const ten = Array.from({ length: 10 }, (_, i) => `f${i}.tex`)
    expect(listPaths(ten)).toBe('f0.tex, f1.tex, f2.tex, f3.tex, f4.tex, f5.tex, f6.tex, f7.tex … (+2)')
  })
})
