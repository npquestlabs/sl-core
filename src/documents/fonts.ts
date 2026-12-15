/**
 * The document fonts, embedded as data URIs. Rendering never fetches anything
 * from the network (the renderer blocks it), so fonts ship with the app:
 * Inter (text), Space Grotesk (figures, headings), Source Serif 4 (contracts).
 * All three are SIL Open Font License, from the @fontsource packages.
 */
import fs from 'fs'
import path from 'path'

const FACES: [
  family: string,
  pkg: string,
  weight: number,
  style: 'normal' | 'italic',
][] = [
  ['Inter', 'inter', 400, 'normal'],
  ['Inter', 'inter', 600, 'normal'],
  ['Inter', 'inter', 700, 'normal'],
  ['Space Grotesk', 'space-grotesk', 500, 'normal'],
  ['Space Grotesk', 'space-grotesk', 600, 'normal'],
  ['Source Serif 4', 'source-serif-4', 400, 'normal'],
  ['Source Serif 4', 'source-serif-4', 400, 'italic'],
  ['Source Serif 4', 'source-serif-4', 600, 'normal'],
  ['Source Serif 4', 'source-serif-4', 700, 'normal'],
]

let css: string | null = null

/** @font-face rules for every face, read once and kept */
export function fontFaceCss() {
  if (css) return css
  css = FACES.map(([family, pkg, weight, style]) => {
    const file = require.resolve(
      `@fontsource/${pkg}/files/${pkg}-latin-${weight}-${style}.woff2`,
    )
    const data = fs.readFileSync(path.resolve(file)).toString('base64')
    return `@font-face{font-family:'${family}';font-weight:${weight};font-style:${style};font-display:block;src:url(data:font/woff2;base64,${data}) format('woff2')}`
  }).join('\n')
  return css
}
