import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { compileShortcut, type ShortcutView } from '../src/renderer/compile-shortcut'

const view = (overrides: Partial<ShortcutView> = {}): ShortcutView =>
  ({ editorVisible: () => true, dialogOpen: () => false, compile: vi.fn(), ...overrides })
function press(target: string, overrides: Partial<KeyboardEvent> = {}) {
  const event = { key: 'Enter', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false,
    defaultPrevented: false, target: { closest: (selector: string) => selector.split(', ').includes(target) ? {} : null },
    preventDefault: vi.fn(), stopPropagation: vi.fn(), ...overrides }
  return event as unknown as KeyboardEvent & { preventDefault: ReturnType<typeof vi.fn>; stopPropagation: ReturnType<typeof vi.fn> }
}

describe('Ctrl/⌘+Enter compiles the paper', () => {
  it.each([{ ctrlKey: true }, { ctrlKey: false, metaKey: true }])('compiles once from the source editor and inserts no line (%o)', keys => {
    const target = view(), event = press('div', keys); compileShortcut(target)(event)
    expect(target.compile).toHaveBeenCalledOnce(); expect(event.preventDefault).toHaveBeenCalledOnce(); expect(event.stopPropagation).toHaveBeenCalledOnce()
  })
  it('does not start again while the keys are held down, but still inserts no line', () => {
    const target = view(), event = press('div', { repeat: true }); compileShortcut(target)(event)
    expect(target.compile).not.toHaveBeenCalled(); expect(event.preventDefault).toHaveBeenCalledOnce()
  })
  it.each(['input', 'textarea'])('leaves Ctrl+Enter in a %s alone: comments use it to send', field => {
    const target = view(), event = press(field); compileShortcut(target)(event)
    expect(target.compile).not.toHaveBeenCalled(); expect(event.preventDefault).not.toHaveBeenCalled()
  })
  it.each([{ key: 'a' }, { ctrlKey: false }, { altKey: true }, { shiftKey: true }, { isComposing: true }, { defaultPrevented: true }])('ignores other keys and unfinished input (%o)', keys => {
    const target = view(), event = press('div', keys); compileShortcut(target)(event)
    expect(target.compile).not.toHaveBeenCalled(); expect(event.preventDefault).not.toHaveBeenCalled()
  })
  it('compiles right after an engine or main file was chosen, while that list still has the focus', () => {
    const target = view(); compileShortcut(target)(press('select')); expect(target.compile).toHaveBeenCalledOnce()
  })
  it('does nothing on the home page, in History or behind a dialog', () => {
    for (const target of [view({ editorVisible: () => false }), view({ dialogOpen: () => true })]) {
      const event = press('div'); compileShortcut(target)(event)
      expect(target.compile).not.toHaveBeenCalled(); expect(event.preventDefault).not.toHaveBeenCalled()
    }
  })
  it('goes through the Compile button, so a disabled button stays the only gate', () => {
    const main = readFileSync('src/renderer/main.ts', 'utf8'), html = readFileSync('src/renderer/index.html', 'utf8')
    expect(main).toContain("compile: () => element<HTMLButtonElement>('compile').click()")
    expect(html).toMatch(/<button id="compile"[^>]*aria-keyshortcuts="Control\+Enter Meta\+Enter"/)
  })
})
