/** The rent card (A4): every rent period with what was paid, and every payment received. */
import { PaymentMethod, Prisma, RentFrequency } from '../../generated/prisma'
import {
  METHOD,
  Money,
  PER_PERIOD,
  formatAmount,
  formatDate,
  formatMonth,
  formatMoneyShort,
  formatShortDate,
  initials,
} from './format'
import { html } from './html'
import { Logo, footer, letterhead, page } from './layout'
import { RenderJob } from './renderer'
import { themeFor } from './theme'

export type DocParty = {
  firstName: string
  middleName: string | null
  lastName: string
  businessName?: string | null
  address?: string | null
  phone: string | null
  email: string | null
  brandColor?: string | null
}

export type DocLease = {
  id: string
  rentCurrency: string
  rentAmount: Money
  rentFrequency: RentFrequency
  startedAt: Date
  endsAt: Date
  unit: {
    label: string
    complex: { name: string; address: string | null; cityName: string }
  }
  landlord: DocParty
  tenant: DocParty
}

export type CardPeriod = {
  dueDate: Date | string
  periodEnd: Date | string
  amount: string
  paid: string
  outstanding: string
  status: 'PAID' | 'UPCOMING' | 'DUE' | 'OVERDUE'
}

export type CardPayment = {
  id: string
  paidAt: Date | null
  amount: Money
  method: PaymentMethod | null
  transactionRef: string | null
}

export type CardTotals = {
  paid: string
  dueNow: string
  paidThrough: Date | string | null
  nextPayment: { dueDate: Date | string; amount: string } | null
}

export const fullName = (p: {
  firstName: string
  middleName?: string | null
  lastName: string
}) => [p.firstName, p.middleName, p.lastName].filter(Boolean).join(' ')

/** R-2026-3F2A9C1B: short enough to read out on the phone, unique via the payment id */
export const receiptNumber = (p: { id: string; paidAt: Date | null }) =>
  `R-${(p.paidAt ?? new Date()).getUTCFullYear()}-${p.id.replace(/-/g, '').slice(0, 8).toUpperCase()}`

export const letterheadFor = (landlord: DocParty, logo: Logo | null) => ({
  name: landlord.businessName || fullName(landlord),
  address: landlord.address ?? null,
  contact: [landlord.phone, landlord.email].filter(Boolean).join(' · ') || null,
  logo,
  monogram: initials(landlord).slice(0, 2),
})

const CHIP: Record<string, [string, string, string]> = {
  PAID: ['Paid', 'var(--tint)', 'var(--accent)'],
  PART: ['Part paid', 'var(--warn-bg)', 'var(--warn)'],
  DUE: ['Due', 'var(--warn-bg)', 'var(--warn)'],
  OVERDUE: ['Overdue', '#FBE3DF', '#9B2C1F'],
  UPCOMING: ['Upcoming', 'transparent', 'var(--muted)'],
}

const CSS = `
@page{size:A4}
.band{background:var(--dark);color:#fff;border-radius:9pt;padding:20pt 22pt 18pt;position:relative;overflow:hidden}
.band .letterhead .name{color:#fff}
.band .letterhead .sub{color:rgba(255,255,255,.7)}
.band .letterhead .mark{background:rgba(255,255,255,.14)}
.band .kicker{font-size:7.5pt;font-weight:700;letter-spacing:.22em;color:#E3C27E;margin-top:18pt}
.band h1{font-family:'Source Serif 4',Georgia,serif;font-size:24pt;font-weight:700;margin-top:4pt}
.band .addr{font-size:8.5pt;color:rgba(255,255,255,.72);margin-top:3pt}
.band .facts{display:grid;grid-template-columns:repeat(4,1fr);gap:12pt;margin-top:16pt;padding-top:12pt;border-top:1pt solid rgba(255,255,255,.18)}
.band .facts .label{color:rgba(255,255,255,.6)}
.band .facts .v{font-size:9.5pt;font-weight:600;margin-top:2pt}
.rings{position:absolute;right:-60pt;top:-80pt;width:220pt;height:220pt;border-radius:50%;border:1pt solid rgba(227,194,126,.25);box-shadow:0 0 0 22pt transparent,0 0 0 23pt rgba(227,194,126,.18)}
.tiles{display:grid;grid-template-columns:repeat(3,1fr);gap:10pt;margin-top:14pt}
.tile{border:1pt solid var(--rule);border-radius:8pt;padding:10pt 12pt}
.tile.warn{background:var(--warn-bg);border-color:#EADBB8}
.tile .k{font-size:8pt;color:var(--muted)}
.tile.warn .k{color:var(--warn)}
.tile .v{font-family:'Space Grotesk',sans-serif;font-size:16pt;font-weight:600;margin-top:2pt}
.tile.warn .v{color:#5C3F0B}
h2{font-size:9.5pt;font-weight:700;margin:16pt 0 7pt;break-after:avoid}
table{width:100%;border-collapse:collapse;font-size:8.5pt;font-variant-numeric:tabular-nums}
thead{display:table-header-group}
th{font-size:6.5pt;letter-spacing:.1em;font-weight:700;color:var(--muted);text-align:left;text-transform:uppercase;padding:0 6pt 6pt;border-bottom:1.2pt solid var(--accent)}
td,tbody th{padding:4.5pt 6pt;border-bottom:.75pt solid #E6ECE8;text-align:left}
tbody th{font-weight:600;color:var(--ink);font-size:8.5pt;letter-spacing:0;text-transform:none}
tr{break-inside:avoid}
tr.future td,tr.future th{color:#8A968F;font-weight:400}
tfoot td,tfoot th{border-bottom:none;border-top:1.2pt solid var(--accent);font-weight:700;padding-top:8pt;font-size:9pt;text-transform:none;letter-spacing:0;color:var(--ink)}
.owed{color:var(--warn);font-weight:700}
.note{margin-top:14pt;font-size:7.5pt;color:var(--muted);line-height:1.6}
`

const MARGIN = { top: 14, right: 16, bottom: 16, left: 16 }

export function rentCardJob(
  lease: DocLease,
  periods: CardPeriod[],
  payments: CardPayment[],
  totals: CardTotals,
  { logo = null, now = new Date() }: { logo?: Logo | null; now?: Date } = {},
): RenderJob {
  const theme = themeFor(lease.landlord.brandColor)
  const cur = lease.rentCurrency
  const c = lease.unit.complex

  let running = new Prisma.Decimal(0)
  const rows = periods.map((p) => {
    const future = p.status === 'UPCOMING'
    if (!future) running = running.plus(p.outstanding)
    const part = p.status !== 'PAID' && Number(p.paid) > 0
    const [label, bg, fg] = CHIP[part ? 'PART' : p.status]
    return html`<tr class="${future ? 'future' : ''}">
      <th scope="row">${formatMonth(p.dueDate)}</th>
      <td>${formatShortDate(p.dueDate)}</td>
      <td class="num">${formatAmount(p.amount)}</td>
      <td class="num">${Number(p.paid) > 0 ? formatAmount(p.paid) : '-'}</td>
      <td class="num ${!future && running.gt(0) ? 'owed' : ''}">
        ${future ? '-' : formatAmount(running)}
      </td>
      <td>
        <span
          class="chip"
          style="background:${bg};color:${fg};${label === 'Upcoming'
            ? 'border:.75pt solid #C9D3CD'
            : ''}"
          >${label}</span
        >
      </td>
    </tr>`
  })

  const charged = periods
    .filter((p) => p.status !== 'UPCOMING')
    .reduce((a, p) => a.plus(p.amount), new Prisma.Decimal(0))
  const owed = Number(totals.dueNow) > 0

  const body = html` <section class="band">
      <div class="rings"></div>
      ${letterhead(
        letterheadFor(lease.landlord, logo),
        html`<div
          class="sub"
          style="text-align:right;color:rgba(255,255,255,.7);font-size:7.5pt"
        >
          Card for lease<br /><strong style="color:#fff"
            >${lease.id.slice(0, 8).toUpperCase()}</strong
          >
        </div>`,
      )}
      <div class="kicker">RENT CARD</div>
      <h1>Unit ${lease.unit.label}, ${c.name}</h1>
      <div class="addr">
        ${[c.address, c.cityName].filter(Boolean).join(', ')} · Issued under the
        Rent Act, 1963 (Act 220)
      </div>
      <div class="facts">
        <div>
          <div class="label">Tenant</div>
          <div class="v">${fullName(lease.tenant)}</div>
        </div>
        <div>
          <div class="label">Landlord</div>
          <div class="v">${fullName(lease.landlord)}</div>
        </div>
        <div>
          <div class="label">Term</div>
          <div class="v">
            ${formatShortDate(lease.startedAt)} to
            ${formatShortDate(lease.endsAt)}
          </div>
        </div>
        <div>
          <div class="label">Rent</div>
          <div class="v">
            ${formatMoneyShort(cur, lease.rentAmount)}
            ${PER_PERIOD[lease.rentFrequency]}
          </div>
        </div>
      </div>
    </section>

    <section class="tiles" aria-label="Standing">
      <div class="tile">
        <div class="k">Paid so far</div>
        <div class="v">${formatMoneyShort(cur, totals.paid)}</div>
      </div>
      <div class="tile ${owed ? 'warn' : ''}">
        <div class="k">Owed today</div>
        <div class="v">${formatMoneyShort(cur, totals.dueNow)}</div>
      </div>
      <div class="tile">
        <div class="k">${totals.nextPayment ? 'Next due' : 'Paid to'}</div>
        <div class="v">
          ${totals.nextPayment
            ? formatShortDate(totals.nextPayment.dueDate)
            : formatShortDate(totals.paidThrough)}
        </div>
      </div>
    </section>

    <h2>Rent periods as at ${formatDate(now)}</h2>
    <table>
      <thead>
        <tr>
          <th scope="col" style="width:16%">Period</th>
          <th scope="col" style="width:16%">Due</th>
          <th scope="col" class="num" style="width:16%">Rent</th>
          <th scope="col" class="num" style="width:16%">Paid</th>
          <th scope="col" class="num" style="width:18%">Balance</th>
          <th scope="col" style="width:18%">Status</th>
        </tr>
      </thead>
      <tbody>
        ${rows}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row">To date</th>
          <td></td>
          <td class="num">${formatAmount(charged)}</td>
          <td class="num">${formatAmount(totals.paid)}</td>
          <td class="num ${owed ? 'owed' : ''}">
            ${formatAmount(totals.dueNow)}
          </td>
          <td></td>
        </tr>
      </tfoot>
    </table>

    <h2>Payments received</h2>
    ${payments.length
      ? html`<table>
          <thead>
            <tr>
              <th scope="col" style="width:20%">Date</th>
              <th scope="col" style="width:20%">Method</th>
              <th scope="col" style="width:22%">Reference</th>
              <th scope="col" style="width:20%">Receipt</th>
              <th scope="col" class="num" style="width:18%">Amount</th>
            </tr>
          </thead>
          <tbody>
            ${payments.map(
              (p) =>
                html`<tr>
                  <th scope="row">${formatShortDate(p.paidAt)}</th>
                  <td>${p.method ? METHOD[p.method] : '-'}</td>
                  <td>${p.transactionRef ?? '-'}</td>
                  <td>${receiptNumber(p)}</td>
                  <td class="num">${formatAmount(p.amount)}</td>
                </tr>`,
            )}
          </tbody>
        </table>`
      : html`<p class="muted">No rent payments recorded yet.</p>`}

    <p class="note">
      Amounts in ${cur}. Payments are applied to the oldest unpaid period first.
      Each payment has its own numbered receipt. Generated ${formatDate(now)}
      from Smart Landlord records.
    </p>`

  return {
    html: page('Rent Card', theme, CSS, body),
    footerHtml: footer(
      `Rent card · ${fullName(lease.tenant)}`,
      'Smart Landlord',
      MARGIN.left,
    ),
    paper: 'A4',
    margin: MARGIN,
  }
}
