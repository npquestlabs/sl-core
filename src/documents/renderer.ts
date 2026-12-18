/**
 * HTML to PDF with a real browser engine, behind one small interface.
 *
 * - ChromiumRenderer: headless Chrome in this process (Puppeteer). Development,
 *   tests, and any server that has Chrome and its system libraries.
 * - GotenbergRenderer: the same engine in a separate container, over HTTP.
 *   For hosts whose runtime can't run Chrome, or to keep Chrome's memory out
 *   of the API process.
 *
 * The HTML is ours, but it carries text other people typed. So the browser is
 * treated as hostile ground: JavaScript off, every network request refused
 * (fonts and images are inlined as data: URIs), and each render time-limited.
 */
import envConfig from '../configs/environment'
import { logger } from '../configs/logger'
import { AppError } from '../util/error'
import type { Browser } from 'puppeteer'

/**
 * Puppeteer ships only as an ES module. Node 20.19+ / 22.12+ can require() it,
 * but Jest replaces require with its own CommonJS loader, which can't. Loading
 * through Node's real require works in the server and under Jest alike.
 */
function loadPuppeteer(): typeof import('puppeteer') {
  const { createRequire } = process.getBuiltinModule('node:module')
  return createRequire(__filename)('puppeteer')
}

export type PaperSize = 'A4' | 'A5'

export type RenderJob = {
  html: string
  /** Repeated at the foot of every page. Supports <span class="pageNumber"> and "totalPages" */
  footerHtml?: string
  paper: PaperSize
  /** Page margins in mm; bottom leaves room for the footer */
  margin: { top: number; right: number; bottom: number; left: number }
}

export interface PdfRenderer {
  readonly name: string
  render(job: RenderJob): Promise<Buffer>
  close(): Promise<void>
}

const RENDER_TIMEOUT_MS = 20_000

// ---- in-process Chrome ----------------------------------------------------------------

/** At most N renders at once: each Chrome page costs tens of MB */
class Gate {
  private active = 0
  private queue: (() => void)[] = []
  constructor(private readonly max: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max)
      await new Promise<void>((r) => this.queue.push(r))
    this.active++
    try {
      return await fn()
    } finally {
      this.active--
      this.queue.shift()?.()
    }
  }
}

export class ChromiumRenderer implements PdfRenderer {
  readonly name = 'chromium'
  private browser: Promise<Browser> | null = null
  private gate = new Gate(2)

  /** One browser, started on first use and reused: starting Chrome takes a second or two */
  private getBrowser() {
    if (!this.browser) {
      this.browser = Promise.resolve().then(async () => {
        const { default: puppeteer } = loadPuppeteer()
        const b = await puppeteer.launch({
          // On servers, chrome-headless-shell: the same layout engine without
          // the GPU, audio and other processes a desktop browser starts (in a
          // container the GPU process crash-loops and eats the CPU)
          headless:
            process.env.CHROMIUM_HEADLESS_SHELL === 'true' ? 'shell' : true,
          // A cold start on a small instance (half a CPU) can take a while
          timeout: 60_000,
          args: [
            // Containers block the kernel feature Chrome's own sandbox needs
            ...(process.env.CHROMIUM_NO_SANDBOX === 'true'
              ? ['--no-sandbox']
              : []),
            '--disable-gpu',
            // Docker gives /dev/shm only 64 MB; use /tmp for shared memory
            '--disable-dev-shm-usage',
          ],
        })
        b.on('disconnected', () => {
          this.browser = null // crashed or closed: relaunch on next render
        })
        return b
      })
      this.browser.catch((e: unknown) => {
        this.browser = null
        if (String((e as Error)?.message).includes('No usable sandbox')) {
          logger.error(
            "Chrome can't use its sandbox here (containers usually block it). Set CHROMIUM_NO_SANDBOX=true; the renderer's other limits still apply (no JavaScript, no network, a non-root user, a time limit).",
          )
        }
      })
    }
    return this.browser
  }

  render(job: RenderJob) {
    return this.gate.run(async () => {
      const browser = await this.getBrowser()
      const page = await browser.newPage()
      try {
        page.setDefaultTimeout(RENDER_TIMEOUT_MS)
        await page.setJavaScriptEnabled(false)
        await page.setRequestInterception(true)
        page.on('request', (req) => {
          const url = req.url()
          if (url.startsWith('data:') || url === 'about:blank')
            void req.continue()
          else void req.abort('blockedbyclient')
        })
        await page.setContent(job.html, { waitUntil: 'load' })
        const pdf = await page.pdf({
          format: job.paper,
          printBackground: true,
          preferCSSPageSize: false,
          displayHeaderFooter: Boolean(job.footerHtml),
          headerTemplate: '<span></span>',
          footerTemplate: job.footerHtml ?? '<span></span>',
          margin: mm(job.margin),
          timeout: RENDER_TIMEOUT_MS,
        })
        return Buffer.from(pdf)
      } finally {
        await page.close().catch(() => undefined)
      }
    })
  }

  async close() {
    const pending = this.browser
    this.browser = null
    if (pending) await (await pending.catch(() => null))?.close()
  }
}

const mm = (m: RenderJob['margin']) => ({
  top: `${m.top}mm`,
  right: `${m.right}mm`,
  bottom: `${m.bottom}mm`,
  left: `${m.left}mm`,
})

// ---- Gotenberg (a container running Chrome) ------------------------------------------

const INCHES = { A4: [8.27, 11.69], A5: [5.83, 8.27] } as const
const toInches = (mmValue: number) => (mmValue / 25.4).toFixed(3)

/**
 * Deploy Gotenberg with JavaScript disabled and outbound requests denied, e.g.
 *   gotenberg --chromium-disable-javascript=true --chromium-deny-list="^(?!data:).*"
 * so it is as locked down as the in-process renderer.
 */
export class GotenbergRenderer implements PdfRenderer {
  readonly name = 'gotenberg'
  constructor(private readonly baseUrl: string) {}

  async render(job: RenderJob) {
    const form = new FormData()
    form.append(
      'files',
      new Blob([job.html], { type: 'text/html' }),
      'index.html',
    )
    if (job.footerHtml) {
      form.append(
        'files',
        new Blob([`<html><body>${job.footerHtml}</body></html>`], {
          type: 'text/html',
        }),
        'footer.html',
      )
    }
    const [w, h] = INCHES[job.paper]
    form.append('paperWidth', String(w))
    form.append('paperHeight', String(h))
    form.append('marginTop', toInches(job.margin.top))
    form.append('marginRight', toInches(job.margin.right))
    form.append('marginBottom', toInches(job.margin.bottom))
    form.append('marginLeft', toInches(job.margin.left))
    form.append('printBackground', 'true')

    const res = await fetch(`${this.baseUrl}/forms/chromium/convert/html`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(RENDER_TIMEOUT_MS),
    })
    if (!res.ok) {
      logger.error(`Gotenberg render failed: ${res.status} ${await res.text()}`)
      throw new AppError('Could not render the document', 502)
    }
    return Buffer.from(await res.arrayBuffer())
  }

  async close() {}
}

// ---- which one -------------------------------------------------------------------------

/** Production without a renderer is a deploy mistake: say so on use, don't half-work */
class MissingRenderer implements PdfRenderer {
  readonly name = 'missing'
  async render(): Promise<Buffer> {
    logger.error(
      'No PDF renderer: set GOTENBERG_URL (or PDF_RENDERER=chromium)',
    )
    throw new AppError('Documents are temporarily unavailable', 503)
  }
  async close() {}
}

// ---- is it working? ----------------------------------------------------------------------

type PdfHealth = {
  status: 'unchecked' | 'ok' | 'failing' | 'missing'
  /** For the logs and operators, never shown to API users */
  error?: string
}
let health: PdfHealth = { status: 'unchecked' }

export const pdfHealth = (): Readonly<PdfHealth> => health

/** Every render reports how it went, so /health reflects reality */
class Tracked implements PdfRenderer {
  constructor(private readonly inner: PdfRenderer) {}
  get name() {
    return this.inner.name
  }
  async render(job: RenderJob) {
    try {
      const pdf = await this.inner.render(job)
      health = { status: 'ok' }
      return pdf
    } catch (e) {
      health = {
        status: this.inner instanceof MissingRenderer ? 'missing' : 'failing',
        error: String((e as Error)?.message ?? e).slice(0, 300),
      }
      throw e
    }
  }
  close() {
    return this.inner.close()
  }
}

/**
 * Renders a one-line page at startup. A broken renderer (Chrome missing a
 * library, no sandbox, Gotenberg unreachable) shows up in the logs and on
 * /health at boot, instead of as a 500 for the first landlord who asks for a
 * rent card. Also starts Chrome, so that landlord doesn't wait for it.
 */
export async function checkPdfRenderer(): Promise<boolean> {
  try {
    const pdf = await getRenderer().render({
      html: '<!doctype html><p>ok</p>',
      paper: 'A4',
      margin: { top: 10, right: 10, bottom: 10, left: 10 },
    })
    if (pdf.subarray(0, 5).toString() !== '%PDF-') throw new Error('Not a PDF')
    logger.info(`PDF renderer works (${getRenderer().name})`)
    return true
  } catch (e) {
    logger.error(
      `PDF renderer FAILED (${getRenderer().name}): agreements, rent cards and receipts can't be generated. ${health.error ?? e}`,
    )
    return false
  }
}

let current: PdfRenderer | null = null

export function getRenderer(): PdfRenderer {
  if (!current) {
    if (envConfig.gotenbergUrl)
      current = new Tracked(new GotenbergRenderer(envConfig.gotenbergUrl))
    else if (!envConfig.isProduction || envConfig.pdfRenderer === 'chromium') {
      current = new Tracked(new ChromiumRenderer())
    } else current = new Tracked(new MissingRenderer())
  }
  return current
}

/** Tests swap in a fake; null resets to the configured one */
export async function setRenderer(next: PdfRenderer | null) {
  await current?.close()
  current = next && new Tracked(next)
}

export async function closeRenderer() {
  await current?.close()
  current = null
}
