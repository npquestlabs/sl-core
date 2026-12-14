/**
 * PDF documents, rendered in memory on request. Nothing is stored: each one
 * is derived from records that don't change (a completed payment, a lease's
 * terms), so regenerating gives the same document and there is no stale copy
 * or public link to worry about.
 */
import PDFDocument from 'pdfkit'
import envConfig from '../configs/environment'
import {
  LeaseStatus,
  PaymentMethod,
  PaymentType,
  Prisma,
  RentFrequency,
  UnitType,
} from '../../generated/prisma'

type Doc = InstanceType<typeof PDFDocument>
type Money = Prisma.Decimal | string | number

type Person = {
  firstName: string
  lastName: string
  middleName?: string | null
  phone?: string | null
  email?: string | null
}

export type LeaseForPdf = {
  id: string
  status: LeaseStatus | null
  startedAt: Date
  endsAt: Date
  terminatedAt: Date | null
  rentAmount: Money
  rentCurrency: string
  rentFrequency: RentFrequency
  advanceSeconds: number | null
  noticePeriod: number | null
  rules: string | null
  landlord: Person
  tenant: Person
  unit: {
    label: string
    type: UnitType | null
    complex: { name: string; address: string | null; cityName: string }
  }
}

export type RentCardPayment = {
  paidAt: Date | null
  amount: Money
  method: PaymentMethod | null
  transactionRef: string | null
}

export type ReceiptForPdf = {
  id: string
  paidAt: Date | null
  amount: Money
  tenantFee: Money | null
  currency: string
  type: PaymentType
  method: PaymentMethod | null
  transactionRef: string | null
  lease: Pick<LeaseForPdf, 'id' | 'landlord' | 'tenant' | 'unit'>
}

// ---- formatting --------------------------------------------------------------

const dateFmt = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC', // the same date whatever server it runs on
})
export const formatDate = (d: Date | null | undefined) =>
  d ? dateFmt.format(new Date(d)) : '-'

export const formatMoney = (currency: string, amount: Money) => {
  const [whole, cents] = new Prisma.Decimal(amount).toFixed(2).split('.')
  return `${currency} ${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${cents}`
}

const FREQUENCY: Record<RentFrequency, string> = {
  MONTHLY: 'per month',
  QUARTERLY: 'per quarter (every 3 months)',
  BIANNUAL: 'every 6 months',
  YEARLY: 'per year',
}

const METHOD: Record<PaymentMethod, string> = {
  MOBILE_MONEY: 'Mobile money',
  BANK_TRANSFER: 'Bank transfer',
  CARD: 'Card',
  CASH: 'Cash',
}

const PAYMENT_TYPE: Record<PaymentType, string> = {
  RENT: 'Rent',
  UTILITY: 'Utilities',
  MAINTENANCE: 'Maintenance',
  DEPOSIT: 'Deposit',
}

const fullName = (p: Person) =>
  [p.firstName, p.middleName, p.lastName].filter(Boolean).join(' ')

const premises = (u: LeaseForPdf['unit']) =>
  [
    `Unit ${u.label}${u.type ? ` (${u.type.toLowerCase()})` : ''}`,
    u.complex.name,
    u.complex.address,
    u.complex.cityName,
  ]
    .filter(Boolean)
    .join(', ')

/** Advance paid, in whole months where it divides evenly, else days. */
function advance(seconds: number | null) {
  if (!seconds || seconds <= 0) return 'None'
  const days = Math.round(seconds / 86400)
  return days % 30 === 0
    ? `${days / 30} month${days === 30 ? '' : 's'}`
    : `${days} day${days === 1 ? '' : 's'}`
}

// ---- layout -------------------------------------------------------------------

const MARGIN = 56

function newDoc(title: string) {
  return new PDFDocument({
    size: 'A4',
    margin: MARGIN,
    bufferPages: true, // so footers can say "page x of y"
    // Uncompressed under test so assertions can read the text
    compress: envConfig.environment !== 'test',
    info: { Title: title, Author: 'Smart Landlord', Creator: 'Smart Landlord' },
  })
}

function render(doc: Doc): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    doc.on('data', (c: Buffer) => chunks.push(c))
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)
    doc.end()
  })
}

function header(doc: Doc, title: string, reference: string) {
  doc.font('Helvetica-Bold').fontSize(20).text(title, { align: 'center' })
  doc
    .font('Helvetica')
    .fontSize(9)
    .fillColor('#555')
    .text(reference, { align: 'center' })
    .fillColor('black')
  doc.moveDown(1.5)
}

function section(doc: Doc, title: string) {
  doc.moveDown(0.6)
  doc.font('Helvetica-Bold').fontSize(12).text(title)
  const y = doc.y + 2
  doc
    .moveTo(MARGIN, y)
    .lineTo(doc.page.width - MARGIN, y)
    .strokeColor('#bbb')
    .stroke()
  doc.moveDown(0.5).font('Helvetica').fontSize(10.5)
}

function field(doc: Doc, label: string, value: string) {
  doc.font('Helvetica-Bold').text(`${label}: `, { continued: true })
  doc.font('Helvetica').text(value)
}

function footers(doc: Doc, note: string) {
  const { start, count } = doc.bufferedPageRange()
  for (let i = start; i < start + count; i++) {
    doc.switchToPage(i)
    // The footer sits inside the bottom margin. Lift the margin while writing
    // it, or pdfkit decides the page is full and starts a blank new one.
    const bottom = doc.page.margins.bottom
    doc.page.margins.bottom = 0
    doc
      .fontSize(8)
      .fillColor('#777')
      .text(
        `${note}   Page ${i + 1} of ${count}`,
        MARGIN,
        doc.page.height - 36,
        {
          width: doc.page.width - MARGIN * 2,
          align: 'center',
          lineBreak: false,
        },
      )
    doc.page.margins.bottom = bottom
  }
  doc.fillColor('black')
}

function partyLines(doc: Doc, role: string, p: Person) {
  field(doc, role, fullName(p))
  if (p.phone) field(doc, 'Phone', p.phone)
  if (p.email) field(doc, 'Email', p.email)
  doc.moveDown(0.4)
}

// ---- documents ----------------------------------------------------------------

export function leaseAgreementPdf(lease: LeaseForPdf, now = new Date()) {
  const doc = newDoc('Tenancy Agreement')
  header(doc, 'Tenancy Agreement', `Reference ${lease.id}`)

  section(doc, '1. Parties')
  partyLines(doc, 'Landlord', lease.landlord)
  partyLines(doc, 'Tenant', lease.tenant)

  section(doc, '2. Premises')
  doc.text(premises(lease.unit))

  section(doc, '3. Term')
  field(doc, 'Starts', formatDate(lease.startedAt))
  field(doc, 'Ends', formatDate(lease.endsAt))
  if (lease.terminatedAt) {
    field(doc, 'Terminated early on', formatDate(lease.terminatedAt))
  }
  field(doc, 'Notice period', `${lease.noticePeriod ?? 30} days`)

  section(doc, '4. Rent')
  field(
    doc,
    'Rent',
    `${formatMoney(lease.rentCurrency, lease.rentAmount)} ${FREQUENCY[lease.rentFrequency]}`,
  )
  field(doc, 'Advance paid', advance(lease.advanceSeconds))
  doc.text(
    'Rent for each period is due on the first day of that period and is overdue five days after.',
  )

  if (lease.rules?.trim()) {
    section(doc, '5. Additional terms')
    doc.text(lease.rules.trim())
  }

  section(doc, 'Signatures')
  doc.moveDown(1.5)
  for (const [role, person] of [
    ['Landlord', lease.landlord],
    ['Tenant', lease.tenant],
  ] as const) {
    doc.text(`${role}: ${fullName(person)}`)
    doc.moveDown(1.2)
    doc.text('Signature: ______________________________     Date: ____________')
    doc.moveDown(1.5)
  }

  footers(doc, `Generated by Smart Landlord on ${formatDate(now)}.`)
  return render(doc)
}

export function rentCardPdf(
  lease: LeaseForPdf,
  payments: RentCardPayment[],
  totals: { paid: string; balance: string; paidThrough: Date | null },
  now = new Date(),
) {
  const doc = newDoc('Rent Card')
  header(doc, 'Rent Card', `Lease ${lease.id}`)

  section(doc, 'Tenancy')
  field(doc, 'Landlord', fullName(lease.landlord))
  field(doc, 'Tenant', fullName(lease.tenant))
  field(doc, 'Premises', premises(lease.unit))
  field(
    doc,
    'Rent',
    `${formatMoney(lease.rentCurrency, lease.rentAmount)} ${FREQUENCY[lease.rentFrequency]}`,
  )
  field(
    doc,
    'Term',
    `${formatDate(lease.startedAt)} to ${formatDate(lease.endsAt)}`,
  )

  section(doc, 'Rent payments received')
  const cols = [MARGIN, MARGIN + 110, MARGIN + 230, MARGIN + 340]
  const row = (cells: string[], bold = false) => {
    const y = doc.y
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica')
    cells.forEach((c, i) =>
      doc.text(c, cols[i], y, {
        width: (cols[i + 1] ?? doc.page.width - MARGIN) - cols[i] - 8,
      }),
    )
    doc.x = MARGIN
    doc.moveDown(0.3)
  }
  row(['Date', 'Amount', 'Method', 'Reference'], true)
  if (payments.length === 0) {
    doc.font('Helvetica').text('No rent payments recorded yet.', MARGIN)
  }
  for (const p of payments) {
    row([
      formatDate(p.paidAt),
      formatMoney(lease.rentCurrency, p.amount),
      p.method ? METHOD[p.method] : '-',
      p.transactionRef ?? '-',
    ])
  }

  section(doc, 'Summary')
  field(doc, 'Total rent paid', formatMoney(lease.rentCurrency, totals.paid))
  field(
    doc,
    new Prisma.Decimal(totals.balance).isNegative()
      ? 'In credit'
      : 'Balance owed',
    formatMoney(lease.rentCurrency, new Prisma.Decimal(totals.balance).abs()),
  )
  field(
    doc,
    'Rent paid up to',
    totals.paidThrough ? formatDate(totals.paidThrough) : '-',
  )
  doc.moveDown(1)
  doc
    .fontSize(9)
    .fillColor('#555')
    .text(
      'Rent card kept under the Rent Act, 1963 (Act 220) of Ghana. Figures as of the date below.',
    )
    .fillColor('black')

  footers(doc, `Generated by Smart Landlord on ${formatDate(now)}.`)
  return render(doc)
}

export function receiptPdf(payment: ReceiptForPdf, now = new Date()) {
  const doc = newDoc('Payment Receipt')
  header(doc, 'Payment Receipt', `Receipt ${payment.id}`)

  doc
    .font('Helvetica-Bold')
    .fontSize(16)
    .fillColor('#1a7f37')
    .text('PAID', { align: 'center' })
    .fillColor('black')

  section(doc, 'Payment')
  field(doc, 'Date', formatDate(payment.paidAt))
  field(doc, 'Received from', fullName(payment.lease.tenant))
  field(doc, 'Received by', `${fullName(payment.lease.landlord)} (landlord)`)
  field(
    doc,
    'For',
    `${PAYMENT_TYPE[payment.type]}: ${premises(payment.lease.unit)}`,
  )
  field(doc, 'Method', payment.method ? METHOD[payment.method] : '-')
  if (payment.transactionRef)
    field(doc, 'Transaction reference', payment.transactionRef)

  section(doc, 'Amount')
  const fee = payment.tenantFee ? new Prisma.Decimal(payment.tenantFee) : null
  field(
    doc,
    PAYMENT_TYPE[payment.type],
    formatMoney(payment.currency, payment.amount),
  )
  if (fee && fee.greaterThan(0)) {
    field(doc, 'Processing fee', formatMoney(payment.currency, fee))
    field(
      doc,
      'Total paid',
      formatMoney(
        payment.currency,
        new Prisma.Decimal(payment.amount).plus(fee),
      ),
    )
  }

  footers(doc, `Generated by Smart Landlord on ${formatDate(now)}.`)
  return render(doc)
}
