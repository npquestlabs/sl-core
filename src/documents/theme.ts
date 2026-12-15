/**
 * Document colours from the landlord's brand colour.
 *
 * Landlords pick any colour, including ones that make white text unreadable
 * (a pale yellow). We never trust it as-is for text: it is darkened until it
 * passes WCAG AA contrast (4.5:1) against white, and the tints and the dark band
 * are derived from it, so every landlord's documents stay legible.
 */

export const DEFAULT_ACCENT = '#135C42'
const GOLD = '#B7862C' // decorative rule only, never text

type Rgb = [number, number, number]

const parse = (hex: string): Rgb | null => {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return null
  const n = parseInt(m[1], 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

const toHex = ([r, g, b]: Rgb) =>
  '#' +
  [r, g, b]
    .map((c) => Math.round(c).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
]

/** WCAG relative luminance */
function luminance([r, g, b]: Rgb) {
  const lin = (c: number) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

export const contrastWithWhite = (c: Rgb) => 1.05 / (luminance(c) + 0.05)

const BLACK: Rgb = [0, 0, 0]
const WHITE: Rgb = [255, 255, 255]

export type Theme = {
  accent: string // text, rules, headings: readable on white
  dark: string // header bands with white text
  tint: string // soft panel backgrounds
  line: string // borders
  gold: string
}

export function themeFor(brandColor?: string | null): Theme {
  let accent = parse(brandColor ?? '') ?? parse(DEFAULT_ACCENT)!
  // Darken in small steps until white text on it (and it on white) is readable
  for (let i = 0; i < 20 && contrastWithWhite(accent) < 4.5; i++) {
    accent = mix(accent, BLACK, 0.1)
  }
  return {
    accent: toHex(accent),
    dark: toHex(mix(accent, BLACK, 0.55)),
    tint: toHex(mix(accent, WHITE, 0.93)),
    line: toHex(mix(accent, WHITE, 0.8)),
    gold: GOLD,
  }
}
