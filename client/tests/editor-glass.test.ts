import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { followPdfToolbar } from '../src/renderer/pdf-toolbar-space'

const css = readFileSync('src/renderer/glass-style.css', 'utf8')
const main = readFileSync('src/renderer/main.ts', 'utf8')
const token = (name: string): string => css.match(new RegExp(`--${name}: ([^;]+);`))?.[1] ?? ''
const THEME = 'body[data-ui-theme="overleaf"]'
const rule = (selector: string): string => css.split('\n').find(line => line.startsWith(`${selector} {`)) ?? ''

type Rgb = [number, number, number]
const hex = (value: string): Rgb => [1, 3, 5].map(start => parseInt(value.slice(start, start + 2), 16)) as Rgb
/** White glass of the given density over a black figure: the darkest it can become. */
const overBlack = (glass: string): Rgb => {
  const alpha = Number(glass.match(/^rgba\(255, 255, 255, ([\d.]+)\)$/)?.[1])
  return [alpha * 255, alpha * 255, alpha * 255]
}
function contrast(a: Rgb, b: Rgb): number {
  const luminance = (color: Rgb): number => color.map(value => value / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
    .reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index]!, 0)
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (high! + .05) / (low! + .05)
}

describe('glass on a plain background', () => {
  it('uses one plain colour behind the panels and no gradient anywhere', () => {
    expect(token('desk')).toMatch(/^#[0-9a-f]{6}$/); expect(css).not.toContain('gradient')
  })
  it('is the last stylesheet, so it decides', () => {
    expect([...main.matchAll(/^import '\.\/([\w-]+\.css)'/gm)].at(-1)?.[1]).toBe('glass-style.css')
  })
  it('keeps toolbar, menu and dialog text at 4.5:1 even over a black figure', () => {
    const secondary = readFileSync('src/renderer/style.css', 'utf8').match(/--text-secondary: (#[0-9a-f]{6});/)![1]!
    for (const name of ['glass-bar', 'glass-menu', 'glass-dialog']) expect(contrast(hex(secondary), overBlack(token(name))), name).toBeGreaterThanOrEqual(4.5)
    const environment = rule(`${THEME} .preview-toolbar .environment`).match(/color: (#[0-9a-f]{6})/)?.[1]
    expect(contrast(hex(environment!), overBlack(token('glass-bar')))).toBeGreaterThanOrEqual(4.5)
    // Menus and dialogs also carry muted text and use a darker tone for it.
    for (const name of ['glass-menu', 'glass-dialog']) expect(contrast(hex(token('muted')), overBlack(token(name))), name).toBeGreaterThanOrEqual(4.5)
  })
  it('keeps the table heading readable on the plain background', () => {
    const color = rule(`${THEME} #project-library .pl-columns`).match(/color: (#[0-9a-f]{6})/)?.[1]
    expect(contrast(hex(color!), hex(token('desk')))).toBeGreaterThanOrEqual(4.5)
  })
  it('draws the toolbar glass beside its menu, not around it: nested glass has no blur', () => {
    expect(rule(`${THEME} .preview-toolbar`)).not.toContain('backdrop-filter'); expect(rule(`${THEME} .preview-toolbar::before`)).toContain('backdrop-filter: var(--glass-blur);')
  })
  it('turns solid when the system asks for less transparency or more contrast', () => {
    const solid = css.slice(css.indexOf('@media (prefers-reduced-transparency: reduce), (prefers-contrast: more)'))
    for (const name of ['glass-bar', 'glass-menu', 'glass-dialog']) expect(solid).toContain(`--${name}: #ffffff;`)
    expect(solid).toContain('--glass-blur: none;')
  })
  it('lets the divider be dragged anywhere in the gap between source and PDF', () => {
    expect(rule(`${THEME} #source-preview-splitter`)).toContain('right: calc(0px - var(--panel-gap)); width: var(--panel-gap);')
  })
})

describe('the PDF starts below its floating toolbar', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  it('adds no empty scrolling to a page that fits', () => {
    expect(css).toContain('#pdf-pages { min-height: calc(100% - var(--pdf-toolbar-space)); margin-top: var(--pdf-toolbar-space); }')
  })
  it('follows the toolbar height, keeps the last one while hidden and stops when disposed', () => {
    let resized = (): void => undefined
    const observe = vi.fn(), disconnect = vi.fn()
    vi.stubGlobal('ResizeObserver', class { observe = observe; disconnect = disconnect; constructor(callback: () => void) { resized = callback } })
    const toolbar = { offsetHeight: 38 }, setProperty = vi.fn(), panel = { style: { setProperty } }
    const stop = followPdfToolbar(toolbar as HTMLElement, panel as unknown as HTMLElement)
    expect(observe).toHaveBeenCalledWith(toolbar)
    resized(); expect(setProperty).toHaveBeenLastCalledWith('--pdf-toolbar-space', token('pdf-toolbar-space'))
    toolbar.offsetHeight = 72; resized(); expect(setProperty).toHaveBeenLastCalledWith('--pdf-toolbar-space', '86px')
    toolbar.offsetHeight = 0; resized(); expect(setProperty).toHaveBeenCalledTimes(2)
    stop(); expect(disconnect).toHaveBeenCalledOnce()
  })
  it('is started and stopped with the window', () => {
    expect(main).toContain("followPdfToolbar(document.querySelector<HTMLElement>('.preview-toolbar')!, element('preview-panel'))"); expect(main).toContain('stopToolbarSpace()')
  })
})
