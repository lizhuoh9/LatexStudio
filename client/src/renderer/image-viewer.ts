import type { WorkspaceApi } from '../shared/workspace-contracts'
import { imageMime } from '../shared/image-types'
import { button, element } from './dom'
import { uiFormattedText } from './i18n-dom'

/** Read-only image view over the source pane. It never touches the text buffer, so an unsaved draft stays as it is. */
export class ImageViewer {
  private url = ''
  private generation = 0
  private bytes = 0
  private path = ''

  constructor(private api: WorkspaceApi, private notify: (message: string) => void = () => undefined) {
    button('image-viewer-close', () => this.hide())
    element('image-viewer').addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); this.hide() } })
    button('image-viewer-fit', () => this.zoom(true))
    button('image-viewer-actual', () => this.zoom(false))
    element<HTMLImageElement>('image-viewer-img').addEventListener('load', () => this.describe())
  }

  static viewable(path: string): boolean { return imageMime(path) !== null }

  get open(): boolean { return !element('image-viewer').hidden }

  async show(path: string): Promise<void> {
    const generation = ++this.generation
    const image = await this.api.readImage(path)
    if (generation !== this.generation) return
    if (image.path !== path) throw new Error('返回的图片与所选文件不一致。')
    this.release()
    this.url = URL.createObjectURL(new Blob([image.bytes as Uint8Array<ArrayBuffer>], { type: image.mime }))
    this.bytes = image.bytes.byteLength
    element('image-viewer-name').textContent = path
    element('image-viewer-size').textContent = ''
    const img = element<HTMLImageElement>('image-viewer-img')
    img.alt = path; img.src = this.url
    this.zoom(true)
    this.path = path
    const viewer = element('image-viewer')
    viewer.hidden = false
    // Focus moves into the view so Escape closes it right away.
    viewer.focus({ preventScroll: true })
  }

  /** The shown image changed on disk: show the new bytes, or close the view if it can no longer be read. */
  filesChanged(paths: readonly string[]): void {
    const path = this.path
    if (!this.open || !path || !paths.includes(path)) return
    void this.show(path).catch(() => {
      if (this.path !== path) return
      this.hide()
      this.notify('图片已变化且无法重新读取，已关闭预览。')
    })
  }

  /** Closes the view and frees the image; safe to call when nothing is shown. */
  hide(): void {
    this.generation++
    this.path = ''
    if (element('image-viewer').hidden && !this.url) return
    element('image-viewer').hidden = true
    const img = element<HTMLImageElement>('image-viewer-img')
    img.removeAttribute('src'); img.alt = ''
    this.release()
  }

  private zoom(fit: boolean): void {
    element('image-viewer-stage').classList.toggle('is-actual', !fit)
    element('image-viewer-fit').setAttribute('aria-pressed', String(fit))
    element('image-viewer-actual').setAttribute('aria-pressed', String(!fit))
  }

  private describe(): void {
    const img = element<HTMLImageElement>('image-viewer-img'), bytes = this.bytes
    const size = bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
    uiFormattedText(element('image-viewer-size'), () => `${img.naturalWidth} × ${img.naturalHeight} · ${size}`)
  }

  private release(): void {
    if (this.url) URL.revokeObjectURL(this.url)
    this.url = ''
  }
}
