/** Image formats Chromium can draw in an <img>; EPS, TIFF and PDF figures are not among them. */
const IMAGE_MIME: Readonly<Record<string, string>> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif', ico: 'image/x-icon'
}

/** Largest image file the viewer reads. */
export const IMAGE_VIEW_LIMIT = 50 * 1024 * 1024

export function imageMime(path: string): string | null {
  const dot = path.lastIndexOf('.')
  if (dot < 0 || dot < path.lastIndexOf('/')) return null
  return IMAGE_MIME[path.slice(dot + 1).toLowerCase()] ?? null
}
