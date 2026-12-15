/** A payment receipt (A5): the amount first and largest, then what it was for. */
import { PaymentMethod, PaymentType, Prisma } from '../../generated/prisma'
import { amountInWords } from '../util/amount-in-words'
import {
  METHOD,
  Money,
  formatAmount,
  formatDate,
  formatDateTime,
  formatMoney,
  formatShortDate,
} from './format'
import { html } from './html'
import { Logo, footer, letterhead, page } from './layout'
import { RenderJob } from './renderer'
import { DocLease, fullName, letterheadFor, receiptNumber } from './rent-card'
import { themeFor } from './theme'

export type ReceiptPayment = {
  id: string
  paidAt: Date | null
  amount: Money
  tenantFee: Money | null
  currency: string
  type: PaymentType
  method: PaymentMethod | null
  transactionRef: string | null
}

/** What this payment did to the tenant's account, worked out from the schedule */
export type ReceiptStanding = {
  /** The rent periods this payment paid into, if it was rent */
  covered: { from: Date; to: Date } | null
  /** Rent owed (positive) or paid ahead (negative) just after this payment */
  balanceAfter: string
  paidThrough: Date | null
}

const PAYMENT_TYPE: Record<PaymentType, string> = {
  RENT: 'Rent',
  UTILITY: 'Utilities',
  MAINTENANCE: 'Maintenance',
  DEPOSIT: 'Security deposit',
}

const CSS = `
@page{size:A5}
.bar{height:4pt;background:var(--accent);margin-bottom:16pt}
.no{text-align:right}
.no .label{color:var(--accent);letter-spacing:.18em}
.no .n{font-family:'Space Grotesk',sans-serif;font-size:11pt;font-weight:600;margin-top:2pt;white-space:nowrap}
.hero{margin-top:18pt;padding:20pt 20pt 16pt;border-radius:11pt;background:var(--dark);color:#fff;position:relative;overflow:hidden}
.hero .from{font-size:8.5pt;color:rgba(255,255,255,.72)}
.hero .amt{font-family:'Space Grotesk',sans-serif;font-size:32pt;font-weight:600;letter-spacing:-.02em;line-height:1;margin-top:6pt;white-space:nowrap}
.hero .cur{font-size:14pt;font-weight:500;color:rgba(255,255,255,.7);margin-right:4pt}
.hero .words{font-family:'Source Serif 4',Georgia,serif;font-style:italic;font-size:10pt;color:rgba(255,255,255,.82);margin-top:8pt;max-width:75%}
.stamp{position:absolute;right:16pt;top:16pt;width:62pt;height:62pt;border-radius:50%;border:2pt solid #E3C27E;color:#E3C27E;display:flex;flex-direction:column;align-items:center;justify-content:center;transform:rotate(-12deg);line-height:1.15}
.stamp b{font-family:'Space Grotesk',sans-serif;font-size:15pt;letter-spacing:.08em}
.stamp span{font-size:5.5pt;font-weight:700;letter-spacing:.06em}
dl{display:grid;grid-template-columns:1fr 1fr;gap:11pt 16pt;margin:16pt 0 0;font-size:9pt}
dd{margin:2pt 0 0;font-weight:600}
.lines{margin-top:16pt;border-top:1pt dashed #C9D3CD;padding-top:10pt;font-size:9pt;font-variant-numeric:tabular-nums}
.lines div{display:flex;justify-content:space-between;padding:3pt 0}
.lines .total{border-top:1pt solid var(--rule);margin-top:4pt;padding-top:7pt;font-weight:700}
.standing{margin-top:12pt;padding:9pt 12pt;border-radius:8pt;background:var(--tint);display:flex;justify-content:space-between;gap:10pt;font-size:8.5pt;color:var(--dark)}
.standing.owing{background:var(--warn-bg);color:#5C3F0B}
.mono{font-family:Consolas,'Courier New',monospace;font-size:8pt}
`

const MARGIN = { top: 10, right: 12, bottom: 14, left: 12 }

export function receiptJob(
  payment: ReceiptPayment,
  lease: DocLease,
  standing: ReceiptStanding,
  { logo = null }: { logo?: Logo | null } = {},
): RenderJob {
  const theme = themeFor(lease.landlord.brandColor)
  const cur = payment.currency
  const fee = payment.tenantFee ? new Prisma.Decimal(payment.tenantFee) : null
  const charged = fee ? new Prisma.Decimal(payment.amount).plus(fee) : null
  const balance = new Prisma.Decimal(standing.balanceAfter)
  const c = lease.unit.complex

  const body = html` <div class="bar"></div>
    ${letterhead(
      letterheadFor(lease.landlord, logo),
      html`<div class="no">
        <div class="label">Receipt</div>
        <div class="n">${receiptNumber(payment)}</div>
      </div>`,
    )}

    <section class="hero">
      <div class="from">Received from ${fullName(lease.tenant)}</div>
      <div class="amt">
        <span class="cur">${cur}</span>${formatAmount(payment.amount)}
      </div>
      <div class="words">${amountInWords(payment.amount, cur)} only</div>
      <div class="stamp">
        <b>PAID</b><span>${formatShortDate(payment.paidAt).toUpperCase()}</span>
      </div>
    </section>

    <dl>
      <div>
        <dt class="label">For</dt>
        <dd>
          ${PAYMENT_TYPE[payment.type]}, Unit ${lease.unit.label}, ${c.name}
        </dd>
      </div>
      <div>
        <dt class="label">${standing.covered ? 'Period covered' : 'Lease'}</dt>
        <dd>
          ${standing.covered
            ? `${formatShortDate(standing.covered.from)} to ${formatShortDate(standing.covered.to)}`
            : `${formatShortDate(lease.startedAt)} to ${formatShortDate(lease.endsAt)}`}
        </dd>
      </div>
      <div>
        <dt class="label">Paid on</dt>
        <dd>${payment.paidAt ? formatDateTime(payment.paidAt) : '-'}</dd>
      </div>
      <div>
        <dt class="label">Method</dt>
        <dd>${payment.method ? METHOD[payment.method] : '-'}</dd>
      </div>
      <div>
        <dt class="label">Reference</dt>
        <dd class="mono">${payment.transactionRef ?? '-'}</dd>
      </div>
      <div>
        <dt class="label">Received by</dt>
        <dd>${fullName(lease.landlord)}</dd>
      </div>
    </dl>

    ${fee && charged
      ? html`<section class="lines" aria-label="Charges">
          <div>
            <span class="muted">${PAYMENT_TYPE[payment.type]}</span
            ><span>${formatAmount(payment.amount)}</span>
          </div>
          <div>
            <span class="muted">Processing fee, paid by tenant</span
            ><span>${formatAmount(fee)}</span>
          </div>
          <div class="total">
            <span>Total charged</span><span>${formatMoney(cur, charged)}</span>
          </div>
        </section>`
      : ''}
    ${payment.type === PaymentType.RENT
      ? html`<section class="standing ${balance.gt(0) ? 'owing' : ''}">
          <span>Rent balance after this payment</span>
          <strong
            >${balance.gt(0)
              ? `${formatMoney(cur, balance)} owed`
              : `${formatMoney(cur, 0)}${standing.paidThrough ? ` · paid to ${formatDate(standing.paidThrough)}` : ''}`}</strong
          >
        </section>`
      : ''}`

  return {
    html: page(`Receipt ${receiptNumber(payment)}`, theme, CSS, body),
    footerHtml: footer(
      'Keep this receipt with your rent card',
      'Issued by Smart Landlord',
      MARGIN.left,
    ),
    paper: 'A5',
    margin: MARGIN,
  }
}
