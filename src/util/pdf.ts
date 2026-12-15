/**
 * PDF documents, rendered in memory. Receipts and rent cards are derived on
 * request from records (a completed payment, the ledger), so there is no stale
 * copy to worry about. A signed agreement is the exception: it is rendered
 * once at signing and stored, because what was signed must never change.
 */
import PDFDocument from 'pdfkit'
import envConfig from '../configs/environment'
import { maskIdNumber } from '../schemas/terms.schema'
import { amountInWords } from './amount-in-words'
import { AgreementTerms, partyName } from './agreement-terms'
import {
  EarlyTermination,
  IdType,
  LeaseStatus,
  PaymentMethod,
  PaymentType,
  Prisma,
  RenewalOption,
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
  advanceMonths: number
  noticePeriod: number | null
  houseRules: string[]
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

// ---- documents ----------------------------------------------------------------

const PERIOD_NOUN: Record<RentFrequency, string> = {
  MONTHLY: 'month',
  QUARTERLY: 'quarter',
  BIANNUAL: 'six-month period',
  YEARLY: 'year',
}

const ID_TYPE: Record<IdType, string> = {
  GH_CARD: 'Ghana Card',
  PASSPORT: 'Passport',
  VOTER_ID: "Voter's ID",
  DRIVER_LICENSE: "Driver's licence",
}

const dateTimeFmt = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
})

/** One party's e-signature, as recorded */
export type SignatureForPdf = {
  party: 'LANDLORD' | 'TENANT'
  typedName: string
  signedAt: Date
  otpSentTo: string
  ipAddress: string | null
  signerAddress: string | null
  signerIdType: IdType | null
  signerIdNumber: string | null
  witnessName: string | null
  witnessAddress: string | null
  witnessPhone: string | null
}

export type AgreementSigning = {
  version: number
  verificationCode: string
  signatures: SignatureForPdf[]
}

/** "41.66.12.7" -> "41.66.•.•": enough to show where from, not who */
const maskIp = (ip: string | null) => {
  if (!ip) return null
  const v4 = ip.replace(/^::ffff:/, '').split('.')
  return v4.length === 4
    ? `${v4[0]}.${v4[1]}.•.•`
    : `${ip.split(':').slice(0, 3).join(':')}:…`
}

/**
 * The tenancy agreement. Unsigned (no `signing`), it is a draft preview with
 * blank signature lines. Signed, it carries each party's e-signature record and
 * a verification code, and is rendered once and stored: see agreement.service.
 */
export function leaseAgreementPdf(
  terms: AgreementTerms,
  signing?: AgreementSigning,
  {
    draft = true,
    now = new Date(),
    terminatedAt = null,
  }: {
    draft?: boolean
    now?: Date
    /** Live copies only: a signed original says what was agreed, not what happened after */
    terminatedAt?: Date | null
  } = {},
) {
  const doc = newDoc('Tenancy Agreement')
  const cur = terms.rentCurrency
  const m = (a: string) => `${amountInWords(a, cur)} (${formatMoney(cur, a)})`
  const signed = (party: SignatureForPdf['party']) =>
    signing?.signatures.find((x) => x.party === party)

  header(
    doc,
    'Tenancy Agreement',
    signing
      ? `Agreement ${terms.leaseId}, version ${signing.version}`
      : draft
        ? 'DRAFT: not signed. Terms may still change.'
        : `Copy of the agreed terms of lease ${terms.leaseId}. Not an e-signed original.`,
  )

  let n = 0
  const clause = (title: string) => section(doc, `${++n}. ${title}`)

  clause('The parties')
  for (const [role, p, sig] of [
    ['Landlord', terms.landlord, signed('LANDLORD')],
    ['Tenant', terms.tenant, signed('TENANT')],
  ] as const) {
    // What the signer declared when signing beats what we knew when sending
    const address = sig?.signerAddress ?? p.address
    const idType = sig?.signerIdType ?? p.idType
    const idNumber = sig?.signerIdNumber ?? p.idNumber
    field(doc, role, partyName(p))
    if (p.businessName) field(doc, 'Trading as', p.businessName)
    if (address) field(doc, 'Address', address)
    if (idType && idNumber) {
      field(doc, ID_TYPE[idType], maskIdNumber(idNumber) ?? '')
    }
    if (p.phone) field(doc, 'Phone', p.phone)
    if (p.email) field(doc, 'Email', p.email)
    doc.moveDown(0.4)
  }

  const pr = terms.premises
  clause('The premises')
  doc.text(
    [
      `Unit ${pr.unitLabel}${pr.unitType ? ` (${pr.unitType.toLowerCase()})` : ''}`,
      pr.complexName,
      pr.address,
      pr.cityName,
    ]
      .filter(Boolean)
      .join(', ') + '.',
  )
  const rooms = [
    pr.bedrooms != null
      ? `${pr.bedrooms} bedroom${pr.bedrooms === 1 ? '' : 's'}`
      : null,
    pr.bathrooms != null
      ? `${pr.bathrooms} bathroom${pr.bathrooms === 1 ? '' : 's'}`
      : null,
    ...pr.features,
  ].filter(Boolean)
  if (rooms.length) doc.text(`With ${rooms.join(', ')}.`)

  clause('Term')
  doc.text(
    `The tenancy runs from ${formatDate(new Date(terms.startedAt))} to ${formatDate(new Date(terms.endsAt))}.`,
  )
  if (terminatedAt) {
    field(doc, 'Terminated early on', formatDate(terminatedAt))
  }
  if (terms.renewal === RenewalOption.BY_AGREEMENT) {
    doc.text(
      'It may be renewed by written agreement of both parties, at a rent reviewed in line with the Rent Act.',
    )
  } else if (terms.renewal === RenewalOption.AUTOMATIC) {
    doc.text(
      'It renews for the same length on the same terms unless either party gives notice before it ends.',
    )
  } else if (terms.renewal === RenewalOption.NONE) {
    doc.text('It ends on the end date and is not renewable.')
  }

  clause('Rent')
  doc.text(
    `The rent is ${m(terms.rentAmount)} per ${PERIOD_NOUN[terms.rentFrequency]}, due in advance on the first day of each ${PERIOD_NOUN[terms.rentFrequency]} of the tenancy, and overdue five days after.`,
  )
  if (terms.advanceMonths > 0) {
    doc.moveDown(0.3)
    doc.text(
      `The Tenant pays ${terms.advanceMonths} month${terms.advanceMonths === 1 ? '' : 's'} of rent in advance on signing.`,
    )
    if (terms.advanceMonths > 6) {
      doc.text(
        'Both parties acknowledge that section 25(5) of the Rent Act, 1963 (Act 220) limits advance rent to six months, and that the Tenant pays the additional months of their own free will.',
      )
    }
  }

  if (terms.depositAmount && Number(terms.depositAmount) > 0) {
    clause('Security deposit')
    doc.text(
      `The Tenant pays a security deposit of ${m(terms.depositAmount)}. The Landlord refunds it${terms.depositRefundDays != null ? ` within ${terms.depositRefundDays} days of` : ' after'} the end of the tenancy, less the cost of any damage beyond fair wear and tear and any rent owed.`,
    )
  }

  if (terms.lateFeeAmount && Number(terms.lateFeeAmount) > 0) {
    clause('Late payment')
    doc.text(
      `Rent paid after it is overdue attracts a late fee of ${formatMoney(cur, terms.lateFeeAmount)}${terms.lateFeeCap ? `, up to ${formatMoney(cur, terms.lateFeeCap)} for any one rent period` : ''}.`,
    )
  }

  clause('Use of the premises')
  doc.text(
    `The premises are let as a private residence${terms.maxOccupants != null ? ` for no more than ${terms.maxOccupants} occupant${terms.maxOccupants === 1 ? '' : 's'}` : ''}. The Tenant shall not sublet, assign or part with possession without the Landlord's written consent.`,
  )

  if (terms.utilities.length) {
    clause('Utilities and services')
    const by = (payer: 'TENANT' | 'LANDLORD') =>
      terms.utilities.filter((u) => u.payer === payer).map((u) => u.item)
    const tenantPays = by('TENANT')
    const landlordPays = by('LANDLORD')
    if (tenantPays.length)
      field(doc, 'The Tenant pays for', tenantPays.join(', '))
    if (landlordPays.length)
      field(doc, 'The Landlord pays for', landlordPays.join(', '))
  }

  clause("The Landlord's obligations")
  doc.text(
    'The Landlord shall give the Tenant quiet enjoyment of the premises, keep the structure and shared areas in good repair, issue a rent card, and register this agreement with the Rent Control Department within fourteen days of signing.',
  )

  clause('Inspections')
  doc.text(
    `The parties inspect the premises together at move-in and at move-out. The Landlord may otherwise inspect at reasonable hours${terms.inspectionNoticeHours != null ? ` after giving at least ${terms.inspectionNoticeHours} hours' notice` : ' after giving reasonable notice'}.`,
  )

  clause('Ending the tenancy')
  doc.text(
    `The Tenant may end the tenancy by giving ${terms.noticePeriodDays} days' written notice. The Landlord may recover possession only on the grounds and by the procedure set out in the Rent Act, 1963 (Act 220).`,
  )
  if (
    terms.earlyTermination === EarlyTermination.ADVANCE_REFUNDED_AFTER_NOTICE
  ) {
    doc.text(
      'If the Tenant leaves early, rent paid in advance for the time after the notice period ends is refunded.',
    )
  } else if (terms.earlyTermination === EarlyTermination.ADVANCE_FORFEITED) {
    doc.text(
      'If the Tenant leaves early, rent paid in advance is not refunded.',
    )
  } else if (terms.earlyTermination === EarlyTermination.NOT_ALLOWED) {
    doc.text(
      'The tenancy may not be ended early by the Tenant except by agreement with the Landlord.',
    )
  }

  if (terms.houseRules.length) {
    clause('House rules')
    terms.houseRules.forEach((rule, i) =>
      doc.text(`(${String.fromCharCode(97 + (i % 26))}) ${rule}`),
    )
  }

  if (terms.specialTerms) {
    clause('Special terms')
    doc.text(terms.specialTerms)
  }

  clause('Disputes and law')
  doc.text(
    'The parties will first try to settle any dispute between themselves, and may then refer it to the Rent Control Department and the courts of Ghana. This agreement is governed by the laws of Ghana, including the Rent Act, 1963 (Act 220), and is the whole agreement between the parties.',
  )

  section(doc, 'Signatures')
  for (const [role, p, party] of [
    ['Landlord', terms.landlord, 'LANDLORD'],
    ['Tenant', terms.tenant, 'TENANT'],
  ] as const) {
    const sig = signed(party)
    doc
      .font('Helvetica-Bold')
      .text(`${role}: ${partyName(p)}`)
      .font('Helvetica')
    if (sig) {
      doc.text(
        `Signed electronically as "${sig.typedName}" on ${dateTimeFmt.format(sig.signedAt)} UTC, confirmed by a one-time code sent to ${sig.otpSentTo}${sig.ipAddress ? `, from ${maskIp(sig.ipAddress)}` : ''}.`,
      )
      if (sig.witnessName) {
        doc.text(
          `Witness: ${[sig.witnessName, sig.witnessAddress, sig.witnessPhone].filter(Boolean).join(', ')}`,
        )
      }
    } else {
      doc.moveDown(1.2)
      doc.text(
        'Signature: ______________________________     Date: ____________',
      )
      doc.moveDown(0.6)
      doc.text(
        'Witness name, address and phone: ______________________________________',
      )
    }
    doc.moveDown(1)
  }

  footers(
    doc,
    signing
      ? `Verify this copy at ${verifyUrl(signing.verificationCode)} (code ${signing.verificationCode}).`
      : `Generated by Smart Landlord on ${formatDate(now)}. Not signed electronically.`,
  )
  return render(doc)
}

export const verifyUrl = (code: string) =>
  `${envConfig.publicApiUrl}/api/v1/verify/${code}`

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
