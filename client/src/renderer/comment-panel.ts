import type { CommentAnchor, CommentAuthor, CommentIdentity } from '../shared/comment-contracts'
import type { CommentThread } from '../shared/comment-threads'
import { intlLocale, translate } from '../shared/i18n'
import { element } from './dom'
import { uiAttribute, uiFormattedText, uiText } from './i18n-dom'

export type Placement =
  | { state: 'anchored'; page: number; x: number; y: number; width: number; height: number }
  | { state: 'stale'; line: number }
  | { state: 'pending' }
export interface CommentPanelItem { thread: CommentThread; placement: Placement }
export interface CommentPanelState {
  available: boolean
  items: CommentPanelItem[]
  identity: CommentIdentity
  unreadable: number
  draft: CommentAnchor | null
  active: string | null
}
export interface CommentPanelActions {
  submit(body: string): void
  cancel(): void
  reply(thread: string, body: string): void
  resolve(thread: string, resolved: boolean): void
  archive(thread: string, archived: boolean): void
  focus(thread: string): void
  source(thread: string): void
}

interface FocusedControl { thread: string; index: number; selector: string; start: number; end: number }
/** The two sub-pages of the list: open comments and comments marked as fixed. View-only, never persisted. */
type CommentTab = 'open' | 'resolved' | 'archived'
const TABS: readonly CommentTab[] = ['open', 'resolved', 'archived']
const tabOf = (thread: CommentThread): CommentTab => thread.archived ? 'archived' : thread.resolved ? 'resolved' : 'open'
const EMPTY_TAB: Record<CommentTab, string> = { open: '没有未解决的评论。', resolved: '还没有标记为已修改的评论。',
  archived: '还没有归档的评论。' }
/** The buttons that change a card's state; when one turns into another, focus stays in this slot. */
const STATE_ACTIONS = ['.comment-resolve', '.comment-reopen', '.comment-archive', '.comment-unarchive']
/** Cards drawn at once; a huge (possibly hostile) comment log must not build tens of thousands of DOM nodes. */
const MAX_CARDS = 500
const time = (at: string): string => {
  try { return new Intl.DateTimeFormat(intlLocale(), { dateStyle: 'short', timeStyle: 'short' }).format(new Date(at)) } catch { return at }
}
/** Display name only. A GitHub login is shown as written; a device signature is a fixed label plus a short id. */
export function authorName(author: CommentAuthor): string {
  return author.kind === 'github' ? `@${author.login}` : translate(`未登录用户 · ${author.device.slice(0, 6)}`)
}
function create<K extends keyof HTMLElementTagNameMap>(tag: K, className = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  return node
}
function label<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, source: string): HTMLElementTagNameMap[K] {
  const node = create(tag, className); uiText(node, source); return node
}
function action(className: string, source: string, handler: () => void, locked = true): HTMLButtonElement {
  const node = label('button', className, source)
  node.type = 'button'
  if (locked) node.setAttribute('data-lock', '')
  node.addEventListener('click', handler)
  return node
}

/** The comment list beside the PDF. Comment text, quotes and names are user content: shown literally, never translated. */
export class CommentPanel {
  private readonly list = element<HTMLOListElement>('comment-list')
  private readonly body = element<HTMLTextAreaElement>('comment-compose-body')
  private readonly replyDrafts = new Map<string, string>()
  private readonly replying = new Set<string>()
  /** Cards the user unfolded (or that were shown on request); every other card starts folded. View-only. */
  private readonly expanded = new Set<string>()
  private readonly cleanups: (() => void)[] = []
  private draft: CommentAnchor | null = null
  private active: string | null = null
  private tab: CommentTab = 'open'
  /** A thread the next render must show: switches to its sub-page and scrolls to it. */
  private revealing: string | null = null
  private last: CommentPanelState | null = null

  constructor(private readonly actions: CommentPanelActions) {
    for (const tab of TABS) {
      this.listen(this.tabButton(tab), 'click', () => this.select(tab))
      this.listen(this.tabButton(tab), 'keydown', event => this.tabKey(event as KeyboardEvent, tab))
    }
    this.listen(element('comment-compose-submit'), 'click', () => this.actions.submit(this.body.value))
    this.listen(element('comment-compose-cancel'), 'click', () => this.actions.cancel())
    this.listen(this.body, 'keydown', event => {
      const key = event as KeyboardEvent
      if (key.key === 'Escape') { key.preventDefault(); this.actions.cancel() }
      if (key.key === 'Enter' && (key.ctrlKey || key.metaKey)) { key.preventDefault(); this.actions.submit(this.body.value) }
    })
  }

  render(state: CommentPanelState): void {
    this.last = state
    const target = this.revealing ? state.items.find(item => item.thread.id === this.revealing) : undefined
    this.revealing = null
    if (target) { this.tab = tabOf(target.thread); this.expanded.add(target.thread.id) }
    const scrollTo = target?.thread.id ?? (state.active !== this.active ? state.active : null)
    const items = state.items.filter(item => tabOf(item.thread) === this.tab)
    this.tabs(state)
    this.summary(state, items.length)
    this.composer(state)
    const focused = this.focusedControl()
    this.list.replaceChildren(...items.slice(0, MAX_CARDS).map(item => this.card(item, state.active === item.thread.id)))
    if (focused) this.restoreFocus(focused)
    if (scrollTo) this.list.querySelector<HTMLElement>(`[data-thread="${scrollTo}"]`)?.scrollIntoView?.({ block: 'nearest' })
    this.active = state.active
  }

  /** Shows this thread's card on the next render, switching sub-page if it sits on the other one. */
  reveal(thread: string): void { this.revealing = thread }
  focusComposer(): void { this.body.focus() }
  clearReply(thread: string): void { this.replyDrafts.delete(thread); this.replying.delete(thread) }
  dispose(): void { for (const cleanup of this.cleanups.splice(0)) cleanup() }

  private listen(node: HTMLElement, type: string, handler: (event: Event) => void): void {
    node.addEventListener(type, handler)
    this.cleanups.push(() => node.removeEventListener(type, handler))
  }

  private tabButton(tab: CommentTab): HTMLButtonElement { return element<HTMLButtonElement>(`comment-tab-${tab}`) }

  private select(tab: CommentTab): void {
    if (tab === this.tab) return
    this.tab = tab
    if (this.last) this.render(this.last)
  }

  /** Arrow keys, Home and End move between the two sub-pages, as in an ordinary tab list. */
  private tabKey(event: KeyboardEvent, tab: CommentTab): void {
    const index = TABS.indexOf(tab)
    const next = event.key === 'ArrowRight' ? TABS[(index + 1) % TABS.length]
      : event.key === 'ArrowLeft' ? TABS[(index + TABS.length - 1) % TABS.length]
        : event.key === 'Home' ? TABS[0] : event.key === 'End' ? TABS[TABS.length - 1] : undefined
    if (!next) return
    event.preventDefault()
    this.select(next)
    this.tabButton(next).focus()
  }

  private tabs(state: CommentPanelState): void {
    const counts: Record<CommentTab, number> = { open: 0, resolved: 0, archived: 0 }
    for (const item of state.items) counts[tabOf(item.thread)] += 1
    const open = counts.open
    for (const tab of TABS) {
      const button = this.tabButton(tab), selected = tab === this.tab
      button.setAttribute('aria-selected', String(selected))
      button.tabIndex = selected ? 0 : -1
      element(`comment-${tab}-count`).textContent = String(counts[tab])
    }
    element('comment-count').textContent = open ? String(open) : ''
    // The icon button is named by its label alone, so the number beside the icon has to be in it.
    uiAttribute(element('comments-open'), 'aria-label', open ? `评论：${open} 条未解决` : '评论')
  }

  private summary(state: CommentPanelState, shown: number): void {
    const status = element('comment-status')
    const message = !state.available ? '打开论文项目后可使用评论。'
      : state.unreadable ? `${state.unreadable} 条评论记录无法读取（可能来自更新的版本或已损坏），原文件已保留，未做修改。`
        : shown > MAX_CARDS ? '评论较多，列表只显示前 500 条。'
          : !state.items.length && !state.draft ? '在 PDF 中选中文字，再点“添加评论”。'
            : state.items.length && !shown ? EMPTY_TAB[this.tab] : ''
    uiText(status, message)
    status.hidden = !message
  }

  private composer(state: CommentPanelState): void {
    element('comment-compose').hidden = !state.draft
    // Typed text survives choosing a different selection; it is cleared only when the draft ends.
    if (!state.draft && this.draft) this.body.value = ''
    this.draft = state.draft
    if (!state.draft) return
    element('comment-compose-quote').textContent = `“${state.draft.quote}”`
    const identity = state.identity
    uiText(element('comment-compose-identity'), identity.source === 'anonymous' ? '将署名为“未登录用户”' : `将以 @${identity.login} 署名`)
  }

  private card(item: CommentPanelItem, active: boolean): HTMLLIElement {
    const { thread, placement } = item
    const tab = tabOf(thread), stale = placement.state === 'stale'
    const card = create('li', `comment-thread is-${tab}${stale ? ' is-stale' : ''}${active ? ' is-active' : ''}`)
    card.dataset.thread = thread.id
    const expanded = this.expanded.has(thread.id) || this.replying.has(thread.id)
    if (!expanded) card.classList.add('is-collapsed')
    const badges = [tab === 'resolved' ? label('span', 'comment-badge is-fixed', '已修改') : null,
      tab === 'archived' ? label('span', 'comment-badge is-archived', '已归档') : null,
      stale ? label('span', 'comment-badge is-stale', '位置已失效') : null,
      placement.state === 'pending' ? label('span', 'comment-badge', '编译后显示位置') : null,
      !expanded && thread.replies.length ? label('span', 'comment-badge comment-reply-count', `${thread.replies.length} 条回复`) : null]
    const text = create('p', 'comment-body'); text.textContent = thread.body
    card.append(this.cardHead(thread, stale, expanded), this.meta(thread.author, thread.at, badges), text)
    if (expanded) this.cardDetails(card, thread, placement)
    return card
  }

  /** The quote (shows the place in the PDF and expands the card) and a disclosure button that only folds the card. */
  private cardHead(thread: CommentThread, stale: boolean, expanded: boolean): HTMLDivElement {
    const head = create('div', 'comment-head'), quote = create('button', 'comment-quote')
    quote.type = 'button'; quote.textContent = `“${thread.anchor.quote}”`
    uiAttribute(quote, 'title', stale ? '原文已找不到，无法在 PDF 中显示' : '在 PDF 中显示此处')
    quote.addEventListener('click', () => this.actions.focus(thread.id))
    const toggle = create('button', 'comment-toggle')
    toggle.type = 'button'
    toggle.setAttribute('aria-expanded', String(expanded))
    uiAttribute(toggle, 'aria-label', expanded ? '收起评论' : '展开评论')
    uiAttribute(toggle, 'title', expanded ? '收起评论' : '展开评论')
    toggle.addEventListener('click', () => {
      if (expanded) { this.expanded.delete(thread.id); this.replying.delete(thread.id) } else this.expanded.add(thread.id)
      if (this.last) this.render(this.last)
    })
    head.append(quote, toggle)
    return head
  }

  /** Everything an expanded card adds below the comment itself: lost position, replies, fixed note and actions. */
  private cardDetails(card: HTMLLIElement, thread: CommentThread, placement: Placement): void {
    const stale = placement.state === 'stale'
    if (placement.state === 'stale') {
      const where = create('p', 'comment-location')
      uiText(where, `原位置：${thread.anchor.file} 第 ${placement.line} 行附近`)
      card.append(where)
    }
    if (thread.replies.length) {
      const replies = create('ol', 'comment-replies')
      for (const reply of thread.replies) {
        const row = create('li'), body = create('p', 'comment-body'); body.textContent = reply.body
        row.append(this.meta(reply.author, reply.at, []), body); replies.append(row)
      }
      card.append(replies)
    }
    if (thread.resolved) {
      const note = create('p', 'comment-resolved-note'), by = thread.resolved
      uiFormattedText(note, () => translate(`由 ${authorName(by.author)} 于 ${time(by.at)} 标记为已修改`))
      card.append(note)
    }
    if (thread.archived) {
      const note = create('p', 'comment-archived-note'), by = thread.archived
      uiFormattedText(note, () => translate(`由 ${authorName(by.author)} 于 ${time(by.at)} 归档`))
      card.append(note)
    }
    card.append(this.actionRow(thread, stale))
    if (this.replying.has(thread.id)) card.append(this.replyForm(thread.id))
  }

  private meta(author: CommentAuthor, at: string, badges: (HTMLElement | null)[]): HTMLDivElement {
    const meta = create('div', 'comment-meta'), who = create('strong', 'comment-author'), when = create('time')
    if (author.kind === 'github') who.textContent = `@${author.login}`
    else uiFormattedText(who, () => authorName(author))
    when.dateTime = at; uiFormattedText(when, () => time(at))
    meta.append(who, when, ...badges.filter((badge): badge is HTMLElement => badge !== null))
    return meta
  }

  private actionRow(thread: CommentThread, stale: boolean): HTMLDivElement {
    const row = create('div', 'comment-actions'), tab = tabOf(thread)
    if (tab === 'open') row.append(action('comment-resolve', '标记为已修改', () => this.actions.resolve(thread.id, true)))
    if (tab === 'resolved') row.append(action('comment-archive', '确认无误，归档', () => this.actions.archive(thread.id, true)))
    if (tab === 'archived') row.append(action('comment-unarchive', '移回已修改', () => this.actions.archive(thread.id, false)))
    if (tab !== 'open') row.append(action('comment-reopen', '重新打开', () => this.actions.resolve(thread.id, false)))
    row.append(action('comment-reply-toggle', '回复', () => {
      if (this.replying.has(thread.id)) this.replying.delete(thread.id); else this.replying.add(thread.id)
      const card = this.list.querySelector<HTMLElement>(`[data-thread="${thread.id}"]`)
      card?.querySelector('.comment-reply-form')?.remove()
      if (card && this.replying.has(thread.id)) { card.append(this.replyForm(thread.id)); card.querySelector('textarea')?.focus() }
    }, false))
    if (stale) row.append(action('comment-source', '跳到源码', () => this.actions.source(thread.id), false))
    return row
  }

  private replyForm(thread: string): HTMLDivElement {
    const form = create('div', 'comment-reply-form'), input = create('textarea')
    input.maxLength = 4000; input.rows = 2; input.value = this.replyDrafts.get(thread) ?? ''
    uiAttribute(input, 'placeholder', '写下回复…'); uiAttribute(input, 'aria-label', '回复内容')
    input.addEventListener('input', () => this.replyDrafts.set(thread, input.value))
    const send = (): void => this.actions.reply(thread, input.value)
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); send() }
      if (event.key === 'Escape') { event.preventDefault(); this.clearReply(thread); form.remove() }
    })
    const buttons = create('div', 'button-row')
    buttons.append(action('secondary', '取消', () => { this.clearReply(thread); form.remove() }, false), action('', '发送', send))
    form.append(input, buttons)
    return form
  }

  /** The focused control inside a card (reply box or button), so a re-render can put keyboard focus back. */
  private focusedControl(): FocusedControl | null {
    const active = document.activeElement as HTMLElement | null
    if (!active || !this.list.contains(active)) return null
    const card = active.closest?.<HTMLElement>('[data-thread]'), thread = card?.dataset.thread
    if (!card || !thread) return null
    const index = Array.prototype.indexOf.call(this.list.children, card) as number
    if (active.tagName === 'TEXTAREA') {
      const input = active as HTMLTextAreaElement
      return { thread, index, selector: 'textarea', start: input.selectionStart, end: input.selectionEnd }
    }
    const role = active.className.split(/\s+/).find(name => name.startsWith('comment-'))
    return { thread, index, selector: role ? `.${role}` : '.comment-quote', start: 0, end: 0 }
  }

  /** Puts focus back on the same control. A card that moved to the other sub-page (marked fixed or reopened) hands
   * focus to the card now in its place, else to the current sub-page's tab, so keyboard work continues down the list.
   */
  private restoreFocus(focused: FocusedControl): void {
    const same = this.list.querySelector<HTMLElement>(`[data-thread="${focused.thread}"]`)
    const cards = this.list.children
    const card = same ?? (cards.length ? cards[Math.min(Math.max(focused.index, 0), cards.length - 1)] as HTMLElement : null)
    if (!card) { this.tabButton(this.tab).focus(); return }
    const selector = !same && focused.selector === 'textarea' ? '.comment-quote' : focused.selector
    // A state button turns into another one (resolve, archive, reopen...): keep focus on the same action slot.
    const target = card.querySelector<HTMLElement>(selector) ??
      (STATE_ACTIONS.includes(selector) ? card.querySelector<HTMLElement>(STATE_ACTIONS.join(', ')) : null) ??
      card.querySelector<HTMLElement>(selector === '.comment-quote' ? '.comment-quote' : '.comment-toggle') ??
      card.querySelector<HTMLElement>('.comment-quote')
    if (!target) return
    target.focus()
    if (same && selector === 'textarea') (target as HTMLTextAreaElement).setSelectionRange?.(focused.start, focused.end)
  }
}

