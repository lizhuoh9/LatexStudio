import type { DocumentSnapshot, ProjectRestoreResult, RevisionDetail, RevisionEntry } from '../../shared/workspace-contracts'

/** What "restore the project to this version" means for per-file history: every file goes back to its newest record at
 * or before the chosen one. Files with records only after it are kept as they are; nothing is deleted.
 */
export interface ProjectRestorePoint {
  entry: RevisionEntry
  /** The newest record at or before the chosen one, one per file. */
  targets: RevisionEntry[]
  /** Files whose every listed record is newer than the chosen one. */
  untracked: string[]
}

/** `entries` must be newest first, as WorkspaceVersions.list() returns them. Local records and Git commits are merged by
 * their own dates, so "at or before" follows that order: a commit made on another computer with a skewed clock can sort
 * on the other side of a local save. The confirmation lists every file, so the user sees the result before anything is written.
 */
export function projectRestorePoint(entries: readonly RevisionEntry[], id: string): ProjectRestorePoint {
  const at = entries.findIndex(entry => entry.id === id)
  if (at < 0) throw new Error('所选版本已不在历史中，请刷新后重试。')
  const targets = new Map<string, RevisionEntry>(), newer = new Set<string>()
  for (const [index, entry] of entries.entries()) {
    if (index < at) newer.add(entry.path)
    else if (!targets.has(entry.path)) targets.set(entry.path, entry)
  }
  return { entry: entries[at]!, targets: [...targets.values()], untracked: [...newer].filter(path => !targets.has(path)).sort() }
}

interface RestoreChange { path: string; content: string; revision: string }
export interface ProjectRestorePlan { point: ProjectRestorePoint; changes: RestoreChange[]; unchanged: number; missing: string[] }

export interface ProjectRestoreSource {
  detail(id: string): Promise<RevisionDetail>
  read(path: string): Promise<DocumentSnapshot | null>
}

/** Same bound as one project's text in history: a restore never holds more recorded text than that in memory. */
export const RESTORE_BYTES = 128 * 1024 * 1024

async function readCurrent(source: Pick<ProjectRestoreSource, 'read'>, path: string): Promise<DocumentSnapshot | null> {
  try { return await source.read(path) }
  catch (error) { throw new Error(`读取 ${path} 失败，未恢复任何文件：${error instanceof Error ? error.message : String(error)}`) }
}

/** Read-only: compares each target with the file now on disk. A file whose bytes already hash to the recorded version
 * needs no history read, so only files that really differ cost a detail lookup (a Git one walks commits again).
 */
export async function planProjectRestore(point: ProjectRestorePoint, source: ProjectRestoreSource): Promise<ProjectRestorePlan> {
  const changes: RestoreChange[] = [], missing: string[] = []
  let unchanged = 0, bytes = 0
  for (const target of point.targets) {
    const current = await readCurrent(source, target.path)
    if (!current) { missing.push(target.path); continue }
    if (current.revision === target.afterRevision) { unchanged++; continue }
    const detail = await source.detail(target.id)
    if (detail.entry.id !== target.id || detail.entry.path !== target.path) throw new Error('历史记录与所选文件不一致，请刷新后重试。')
    if (current.content === detail.after) { unchanged++; continue }
    bytes += Buffer.byteLength(detail.after)
    if (bytes > RESTORE_BYTES) throw new Error('要恢复的文本超过 128 MiB，未恢复。请改为逐个文件回退。')
    changes.push({ path: target.path, content: detail.after, revision: current.revision })
  }
  return { point, changes, unchanged, missing: missing.sort() }
}

/** Run after the confirmation: if any file changed while the dialog was open, stop before writing anything. */
export async function preflightRestore(plan: ProjectRestorePlan, source: Pick<ProjectRestoreSource, 'read'>): Promise<void> {
  for (const change of plan.changes) {
    const current = await readCurrent(source, change.path)
    if (current?.revision !== change.revision) throw new Error(`确认期间 ${change.path} 已变化，未恢复任何文件。请重新操作。`)
  }
}

export type RestoreWrite = (change: RestoreChange) => Promise<DocumentSnapshot>

/** Writes one file at a time, each with its own compare-and-swap; stops at the first failure and says what was done. */
export async function applyProjectRestore(plan: ProjectRestorePlan, write: RestoreWrite,
  written: (paths: string[]) => void): Promise<ProjectRestoreResult> {
  const restored: string[] = []
  try {
    for (const change of plan.changes) restored.push((await write(change)).path)
  } catch (error) {
    const stopped = plan.changes[restored.length]?.path ?? ''
    // The failed save may still have reached the disk (a failed read-back), so the editor re-reads that file too.
    written(stopped ? [...restored, stopped] : restored)
    throw new Error(`项目恢复在 ${stopped} 处停止，已恢复 ${restored.length} 个文件，之后的文件没有写入：${error instanceof Error ? error.message : String(error)}`)
  }
  if (restored.length) written(restored)
  return { restored, unchanged: plan.unchanged, missing: plan.missing, untracked: plan.point.untracked }
}

const LISTED = 8
/** Lists at most eight paths, then how many more, with no words to translate, so the confirmation stays readable. */
export function listPaths(paths: readonly string[]): string {
  return paths.length > LISTED ? `${paths.slice(0, LISTED).join(', ')} … (+${paths.length - LISTED})` : paths.join(', ')
}
