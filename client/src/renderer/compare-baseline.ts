import type { RevisionEntry, WorkspaceApi } from '../shared/workspace-contracts'
import { intlLocale, translate } from '../shared/i18n'
import type { CompareHost, CompareOption } from './editor-compare'

/** Earlier versions of the open file offered in the comparison menu. */
const HISTORY_OPTIONS = 10
interface BufferView { path: string; savedContent: string }
interface Sink { baseline(text: string | null): void; refresh(): void; notify(message: string): void }

/** Decides what the editor compares the open file with: the last save (default), the file as it was opened, or an
 * earlier version from this file's history. Never writes anything.
 */
export class CompareBaseline implements CompareHost {
  private path = ''
  private opened = ''
  private choice = 'saved'
  private history: CompareOption[] | null = null
  private texts = new Map<string, string>()
  private generation = 0
  /** Bumped by every choice, so a slow history read never overrides a later pick. */
  private pick = 0

  constructor(private api: Pick<WorkspaceApi, 'revisions' | 'revisionDetail'>, private buffer: () => BufferView, private sink: Sink) {}

  /** Call whenever the buffer may have changed file or been saved. */
  sync(): void {
    const buffer = this.buffer()
    if (buffer.path !== this.path) {
      this.path = buffer.path; this.opened = buffer.savedContent; this.choice = 'saved'
      this.history = null; this.texts.clear(); this.generation++
    }
    this.push()
  }

  options(): CompareOption[] {
    if (this.path && this.history === null) { this.history = []; void this.loadHistory(this.generation) }
    return [{ id: 'saved', label: translate('上次保存') }, { id: 'opened', label: translate('打开文件时') }, ...this.history ?? []]
  }

  current(): string { return this.choice }

  choose(id: string): void {
    const pick = ++this.pick
    if (id === 'saved' || id === 'opened' || this.texts.has(id)) { this.choice = id; this.push(); return }
    const generation = this.generation
    this.api.revisionDetail(id).then(detail => {
      if (generation !== this.generation || detail.entry.id !== id || detail.entry.path !== this.path) return
      this.texts.set(id, detail.after)
      if (pick === this.pick) { this.choice = id; this.push() }
    }, () => {
      if (generation !== this.generation || pick !== this.pick) return
      this.sink.notify(translate('读取这个历史版本失败，仍与上次保存比较。'))
      // The menu still shows the version that failed; rebuild it so it shows what is really compared.
      this.sink.refresh()
    })
  }

  private push(): void {
    if (!this.path) { this.sink.baseline(null); return }
    const text = this.choice === 'saved' ? this.buffer().savedContent : this.choice === 'opened' ? this.opened : this.texts.get(this.choice)
    this.sink.baseline(text ?? this.buffer().savedContent)
  }

  private async loadHistory(generation: number): Promise<void> {
    try {
      const entries = await this.api.revisions()
      if (generation !== this.generation) return
      this.history = entries.filter(entry => entry.path === this.path).slice(0, HISTORY_OPTIONS).map(option)
      this.sink.refresh()
    } catch {
      // Left unloaded, so the next time the menu opens it tries again.
      if (generation === this.generation) this.history = null
    }
  }
}

function option(entry: RevisionEntry): CompareOption {
  const date = new Date(entry.date)
  const when = Number.isFinite(date.getTime()) ? date.toLocaleString(intlLocale()) : entry.date
  return { id: entry.id, label: `${when} · ${entry.author}` }
}
