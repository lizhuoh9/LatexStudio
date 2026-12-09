import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { translate } from '../src/shared/i18n'

const html = readFileSync('src/renderer/index.html', 'utf8')
const main = readFileSync('src/renderer/main.ts', 'utf8')
const base = readFileSync('src/renderer/style.css', 'utf8')
const layout = readFileSync('src/renderer/workspace-layout-style.css', 'utf8')
const library = readFileSync('src/renderer/project-library-style.css', 'utf8')
const tags = [...html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*>/g)]
const tag = (id: string): string => tags.find(match => match[1] === id)?.[0] ?? ''
const inner = (id: string, name: string): string => html.match(new RegExp(`<${name} id="${id}"[^>]*>([\\s\\S]*?)</${name}>`))?.[1] ?? ''
const THEME = 'body[data-ui-theme="overleaf"]'
const rule = (css: string, selector: string): string => css.split('\n').find(line => line.startsWith(`${selector} {`)) ?? ''
function contrast(a: string, b: string): number {
  const luminance = (hex: string): number => [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16) / 255)
    .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
    .reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index]!, 0)
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (high! + .05) / (low! + .05)
}

describe('PDF toolbar stays on one row', () => {
  it('gives way by priority with the width of its own column, not of the window', () => {
    expect(rule(layout, `${THEME} .preview-toolbar`)).toContain('container-type: inline-size;')
    const arrows = layout.match(/@container \(max-width: (\d+)px\) \{[^\n]*#pdf-previous/)?.[1]
    const file = layout.match(/@container \(max-width: (\d+)px\) \{ #compile-file \{/)?.[1]
    expect(Number(arrows)).toBeGreaterThan(Number(file)); expect(Number(file)).toBeGreaterThan(0)
  })
  it('lends the place of the file name to Stop in a narrow column, so a compile does not move the PDF', () => {
    const narrow = layout.split('\n').find(line => line.startsWith('@container (max-width: 640px)')) ?? ''
    expect(narrow).toContain('.compile-actions:has(#cancel-compile:not(:disabled)) #compile-file { display: none; }')
  })
  it('in a narrow column gives up the download while a compile shows Stop, then the page number', () => {
    const narrow = (width: number): string => layout.split('\n').find(line => line.startsWith(`@container (max-width: ${width}px)`)) ?? ''
    expect(narrow(456)).toContain(':has(#cancel-compile:not(:disabled)) #pdf-download { display: none; }')
    expect(narrow(426)).toContain('#pdf-position { display: none; }')
  })
  it('may still wrap as a last resort, so no control is ever cut off', () => {
    expect(rule(layout, `${THEME} .preview-toolbar`)).toContain('flex-wrap: wrap;')
  })
  it.each([['log-open', '日志'], ['comments-open', '评论'], ['pdf-download', '下载 PDF']])('%s is an icon with a spoken name and a tooltip', (id, name) => {
    expect(tag(id)).toContain(`aria-label="${name}"`); expect(tag(id)).toContain('title="')
    expect(inner(id, 'button')).toMatch(/^<svg class="ui-icon" viewBox="0 0 16 16" aria-hidden="true">/)
    expect(inner(id, 'button')).not.toContain(name)
  })
  it('keeps the number of open comments visible on the comment icon', () => {
    expect(inner('comments-open', 'button')).toContain('id="comment-count"')
    expect(translate('评论：2 条未解决', 'en')).toBe('Comments: 2 open'); expect(translate('评论：2 条未解决', 'ko')).toBe('댓글: 미해결 2개')
  })
  it('joins the options menu to Compile and places Stop after it, so Stop never separates the two', () => {
    const order = ['id="compile"', 'class="advanced-compile"', 'id="cancel-compile"', 'id="log-open"'].map(part => html.indexOf(part))
    expect([...order].sort((a, b) => a - b)).toEqual(order); expect(order[0]).toBeGreaterThan(0)
  })
  it('shows the main file beside the label as literal text and repeats it in the tooltip and spoken name', () => {
    expect(inner('compile', 'button')).toMatch(/<span id="compile-label">编译<\/span><span id="compile-file" data-i18n-ignore><\/span>$/)
    expect(main).toContain("element('compile-file').textContent = main.split('/').at(-1) ?? ''")
    expect(translate('编译', 'en')).toBe('Compile'); expect(translate('编译', 'ko')).toBe('컴파일')
    const title = translate('编译（Ctrl+Enter / ⌘Enter） · 主文件：a.tex · 项目根目录：D:\\论文', 'en')
    expect(title).toBe('Compile (Ctrl+Enter / ⌘Enter) · Main file: a.tex · Project root: D:\\论文')
  })
})

describe('one emphasis, one icon language, readable text', () => {
  it('fills only Compile in the editor; Share is a quiet bordered button', () => {
    expect(rule(layout, `${THEME} #compile`)).toContain('background: #3b58eb;')
    expect(rule(layout, `${THEME} .share-button`)).toContain('background: #ffffff;')
    expect(contrast('#2a44c4', '#ffffff')).toBeGreaterThanOrEqual(4.5)
    expect(rule(layout, `${THEME} #project-sync`)).toContain('background: #eef2ff; color: #2a44c4;')
    expect(rule(layout, `${THEME} #project-sync:disabled`)).toContain('background: #e7ebf3; color: #566176;')
    expect(contrast('#2a44c4', '#dfe7ff')).toBeGreaterThanOrEqual(4.5); expect(contrast('#566176', '#e7ebf3')).toBeGreaterThanOrEqual(4.5)
  })
  it('has no text glyphs standing in for icons and no passive label that looks like a button', () => {
    expect(html + main).not.toMatch(/[◷▣▤ⓘ▶■＋●]/); expect(html).not.toContain('source-mode'); expect(layout).not.toContain('.source-mode')
  })
  it('translates the labels that lost their glyph', () => {
    for (const [source, en, ko] of [['修改历史', 'History', '변경 이력'], ['布局', 'Layout', '레이아웃'], ['帮助与关于', 'Help and about', '도움말 및 정보'],
      ['返回编辑', 'Back to editor', '편집기로 돌아가기']] as const) {
      expect(html).toContain(source); expect(translate(source, 'en')).toBe(en); expect(translate(source, 'ko')).toBe(ko)
    }
  })
  it('names readable fixed-width fonts, for Chinese and Korean too: the bare generic is SimSun on Chinese Windows', () => {
    expect(base).toContain('--font-mono: Menlo, "Cascadia Mono", Consolas, "Microsoft YaHei UI", "PingFang SC", "Malgun Gothic", "Apple SD Gothic Neo", monospace;')
  })
  it('uses 13px interface text and nothing below 11px', () => {
    expect(rule(base, 'body')).toContain('font-size: 13px;')
    for (const file of readdirSync('src/renderer').filter(name => name.endsWith('.css'))) {
      const css = readFileSync(`src/renderer/${file}`, 'utf8')
      const sizes = [...css.matchAll(/font(?:-size)?:[^;}]*?\b(\d+(?:\.\d+)?)px/g)].map(match => Number(match[1]))
      expect(sizes.filter(size => size < 11), file).toEqual([])
    }
  })
  it('keeps line numbers, the search hint and Stop at 4.5:1 or better', () => {
    const gutter = rule(base, '#source-editor .cm-gutters').match(/color: (#[0-9a-f]{6})/)?.[1]
    const hint = rule(library, '#project-library-search::placeholder').match(/color: (#[0-9a-f]{6})/)?.[1]
    const stop = rule(layout, `${THEME} #cancel-compile`).match(/[; ]color: (#[0-9a-f]{6})/)?.[1]
    expect(contrast(gutter!, '#fafbfe')).toBeGreaterThanOrEqual(4.5)
    expect(contrast(hint!, '#ffffff')).toBeGreaterThanOrEqual(4.5)
    expect(contrast(stop!, '#fef2f2')).toBeGreaterThanOrEqual(4.5)
  })
})

describe('the file column can be collapsed from its divider', () => {
  const workspace = html.slice(html.indexOf('<main class="workspace">'))
  it('has one real button outside the column, so it stays reachable when the column is gone', () => {
    expect(tag('files-collapse')).toMatch(/^<button /); expect(tag('files-collapse')).toContain('aria-expanded="true"')
    expect(tag('files-collapse')).toContain('aria-controls="files-panel"'); expect(tag('files-panel')).toContain('class="files-panel"')
    expect(workspace.indexOf('id="files-collapse"')).toBeGreaterThan(workspace.indexOf('</aside>'))
    expect(workspace.indexOf('id="files-collapse"')).toBeLessThan(workspace.indexOf('id="editor-panel"'))
  })
  it('moves to the left edge of whichever pane is first, and out of History', () => {
    expect(rule(layout, '.files-collapse')).toContain('grid-area: files;')
    expect(rule(layout, '.workspace:has(.files-panel[hidden]) .files-collapse')).toContain('grid-area: source;')
    expect(rule(layout, '.workspace:has(.files-panel[hidden]):has(.editor-panel[hidden]) .files-collapse')).toContain('grid-area: preview;')
    expect(rule(layout, 'body[data-history="open"] .files-collapse')).toContain('display: none;')
  })
  it('covers no line number at the left edge: the source moves over while the column is collapsed', () => {
    expect(rule(layout, '.workspace:has(.files-panel[hidden]) #source-editor')).toContain('padding-left: 14px;')
  })
  it('is named in Chinese, English and Korean', () => {
    expect(tag('files-collapse')).toContain('aria-label="收起或展开文件树"')
    expect(translate('收起或展开文件树', 'en')).toBe('Collapse or expand file tree')
    expect(translate('收起或展开文件树', 'ko')).toBe('파일 트리 접기 또는 펼치기')
  })
})
