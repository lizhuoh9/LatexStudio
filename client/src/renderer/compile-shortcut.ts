/** What the shortcut needs to know about the window; compiling itself stays behind the Compile button. */
export interface ShortcutView {
  editorVisible(): boolean
  dialogOpen(): boolean
  compile(): void
}

/** Ctrl/⌘+Enter belongs to the field in these: comments send with it. The source editor and the compile options are not. */
const FIELDS = 'input, textarea'

/** Register on the capture phase: CodeMirror would otherwise insert a blank line for the same keys. */
export function compileShortcut(view: ShortcutView): (event: KeyboardEvent) => void {
  return event => {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
    if (event.defaultPrevented || event.isComposing || !view.editorVisible() || view.dialogOpen()) return
    if ((event.target as Element | null)?.closest?.(FIELDS)) return
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) view.compile()
  }
}
