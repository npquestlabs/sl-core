/**
 * HTML for documents, escaped by default.
 *
 * Documents are full of text other people typed: names, house rules, special
 * terms. Rendered by a real browser, an unescaped `<img src=x onerror=...>` in a
 * house rule would be markup, not text. So every value interpolated into
 * html`...` is escaped unless it is itself html`...` (or explicitly `raw`).
 * Safe is the default; unsafe has to be asked for by name.
 */

const SAFE = Symbol('safe-html')

export type SafeHtml = { [SAFE]: true; value: string; toString(): string }

const safe = (value: string): SafeHtml => ({
  [SAFE]: true,
  value,
  toString: () => value,
})

const isSafe = (v: unknown): v is SafeHtml =>
  typeof v === 'object' && v !== null && SAFE in v

export function escapeHtml(s: string) {
  return s.replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ]!,
  )
}

type Value = SafeHtml | string | number | null | undefined | false | Value[]

function render(v: Value): string {
  if (v === null || v === undefined || v === false) return ''
  if (Array.isArray(v)) return v.map(render).join('')
  if (isSafe(v)) return v.value
  return escapeHtml(String(v))
}

export function html(strings: TemplateStringsArray, ...values: Value[]) {
  return safe(
    strings.reduce(
      (out, s, i) => out + s + (i < values.length ? render(values[i]) : ''),
      '',
    ),
  )
}

/** Trusted markup we generated ourselves (CSS, SVG from our QR generator). Never user text. */
export const raw = (trusted: string) => safe(trusted)
