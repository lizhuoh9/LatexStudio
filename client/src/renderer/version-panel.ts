import type { ProjectInfo, ProjectRestoreResult, RevisionDetail, RevisionEntry, WorkspaceApi } from '../shared/workspace-contracts'
import type { Dialogs } from './dialogs'
import type { Documents } from './documents'
import { button, element, text } from './dom'
import { readableError } from './editor-model'
import type { RunAction } from './sync-panel'
import { HistoryComparison } from './history-comparison'
import { intlLocale, translate } from '../shared/i18n'
import { uiText, uiAttribute, uiFormattedText, uiFormattedAttribute } from './i18n-dom'

const KIND = { create: '创建', save: '保存修改', restore: '回退', external: '外部更改' }
const MAX_ENTRIES = 300
const RESTORE_BUTTONS = ['revision-restore', 'revision-restore-project']
/** Files whose newest record is compared with the disk when History opens. */
const CURRENT_CHECKS = 30
const RESTORE_AND_NAVIGATE = [...RESTORE_BUTTONS, 'revision-previous-change', 'revision-next-change']

function author(entry: RevisionEntry): string {
  if (entry.kind === 'external') return '作者未知'
  return entry.id.startsWith('git:') ? `提交作者：${entry.author}` : entry.author
}
function newestFirst(a: RevisionEntry, b: RevisionEntry): number {
  const left = Date.parse(a.date), right = Date.parse(b.date)
  if (Number.isFinite(left) && Number.isFinite(right)) return right - left
  return Number.isFinite(left) ? -1 : Number.isFinite(right) ? 1 : 0
}
function timestamp(date: string): string {
  const value = new Date(date)
  return Number.isFinite(value.getTime()) ? value.toLocaleString(intlLocale()) : date || translate('时间未知')
}

export class VersionPanel {
  private detail: RevisionDetail | null = null
  private entries: RevisionEntry[] = []
  private project: ProjectInfo | null = null
  private epoch = 0
  private closing = false
  private selectedId = ''
  private buttons = new Map<string, HTMLButtonElement>()
  /** Records whose content is exactly what their file holds now; shown with a small “当前” tag. */
  private currentIds = new Set<string>()
  private comparison = new HistoryComparison(element('history-source'))
  private selectedPath = ''
  private rowEpoch = 0
  private unsubscribe: () => void

  constructor(private api: WorkspaceApi, private documents: Documents, private dialogs: Dialogs,
    private run: RunAction, private notify: (message: string) => void, private onRestored: () => void = () => undefined) {
    button('revision-refresh', () => run('读取共享文件历史', () => this.refresh()))
    button('revision-restore', () => run('回退所选文件版本', () => this.reported(() => this.restore()), true))
    button('revision-restore-project', () => run('将项目恢复至此版本', () => this.reported(() => this.restoreProject()), true))
    element('revision-from').addEventListener('change', () => run('读取比较起点', () => this.compareFrom()))
    button('revision-previous-change', () => { if (!this.closing) this.comparison.move(-1) })
    button('revision-next-change', () => { if (!this.closing) this.comparison.move(1) })
    this.unsubscribe = api.onEvent((event) => {
      if (event.kind !== 'close-state' && event.kind !== 'close-request') return
      this.closing = event.kind === 'close-request' || event.closing
      this.epoch++
      this.clear(this.closing ? '正在关闭…' : '请选择版本。')
    })
  }

  /** Invalidates old reads/selections immediately; never fetches, writes or changes a draft. */
  projectChanged(): void {
    this.epoch++; this.outcome(null)
    this.project = this.documents.project
    this.entries = []; this.buttons.clear(); this.selectedPath = ''; this.rowEpoch++
    element('revision-files').replaceChildren()
    element('revision-list').replaceChildren()
    this.clear(this.project ? '请选择版本。' : '请先打开项目。')
  }

  private current(project: ProjectInfo | null, epoch: number): boolean {
    return !this.closing && !!project && project === this.documents.project && epoch === this.epoch
  }

  async refresh(): Promise<void> {
    if (this.closing) return
    const project = this.documents.project, epoch = ++this.epoch
    this.project = project
    this.entries = []; this.buttons.clear()
    this.clear(project ? '正在读取历史…' : '请先打开项目。')
    element('revision-list').replaceChildren()
    if (!project) return
    try {
      const entries = await this.api.revisions()
      if (!this.current(project, epoch)) return
      this.entries = entries.slice(0, MAX_ENTRIES).sort(newestFirst)
      this.currentIds.clear()
      this.renderEntries()
      this.renderFiles()
      await this.findCurrent(project, epoch)
      text('revision-status', entries.length ? `${entries.length} 条文件版本${entries.length > MAX_ENTRIES ? '，仅显示前 300 条' : ''}` : '暂无文件版本')
    } catch (error) {
      if (this.current(project, epoch)) text('revision-status', '历史读取失败，请重试。')
      throw error
    }
  }

  private renderEntries(): void {
    this.buttons.clear(); this.rowEpoch++
    element('revision-list').replaceChildren(...this.entries.filter(entry => !this.selectedPath || entry.path === this.selectedPath).map(entry => this.row(entry)))
    this.selection()
  }

  private row(entry: RevisionEntry): HTMLLIElement {
    const row = document.createElement('li'), open = document.createElement('button')
    row.className = 'revision-event'; open.type = 'button'; open.className = 'revision-entry'; open.dataset.revisionId = entry.id
    uiFormattedAttribute(open, 'title', () => `${entry.path} · ${translate(KIND[entry.kind])} · ${translate(author(entry))} · ${entry.date}\n${entry.summary}`)
    uiFormattedAttribute(open, 'aria-label', () => open.title)
    const metadata = document.createElement('span'), date = document.createElement('time'), who = document.createElement('span')
    metadata.className = 'revision-meta'; date.className = 'revision-time'; date.dateTime = entry.date
    uiFormattedText(date, () => timestamp(entry.date)); date.title = entry.date
    who.className = 'revision-author'
    if (entry.kind === 'external') uiText(who, '作者未知')
    else if (entry.id.startsWith('git:')) uiText(who, `提交 · ${entry.author}`)
    else who.textContent = entry.author
    uiAttribute(who, 'title', author(entry)); metadata.append(date, who)
    const changed = document.createElement('span'), path = document.createElement('span'), kind = document.createElement('span')
    changed.className = 'revision-file-row'; path.className = 'revision-path'; path.textContent = entry.path
    kind.className = 'revision-kind'; uiText(kind, KIND[entry.kind]); changed.append(path, kind)
    if (this.currentIds.has(entry.id)) { const tag = document.createElement('span'); tag.className = 'revision-current'; uiText(tag, '当前'); changed.append(tag) }
    const summary = document.createElement('span'); summary.className = 'revision-summary'; summary.textContent = entry.summary; summary.hidden = !entry.summary
    open.append(metadata, changed, summary); row.append(open); this.buttons.set(entry.id, open)
    const project = this.project, generation = this.rowEpoch
    open.addEventListener('click', () => {
      if (this.closing || generation !== this.rowEpoch || project !== this.documents.project || project !== this.project || !this.entries.includes(entry)) return
      this.run('读取版本差异', () => this.select(entry.id))
    })
    return row
  }

  private selection(): void {
    for (const [id, open] of this.buttons) {
      const selected = id === this.selectedId
      open.setAttribute('aria-current', selected ? 'true' : 'false')
      open.setAttribute('aria-pressed', String(selected)); open.disabled = this.closing
    }
  }

  private clear(message: string): void {
    this.detail = null; this.selectedId = ''; this.selection()
    text('revision-status', message)
    for (const id of ['revision-description', 'revision-selected-time', 'revision-diff-summary']) text(id, '')
    uiText(element('revision-file-name'), '选择右侧版本查看修改')
    this.comparison.clear()
    for (const id of RESTORE_AND_NAVIGATE) element<HTMLButtonElement>(id).disabled = true
    element<HTMLSelectElement>('revision-from').disabled = true
  }

  private async select(id: string): Promise<void> {
    if (this.closing || this.project !== this.documents.project) return
    const project = this.project, epoch = ++this.epoch
    this.clear('正在读取版本内容…'); this.outcome(null)
    const entry = this.entries.find(value => value.id === id)
    if (!entry) { text('revision-status', '请先刷新并选择一个文件版本。'); return }
    this.selectedId = id; this.selection()
    try {
      const detail = await this.api.revisionDetail(id)
      if (!this.current(project, epoch)) return
      if (detail.entry.id !== id || detail.entry.path !== entry.path) throw new Error('返回的版本与所选文件不一致，请刷新后重试。')
      this.detail = detail
      this.rangeOptions(detail)
      this.renderDetail(detail)
      await this.markCurrent(detail.entry, project, epoch)
    } catch (error) {
      if (this.current(project, epoch)) this.clear('版本读取失败；没有回退或覆盖任何文件。')
      throw error
    }
  }

  private renderDetail(detail: RevisionDetail): void {
    const { entry, before, after } = detail, result = this.comparison.show(before, after)
    uiFormattedText(element('revision-description'), () => `${entry.path} · ${translate(KIND[entry.kind])} · ${translate(author(entry))} · ${entry.date}\n${entry.summary}`)
    text('revision-file-name', entry.path); uiFormattedText(element('revision-selected-time'), () => timestamp(entry.date))
    uiFormattedText(element('revision-diff-summary'), () => (result.initial ? translate('初始记录，无前版可比较') : `+${result.added} / −${result.removed}`) + (result.truncated ? ' · ' + translate('仅显示部分内容') : ''))
    uiFormattedText(element('revision-status'), () => translate('所选版本') + ' · ' + timestamp(entry.date))
    for (const id of ['revision-previous-change', 'revision-next-change']) element<HTMLButtonElement>(id).disabled = !(result.added + result.removed)
    for (const id of RESTORE_BUTTONS) element<HTMLButtonElement>(id).disabled = false
  }

  /** Leaving History invalidates async reads without touching the current document or dirty flag. */
  exit(): void { this.epoch++; this.rowEpoch++; this.clear('请选择版本。'); this.outcome(null) }

  /** Tags each file's newest record when it is exactly the file as it is now (same bytes hash). Read-only. */
  private async findCurrent(project: ProjectInfo | null, epoch: number): Promise<void> {
    const newest = new Map<string, RevisionEntry>()
    for (const entry of this.entries) if (!newest.has(entry.path)) newest.set(entry.path, entry)
    for (const entry of [...newest.values()].slice(0, CURRENT_CHECKS)) {
      const current = await this.api.readFile(entry.path).catch(() => null)
      if (!this.current(project, epoch)) return
      if (current?.revision === entry.afterRevision) this.currentIds.add(entry.id)
    }
    if (this.currentIds.size) this.renderEntries()
  }

  /** Restoring the file to a record that is already its content would change nothing, so that button is off. */
  private async markCurrent(entry: RevisionEntry, project: ProjectInfo | null, epoch: number): Promise<void> {
    const current = await this.api.readFile(entry.path).catch(() => null)
    if (!this.current(project, epoch) || current?.revision !== entry.afterRevision) return
    element<HTMLButtonElement>('revision-restore').disabled = true
  }

  /** Shown under the restore buttons and kept until another version is chosen, unlike the brief corner notice. */
  private outcome(message: string | null, kind: 'info' | 'done' | 'error' = 'info'): void {
    const node = element('revision-restore-result')
    node.hidden = message === null
    node.dataset['kind'] = kind
    text('revision-restore-result', message ?? '')
  }

  /** Runs one restore; whatever stops it is also written under the buttons, then reported as before. */
  private async reported(action: () => Promise<void>): Promise<void> {
    try { await action() }
    catch (error) {
      if (!this.closing) this.outcome(translate('没有恢复：') + translate(readableError(error)), 'error')
      throw error
    }
  }
  dispose(): void { this.epoch++; this.rowEpoch++; this.closing = true; this.unsubscribe(); this.comparison.dispose() }

  private renderFiles(): void {
    const project = this.project, generation = this.rowEpoch
    const paths = ['', ...new Set(this.entries.map(entry => entry.path))]
    if (!paths.includes(this.selectedPath)) this.selectedPath = ''
    element('revision-files').replaceChildren(...paths.map(path => {
      const li = document.createElement('li'), open = document.createElement('button')
      open.type = 'button'; if (path) open.textContent = path; else uiText(open, '全部文件'); open.title = path
      open.setAttribute('aria-current', String(path === this.selectedPath)); open.disabled = this.closing
      open.addEventListener('click', () => {
        if (this.closing || generation !== this.rowEpoch || project !== this.project || project !== this.documents.project) return
        this.epoch++; this.selectedPath = path; this.clear('请选择右侧版本。'); this.renderEntries(); this.renderFiles()
      })
      li.append(open); return li
    }))
  }

  private rangeOptions(detail: RevisionDetail): void {
    const select = element<HTMLSelectElement>('revision-from')
    const index = this.entries.findIndex(entry => entry.id === detail.entry.id)
    const values = [{ id: '', label: '上一次修改' }, ...this.entries.slice(index + 1)
      .filter(entry => entry.path === detail.entry.path).map(entry => ({ id: entry.id, label: timestamp(entry.date) }))]
    select.replaceChildren(...values.map(value => {
      const option = document.createElement('option'); option.value = value.id
      const date = this.entries.find(entry => entry.id === value.id)?.date
      if (date) uiFormattedText(option, () => timestamp(date)); else uiText(option, value.label)
      return option
    }))
    select.value = ''; select.disabled = this.closing
  }

  private async compareFrom(): Promise<void> {
    const detail = this.detail, id = element<HTMLSelectElement>('revision-from').value
    if (!detail || this.closing || this.project !== this.documents.project) return
    if (!id) { this.epoch++; this.renderDetail(detail); return }
    const at = this.entries.findIndex(entry => entry.id === detail.entry.id)
    const source = this.entries.slice(at + 1).find(entry => entry.id === id && entry.path === detail.entry.path)
    if (at < 0 || !source) { this.clear('比较起点无效，请重新选择版本。'); return }
    const project = this.project, epoch = ++this.epoch
    for (const id of RESTORE_BUTTONS) element<HTMLButtonElement>(id).disabled = true
    this.comparison.clear()
    try {
      const older = await this.api.revisionDetail(source.id)
      if (!this.current(project, epoch)) return
      if (older.entry.id !== source.id || older.entry.path !== detail.entry.path) throw new Error('返回的比较版本不一致。')
      this.renderDetail({ ...detail, before: older.after })
    } catch (error) {
      if (this.current(project, epoch)) this.clear('比较读取失败；没有修改任何文件。')
      throw error
    }
  }

  private async saveDraft(project: ProjectInfo | null, epoch: number): Promise<boolean> {
    if (!this.documents.buffer.dirty) return true
    if (!await this.dialogs.confirm('先保存当前编辑草稿？', '回退前必须先保存当前草稿。取消会保留草稿且不回退；不会放弃未保存内容。')) return false
    if (!this.current(project, epoch) || !await this.documents.save()) return false
    if (this.documents.buffer.dirty) { this.notify('仍有未保存输入，已停止回退并保留草稿。'); return false }
    return true
  }

  private async restore(): Promise<void> {
    const detail = this.detail, project = this.project, epoch = this.epoch
    if (!detail || !this.current(project, epoch)) return
    if (!await this.saveDraft(project, epoch) || !this.current(project, epoch)) return
    const editVersion = this.documents.buffer.editVersion
    const current = await this.api.readFile(detail.entry.path)
    if (!this.current(project, epoch)) return
    const confirmed = await this.dialogs.confirm('仅回退此文件至所选版本？',
      `文件：${detail.entry.path}\n所选版本：${detail.entry.date}\n只替换此文件，不回退整个项目。回退会新增历史记录，旧版本仍保留。随后还需系统原生确认；文件若已变化，后端会拒绝覆盖。`)
    if (!confirmed) { this.outcome('已取消，文件未修改。'); return }
    if (!this.current(project, epoch)) return
    if (editVersion !== this.documents.buffer.editVersion || this.documents.buffer.dirty) {
      this.notify('确认期间草稿发生变化，已停止回退并保留草稿。'); return
    }
    const restored = await this.api.restoreRevision(detail.entry.id, current.revision)
    if (!this.current(project, epoch)) return
    await this.documents.refresh([restored.path])
    if (!this.current(project, epoch)) return
    await this.refresh()
    this.notify(`已回退文件 ${restored.path}；其他文件未回退，旧历史仍保留。`)
    this.onRestored()
  }

  /** The main process lists what will change and asks natively; here the draft is saved first and the result reported. */
  private async restoreProject(): Promise<void> {
    const detail = this.detail, project = this.project, epoch = this.epoch
    if (!detail || !this.current(project, epoch)) return
    if (!await this.saveDraft(project, epoch) || !this.current(project, epoch)) return
    let result: ProjectRestoreResult
    try { result = await this.api.restoreProject(detail.entry.id) }
    catch (error) {
      // A restore that stopped part way has already added records: show them, then report the original failure.
      if (this.current(project, epoch)) await this.refresh().catch(() => undefined)
      throw error
    }
    if (!this.current(project, epoch)) return
    if (result.restored.length) await this.documents.refresh(result.restored)
    if (!this.current(project, epoch)) return
    await this.refresh()
    const report = restoreReport(result)
    this.notify(report)
    if (result.restored.length) this.onRestored()
    else this.outcome(report)
  }
}

function restoreReport(result: ProjectRestoreResult): string {
  const parts = [result.restored.length ? translate(`已将 ${result.restored.length} 个文件恢复至所选版本，旧历史仍保留。`) : translate('当前项目与所选版本一致，没有文件需要恢复。')]
  if (result.untracked.length) parts.push(translate(`${result.untracked.length} 个文件在该版本之后才有记录，保持不动。`))
  if (result.missing.length) parts.push(translate(`${result.missing.length} 个文件当前已不存在，没有重建。`))
  return parts.join(' ')
}
