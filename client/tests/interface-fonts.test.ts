import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (file: string): string => readFileSync(file, 'utf8')
const PACKAGES = 'node_modules/@fontsource-variable'
const css = read('src/renderer/interface-fonts.css')
const main = read('src/renderer/main.ts')
const stacks = [...css.matchAll(/--font-ui: ([^;]+);/g)].map(match => match[1]!.split(',').map(name => name.trim().replace(/"/g, '')))

/** The characters an @font-face rule is used for. */
function covers(range: string, code: number): boolean {
  return range.split(',').some(part => {
    const [from, to] = part.trim().slice(2).split('-').map(value => parseInt(value, 16))
    return code >= from! && code <= (to ?? from!)
  })
}
const faces = (source: string): { file: string; range: string }[] =>
  [...source.matchAll(/url\(\.\/([^)]+)\)[^;]*;\s*unicode-range: ([^;]+);/g)].map(match => ({ file: match[1]!, range: match[2]! }))

describe('interface fonts', () => {
  it('come with the app at fixed versions, as build inputs only', () => {
    const pkg = JSON.parse(read('package.json')) as { dependencies: Record<string, string>; devDependencies: Record<string, string> }
    for (const name of ['inter', 'noto-sans-sc']) {
      expect(pkg.devDependencies[`@fontsource-variable/${name}`]).toMatch(/^\d+\.\d+\.\d+$/)
      expect(pkg.dependencies).not.toHaveProperty(`@fontsource-variable/${name}`)
    }
    for (const file of ['inter/wght.css', 'inter/wght-italic.css', 'noto-sans-sc/wght.css']) expect(main).toContain(`import '@fontsource-variable/${file}'`)
    expect(main).toContain("import './interface-fonts.css'")
  })
  it('puts Latin before Chinese, and Korean before both', () => {
    expect(stacks).toHaveLength(2)
    for (const stack of stacks) {
      expect(stack[0]).toBe('Interface Hangul'); expect(stack.at(-1)).toBe('sans-serif')
      expect(stack.indexOf('Inter Variable')).toBeLessThan(stack.indexOf('Noto Sans SC Variable'))
      expect(stack.indexOf('Noto Sans SC Variable')).toBeLessThan(stack.indexOf('system-ui'))
    }
  })
  it('is the one place that names the interface font', () => {
    for (const file of readdirSync('src/renderer').filter(name => name.endsWith('.css') && name !== 'interface-fonts.css')) {
      expect(read(`src/renderer/${file}`), file).not.toMatch(/system-ui|-apple-system|Segoe UI/)
    }
    expect(read('src/renderer/style.css')).toContain('font-family: var(--font-ui);')
  })
  it('draws every Hangul syllable with one font', () => {
    const ranges = [...css.matchAll(/"Interface Hangul"; font-weight: [^;]+; unicode-range: ([^;]+);/g)].map(match => match[1]!)
    expect(ranges).toHaveLength(2)
    for (const range of ranges) for (const letter of '가힣ㄱㅣ') expect(covers(range, letter.codePointAt(0)!), letter).toBe(true)
  })
  it('takes Chinese quotes from a file that has them, and only in Chinese', () => {
    const file = css.match(/noto-sans-sc\/(files\/[\w-]+\.woff2)/)?.[1]
    const face = faces(read(`${PACKAGES}/noto-sans-sc/wght.css`)).find(entry => entry.file === file)
    expect(existsSync(`${PACKAGES}/noto-sans-sc/${file}`)).toBe(true)
    for (const quote of '“”') expect(covers(face!.range, quote.codePointAt(0)!)).toBe(true)
    expect(stacks[0]).not.toContain('Interface Chinese Quotes'); expect(stacks[1]).toContain('Interface Chinese Quotes')
    expect(css).toContain(':root:lang(zh) {')
  })
  it('has every Chinese character the interface uses', () => {
    const ranges = faces(read(`${PACKAGES}/noto-sans-sc/wght.css`)).map(face => face.range).join(',')
    const used = new Set((read('src/renderer/index.html') + read('src/shared/i18n-ui.ts')).match(/[㐀-鿿]/g))
    expect(used.size).toBeGreaterThan(300)
    expect([...used].filter(letter => !covers(ranges, letter.codePointAt(0)!))).toEqual([])
  })
  it('ships both copyright notices and the whole licence text', () => {
    const notices = read('THIRD_PARTY_NOTICES.md').replace(/\r/g, '')
    expect(notices).toContain('Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter)')
    expect(notices).toContain("(c) 2014-2021 Adobe (http://www.adobe.com/), with Reserved Font Name 'Source'.")
    for (const name of ['inter', 'noto-sans-sc']) {
      const licence = read(`${PACKAGES}/${name}/LICENSE`).replace(/\r/g, '')
      expect(notices, name).toContain(licence.slice(licence.indexOf('SIL OPEN FONT LICENSE')).trim())
    }
  })
})
