/** The parts every document shares: the page shell, the letterhead, the footer. */
import { fontFaceCss } from './fonts'
import { SafeHtml, escapeHtml, html, raw } from './html'
import { Theme } from './theme'

export type Logo = { data: Buffer; contentType: string }

export type Letterhead = {
  /** Business name if they have one, else their own name */
  name: string
  address: string | null
  contact: string | null
  logo: Logo | null
  monogram: string
}

/** The whole HTML document: fonts, base styles, theme colours as CSS variables */
export function page(title: string, theme: Theme, css: string, body: SafeHtml) {
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <title>${title}</title>
        <style>
          ${raw(fontFaceCss())}
        </style>
        <style>
          :root{--accent:${theme.accent};--dark:${theme.dark};--tint:${theme.tint};--line:${theme.line};--gold:${theme.gold};
          --ink:#14211B;--muted:#5B6B63;--rule:#DCE3DE;--warn-bg:#FBF1DC;--warn:#7A5410}
          *{box-sizing:border-box}
          html,body{margin:0;padding:0}
          body{font-family:Inter,Arial,sans-serif;color:var(--ink);font-size:10pt;line-height:1.45;-webkit-print-color-adjust:exact;print-color-adjust:exact}
          h1,h2,h3,p{margin:0}
          .serif{font-family:'Source Serif 4',Georgia,serif}
          .figure{font-family:'Space Grotesk',Inter,sans-serif;font-variant-numeric:tabular-nums}
          .label{font-size:7pt;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:var(--muted)}
          .muted{color:var(--muted)}
          .num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
          .avoid-break{break-inside:avoid}
          .chip{display:inline-block;padding:1pt 6pt;border-radius:99pt;font-size:6.5pt;font-weight:700;letter-spacing:.06em;text-transform:uppercase;white-space:nowrap}
          .letterhead{display:flex;justify-content:space-between;align-items:center;gap:16pt}
          .letterhead .who{display:flex;align-items:center;gap:10pt}
          .letterhead .mark{width:32pt;height:32pt;border-radius:7pt;background:var(--accent);color:#fff;display:flex;align-items:center;justify-content:center;font-family:'Space Grotesk',sans-serif;font-weight:600;font-size:12pt;overflow:hidden}
          .letterhead .mark img{width:100%;height:100%;object-fit:contain;background:#fff}
          .letterhead .name{font-size:9.5pt;font-weight:700;letter-spacing:.08em;text-transform:uppercase}
          .letterhead .sub{font-size:7.5pt;color:var(--muted);margin-top:2pt}
          ${raw(css)}
        </style>
      </head>
      <body>
        ${body}
      </body>
    </html>`.value
}

const dataUri = (logo: Logo) =>
  `data:${logo.contentType};base64,${logo.data.toString('base64')}`

export function letterhead(lh: Letterhead, right: SafeHtml) {
  return html`<header class="letterhead">
    <div class="who">
      <div class="mark">
        ${lh.logo
          ? html`<img src="${dataUri(lh.logo)}" alt="" />`
          : lh.monogram}
      </div>
      <div>
        <div class="name">${lh.name}</div>
        <div class="sub">
          ${[lh.address, lh.contact].filter(Boolean).join(' · ')}
        </div>
      </div>
    </div>
    ${right}
  </header>`
}

/**
 * The per-page footer. Chrome renders it in its own tiny document: no access
 * to the page's fonts or classes, so it is styled inline with system fonts.
 * pageNumber and totalPages are filled in by Chrome.
 */
export function footer(
  left: string,
  middle: string,
  /** The page's left/right margin in mm, so the footer lines up with the body */
  sideMm: number,
  initialsBoxes?: [string, string],
) {
  const box = (text: string) =>
    `<span style="display:inline-block;min-width:26px;height:15px;line-height:15px;border:1px solid #C9D3CD;border-radius:3px;text-align:center;font-style:italic;margin-left:4px;padding:0 3px">${escapeHtml(text)}</span>`
  return `<div style="box-sizing:border-box;width:calc(100% - ${2 * sideMm}mm);margin:0 ${sideMm}mm;padding-top:5px;border-top:1px solid #DCE3DE;font-family:Arial,Helvetica,sans-serif;font-size:7px;color:#5B6B63;display:flex;justify-content:space-between;align-items:center;-webkit-print-color-adjust:exact">
<span>${initialsBoxes ? `Initials${box(initialsBoxes[0])}${box(initialsBoxes[1])}` : escapeHtml(left)}</span>
<span>${escapeHtml(middle)}</span>
<span style="font-weight:700;color:#14211B">Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
</div>`
}
