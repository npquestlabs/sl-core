import http from 'http'
import { AddressInfo } from 'net'
import { html, raw } from '../src/documents/html'
import { DEFAULT_ACCENT, themeFor } from '../src/documents/theme'
import {
  ChromiumRenderer,
  GotenbergRenderer,
  RenderJob,
} from '../src/documents/renderer'
import { rentCardJob, DocLease } from '../src/documents/rent-card'
import { receiptJob } from '../src/documents/receipt'

const contrast = (hex: string) => {
  const lin = (v: number) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16)))
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05)
}

const lease: DocLease = {
  id: '3f2a9c1b-0000-4000-8000-000000000001',
  rentCurrency: 'GHS',
  rentAmount: '2500',
  rentFrequency: 'MONTHLY',
  startedAt: new Date('2026-10-01'),
  endsAt: new Date('2027-10-01'),
  unit: {
    label: 'B4',
    complex: { name: 'Palm Court', address: null, cityName: 'Accra' },
  },
  landlord: {
    firstName: 'Kwame',
    middleName: null,
    lastName: 'Asare',
    businessName: '<b>Asare</b> & Sons',
    phone: null,
    email: null,
  },
  tenant: {
    firstName: 'Ama',
    middleName: null,
    lastName: 'Mensah',
    phone: null,
    email: null,
  },
}

const job = (body: string): RenderJob => ({
  html: `<!DOCTYPE html><html><body>${body}</body></html>`,
  paper: 'A5',
  margin: { top: 10, right: 10, bottom: 10, left: 10 },
})

describe('HTML templates', () => {
  it('escapes everything interpolated, so typed text stays text', () => {
    const typed = `<script>alert(1)</script><img src=x onerror="alert(1)">'&`
    const out = html`<p title="${typed}">${typed}</p>`.toString()
    expect(out).not.toContain('<script>')
    expect(out).not.toContain('<img')
    expect(out).toContain('&lt;script&gt;')
    expect(out).toContain('&quot;alert(1)&quot;')
    expect(out).toContain('&#39;&amp;')
  })

  it('does not escape trusted fragments twice', () => {
    const inner = html`<b>${'a < b'}</b>`
    const out = html`<p>${inner}${[raw('<i>x</i>'), 'y & z']}</p>`.toString()
    expect(out).toBe('<p><b>a &lt; b</b><i>x</i>y &amp; z</p>')
  })

  it('escapes names in the documents themselves', () => {
    const card = rentCardJob(lease, [], [], {
      paid: '0',
      dueNow: '0',
      paidThrough: null,
      nextPayment: null,
    })
    expect(card.html).toContain('&lt;b&gt;Asare&lt;/b&gt; &amp; Sons')
    expect(card.html).not.toContain('<b>Asare</b>')
  })
})

describe('Brand colour', () => {
  it('uses the landlord colour when it is readable', () => {
    expect(themeFor('#1D4ED8').accent.toLowerCase()).toBe('#1d4ed8')
  })

  it.each(['#FFEE58', '#A7F3D0', '#ffffff'])(
    'darkens a pale colour (%s) until text on white is readable',
    (pale) => {
      const { accent, dark } = themeFor(pale)
      expect(contrast(accent)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(dark)).toBeGreaterThanOrEqual(4.5) // white text on the band
    },
  )

  it.each([null, '', 'red', 'red;}body{display:none', 'url(http://x)'])(
    'falls back to the default for anything that is not a hex colour (%s)',
    (bad) => {
      expect(themeFor(bad).accent.toLowerCase()).toBe(
        DEFAULT_ACCENT.toLowerCase(),
      )
    },
  )
})

describe('Logo and receipt content', () => {
  const logo = {
    data: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    contentType: 'image/png',
  }

  it('embeds the logo in the page instead of linking to it', () => {
    const r = receiptJob(
      {
        id: 'c0ffee12-0000-4000-8000-000000000000',
        paidAt: new Date('2026-12-08T11:20:00Z'),
        amount: '1000',
        tenantFee: null,
        currency: 'GHS',
        type: 'RENT',
        method: 'MOBILE_MONEY',
        transactionRef: 'MP1',
      },
      lease,
      {
        covered: { from: new Date('2026-12-01'), to: new Date('2027-01-01') },
        balanceAfter: '1500',
        paidThrough: new Date('2026-12-01'),
      },
      { logo },
    )
    expect(r.html).toContain(
      `data:image/png;base64,${logo.data.toString('base64')}`,
    )
    expect(r.html).not.toMatch(/(src|href)="https?:/)
    expect(r.paper).toBe('A5')
  })
})

describe('Chromium renderer', () => {
  let server: http.Server
  let hits: string[]
  let origin: string
  const renderer = new ChromiumRenderer()

  beforeAll(async () => {
    hits = []
    server = http.createServer((req, res) => {
      hits.push(req.url ?? '')
      res.end('x')
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(async () => {
    await renderer.close()
    await new Promise((r) => server.close(r))
  })

  // This test starts its own Chrome. A cold start on a machine busy with the
  // rest of the suite can take a while, so it gets more than the usual 20s.
  it('makes a PDF without fetching anything from the network', async () => {
    const pdf = await renderer.render(
      job(`
        <link rel="stylesheet" href="${origin}/css">
        <style>@import url(${origin}/import); body{background:url(${origin}/bg)}</style>
        <img src="${origin}/img">
        <iframe src="${origin}/frame"></iframe>
        <script>fetch('${origin}/script')</script>
        <p>Hello</p>`),
    )
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
    expect(hits).toEqual([])
  }, 60_000)
})

describe('Gotenberg renderer', () => {
  let server: http.Server
  let origin: string
  let reply: { status: number; body: string }
  let seen: { url?: string; body: string }

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        seen = { url: req.url, body: Buffer.concat(chunks).toString() }
        res.statusCode = reply.status
        res.end(reply.body)
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => new Promise((r) => server.close(r)))

  it('sends the page and footer as a Chromium conversion', async () => {
    reply = { status: 200, body: '%PDF-1.7 fake' }
    const pdf = await new GotenbergRenderer(origin).render({
      ...job('<p>Hi</p>'),
      footerHtml: '<span class="pageNumber"></span>',
    })
    expect(pdf.toString()).toBe('%PDF-1.7 fake')
    expect(seen.url).toBe('/forms/chromium/convert/html')
    expect(seen.body).toContain('filename="index.html"')
    expect(seen.body).toContain('filename="footer.html"')
    expect(seen.body).toContain('<p>Hi</p>')
    expect(seen.body).toContain('name="printBackground"')
  })

  it('reports a failed conversion as a bad gateway, without the details', async () => {
    reply = { status: 500, body: 'chromium crashed at /internal/path' }
    await expect(
      new GotenbergRenderer(origin).render(job('<p>x</p>')),
    ).rejects.toMatchObject({
      statusCode: 502,
    })
  })
})
