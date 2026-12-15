/**
 * Documents as PDFs: build the HTML from a template, render it in a browser.
 *
 * Receipts and rent cards are rendered on request from the records. A signed
 * agreement is rendered once at signing and stored (see agreement.service).
 */
import { logger } from '../configs/logger'
import { getStorage } from '../services/storage.service'
import { detectFileType } from '../util/file-type'
import { AgreementTerms } from '../util/agreement-terms'
import { AgreementOptions, AgreementSigning, agreementJob } from './agreement'
import { Logo } from './layout'
import { getRenderer } from './renderer'
import {
  CardPayment,
  CardPeriod,
  CardTotals,
  DocLease,
  rentCardJob,
} from './rent-card'
import { ReceiptPayment, ReceiptStanding, receiptJob } from './receipt'

export type { AgreementSigning, SignatureForPdf } from './agreement'
export { verifyUrl } from './agreement'
export type { DocLease, DocParty } from './rent-card'
export { receiptNumber } from './rent-card'

/**
 * The landlord's letterhead logo, if they have one. A missing or unreadable
 * logo is not worth failing a document over: it falls back to their initials.
 */
export async function loadLogo(
  logoKey: string | null | undefined,
): Promise<Logo | null> {
  if (!logoKey) return null
  try {
    const data = await getStorage().get(logoKey)
    const type = detectFileType(data)?.type
    if (type !== 'image/png' && type !== 'image/jpeg') return null
    return { data, contentType: type }
  } catch (e) {
    logger.warn(`Logo ${logoKey} could not be loaded`, e)
    return null
  }
}

export async function leaseAgreementPdf(
  terms: AgreementTerms,
  signing?: AgreementSigning,
  opts: AgreementOptions = {},
) {
  return getRenderer().render(await agreementJob(terms, signing, opts))
}

export function rentCardPdf(
  lease: DocLease,
  periods: CardPeriod[],
  payments: CardPayment[],
  totals: CardTotals,
  opts: { logo?: Logo | null; now?: Date } = {},
) {
  return getRenderer().render(
    rentCardJob(lease, periods, payments, totals, opts),
  )
}

export function receiptPdf(
  payment: ReceiptPayment,
  lease: DocLease,
  standing: ReceiptStanding,
  opts: { logo?: Logo | null } = {},
) {
  return getRenderer().render(receiptJob(payment, lease, standing, opts))
}
