/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import type { ImageFile, WorkspaceApi } from '../src/shared/workspace-contracts'
import { imageMime } from '../src/shared/image-types'

interface NodeMock {
  hidden: boolean; textContent: string; src: string; alt: string; naturalWidth: number; naturalHeight: number
  attributes: Map<string, string>; classes: Set<string>; listeners: Map<string, (event?: unknown) => void>; focused: number
  addEventListener(name: string, handler: (event?: unknown) => void): void; focus(): void
  setAttribute(name: string, value: string): void; removeAttribute(name: string): void
  classList: { toggle(name: string, on: boolean): void }
}
const dom = vi.hoisted(() => {
  const nodes = new Map<string, NodeMock>(), handlers = new Map<string, () => void>()
  const make = (): NodeMock => {
    const node: NodeMock = { hidden: false, textContent: '', src: '', alt: '', naturalWidth: 0, naturalHeight: 0,
      attributes: new Map(), classes: new Set(), listeners: new Map(), focused: 0,
      addEventListener(name, handler) { this.listeners.set(name, handler) }, focus() { this.focused++ },
      setAttribute(name, value) { this.attributes.set(name, value) },
      removeAttribute(name) { this.attributes.delete(name); if (name === 'src') this.src = '' },
      classList: { toggle: (name, on) => { if (on) node.classes.add(name); else node.classes.delete(name) } } }
    return node
  }
  const get = (id: string): NodeMock => { if (!nodes.has(id)) nodes.set(id, make()); return nodes.get(id)! }
  return { nodes, handlers, get }
})
vi.mock('../src/renderer/dom', () => ({ element: dom.get, button: (id: string, handler: () => void) => dom.handlers.set(id, handler) }))
vi.mock('../src/renderer/i18n-dom', () => ({ uiFormattedText: (node: NodeMock, value: () => string) => { node.textContent = value() } }))
import { ImageViewer } from '../src/renderer/image-viewer'

const png = (path = 'figures/plot.png'): ImageFile => ({ path, mime: 'image/png', bytes: new Uint8Array(2048) })
let notify: ReturnType<typeof vi.fn<(message: string) => void>>
let api: WorkspaceApi, viewer: ImageViewer, revoked: string[], created = 0
beforeEach(() => {
  dom.nodes.clear(); dom.handlers.clear(); revoked = []; created = 0
  dom.get('image-viewer').hidden = true
  vi.stubGlobal('URL', { createObjectURL: () => `blob:${++created}`, revokeObjectURL: (url: string) => revoked.push(url) })
  api = { readImage: vi.fn(async (path: string) => png(path)) } as unknown as WorkspaceApi
  notify = vi.fn<(message: string) => void>()
  viewer = new ImageViewer(api, notify)
})
afterEach(() => vi.unstubAllGlobals())

describe('imageMime', () => {
  it('accepts formats Chromium can draw and nothing else', () => {
    expect(imageMime('a/b/Fig.PNG')).toBe('image/png')
    expect(imageMime('x.jpeg')).toBe('image/jpeg')
    expect(imageMime('logo.svg')).toBe('image/svg+xml')
    for (const path of ['fig.eps', 'fig.pdf', 'scan.tiff', 'main.tex', 'png', 'dir.png/readme', 'noext']) expect(imageMime(path)).toBeNull()
  })
})

describe('ImageViewer', () => {
  it('shows the image fitted to the pane with its name, then its pixel size and file size once loaded', async () => {
    expect(ImageViewer.viewable('figures/plot.png')).toBe(true)
    expect(ImageViewer.viewable('figures/plot.eps')).toBe(false)
    await viewer.show('figures/plot.png')
    expect(api.readImage).toHaveBeenCalledWith('figures/plot.png')
    expect(dom.get('image-viewer').hidden).toBe(false)
    expect(viewer.open).toBe(true)
    expect(dom.get('image-viewer-img').src).toBe('blob:1')
    expect(dom.get('image-viewer-name').textContent).toBe('figures/plot.png')
    expect(dom.get('image-viewer-fit').attributes.get('aria-pressed')).toBe('true')
    Object.assign(dom.get('image-viewer-img'), { naturalWidth: 640, naturalHeight: 480 })
    dom.get('image-viewer-img').listeners.get('load')!()
    expect(dom.get('image-viewer-size').textContent).toBe('640 × 480 · 2 KB')
  })

  it('switches between fit and actual size', async () => {
    await viewer.show('figures/plot.png')
    dom.handlers.get('image-viewer-actual')!()
    expect(dom.get('image-viewer-stage').classes.has('is-actual')).toBe(true)
    expect(dom.get('image-viewer-actual').attributes.get('aria-pressed')).toBe('true')
    dom.handlers.get('image-viewer-fit')!()
    expect(dom.get('image-viewer-stage').classes.has('is-actual')).toBe(false)
  })

  it('frees the previous image when another opens and when it closes', async () => {
    await viewer.show('a.png'); await viewer.show('b.png')
    expect(revoked).toEqual(['blob:1'])
    dom.handlers.get('image-viewer-close')!()
    expect(dom.get('image-viewer').hidden).toBe(true)
    expect(revoked).toEqual(['blob:1', 'blob:2'])
    expect(dom.get('image-viewer-img').src).toBe('')
  })

  it('drops a reply that arrives after the view was closed or another image was chosen', async () => {
    let finish!: (image: ImageFile) => void
    vi.mocked(api.readImage).mockImplementationOnce(() => new Promise(done => { finish = done }))
    const late = viewer.show('slow.png')
    viewer.hide()
    finish(png('slow.png')); await late
    expect(dom.get('image-viewer').hidden).toBe(true)
    expect(created).toBe(0)
  })

  it('refuses a reply for a different file', async () => {
    vi.mocked(api.readImage).mockResolvedValueOnce(png('other.png'))
    await expect(viewer.show('mine.png')).rejects.toThrow('不一致')
    expect(dom.get('image-viewer').hidden).toBe(true)
  })

  it('has its markup in the source pane and English/Korean labels', () => {
    const html = readFileSync('src/renderer/index.html', 'utf8')
    expect(html).toMatch(/<div id="source-editor"><\/div><section id="image-viewer" class="image-viewer" aria-label="图片预览" tabindex="-1" hidden>/)
    const catalog = readFileSync('src/shared/i18n-ui.ts', 'utf8')
    for (const label of ['图片预览', '适合窗口', '实际大小', '关闭图片预览']) expect(catalog).toContain(`['${label}', `)
  })
})

describe('ImageViewer keyboard and file changes', () => {
  it('takes focus when shown and closes on Escape only', async () => {
    await viewer.show('figures/plot.png')
    expect(dom.get('image-viewer').focused).toBe(1)
    const key = (name: string) => { const event = { key: name, preventDefault: vi.fn() }; dom.get('image-viewer').listeners.get('keydown')!(event); return event }
    key('Enter'); expect(viewer.open).toBe(true)
    expect(key('Escape').preventDefault).toHaveBeenCalled()
    expect(viewer.open).toBe(false)
    expect(revoked).toEqual(['blob:1'])
  })

  it('shows the new bytes when the shown image changes and ignores other files', async () => {
    await viewer.show('figures/plot.png')
    viewer.filesChanged(['main.tex'])
    expect(api.readImage).toHaveBeenCalledTimes(1)
    viewer.filesChanged(['figures/plot.png'])
    await vi.waitFor(() => expect(dom.get('image-viewer-img').src).toBe('blob:2'))
    expect(revoked).toEqual(['blob:1'])
  })

  it('closes and says why when the changed image can no longer be read', async () => {
    await viewer.show('figures/plot.png')
    vi.mocked(api.readImage).mockRejectedValueOnce(new Error('ENOENT'))
    viewer.filesChanged(['figures/plot.png'])
    await vi.waitFor(() => expect(viewer.open).toBe(false))
    expect(notify).toHaveBeenCalledWith('图片已变化且无法重新读取，已关闭预览。')
  })

  it('does nothing for file changes once closed', async () => {
    await viewer.show('figures/plot.png'); viewer.hide()
    viewer.filesChanged(['figures/plot.png'])
    expect(api.readImage).toHaveBeenCalledTimes(1)
  })
})
