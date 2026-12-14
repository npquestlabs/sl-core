import crypto from 'crypto'
import { Prisma } from '../../generated/prisma'
import envConfig from '../configs/environment'
import { AppError } from '../util/error'
import { logger } from '../configs/logger'

const BASE_URL = 'https://api.paystack.co'

/** The parts of a Paystack transaction we rely on. */
export type PaystackTransaction = {
  status: 'success' | 'failed' | 'abandoned' | 'reversed' | string
  reference: string
  amount: number // in the currency subunit (pesewas for GHS)
  currency: string
  channel?: string
  fees?: number | null
  paid_at?: string | null
}

export type PaystackWebhookEvent = {
  event: string
  data: PaystackTransaction
}

export const isPaystackConfigured = () => Boolean(envConfig.paystackSecretKey)

function secretKey(): string {
  if (!envConfig.paystackSecretKey) {
    throw new AppError('Online payments are not configured', 503)
  }
  return envConfig.paystackSecretKey
}

/**
 * @param userError when set, a 4xx from Paystack means the user's input was wrong
 *   (e.g. an invalid account number): answer 400 with this message instead of 502.
 */
async function call<T>(
  path: string,
  init: RequestInit = {},
  userError?: string,
): Promise<T> {
  let res: Response
  try {
    res = await fetch(BASE_URL + path, {
      ...init,
      headers: {
        Authorization: `Bearer ${secretKey()}`,
        'Content-Type': 'application/json',
        ...init.headers,
      },
      signal: AbortSignal.timeout(15_000),
    })
  } catch (error) {
    if (error instanceof AppError) throw error
    logger.error('Paystack request failed', { path, error })
    throw new AppError('Payment provider is unreachable, try again', 502)
  }

  const body = (await res.json().catch(() => null)) as {
    status?: boolean
    message?: string
    data?: T
  } | null

  if (userError && res.status >= 400 && res.status < 500) {
    logger.warn('Paystack rejected user input', { path, status: res.status, body })
    throw new AppError(
      body?.message ? `${userError}: ${body.message}` : userError,
      400,
    )
  }
  if (!res.ok || !body?.status || !body.data) {
    logger.error('Paystack error response', { path, status: res.status, body })
    throw new AppError('Payment provider rejected the request', 502)
  }
  return body.data
}

/** Money in major units (e.g. 1500.50 GHS) -> integer subunits (150050 pesewas). */
export const toSubunit = (amount: string | number) =>
  Math.round(Number(amount) * 100)

export async function initializeTransaction(input: {
  email: string
  amount: string | number
  currency: string
  reference: string
  metadata?: Record<string, unknown>
  /** Landlord's subaccount: Paystack settles the money straight to them */
  subaccount?: string
}) {
  return call<{ authorization_url: string; access_code: string; reference: string }>(
    '/transaction/initialize',
    {
      method: 'POST',
      body: JSON.stringify({
        email: input.email,
        amount: toSubunit(input.amount),
        ...(input.subaccount && {
          subaccount: input.subaccount,
          // Paystack deducts its fee from the subaccount's share; the tenant has
          // already paid that fee on top (see grossUpForFee), so the landlord nets the rent.
          bearer: 'subaccount',
        }),
        currency: input.currency,
        reference: input.reference,
        callback_url: envConfig.paymentCallbackUrl,
        metadata: input.metadata,
      }),
    },
  )
}

export async function verifyTransaction(reference: string) {
  return call<PaystackTransaction>(
    `/transaction/verify/${encodeURIComponent(reference)}`,
  )
}

/**
 * Paystack signs each webhook: HMAC-SHA512 of the raw body with our secret key.
 * Compared in constant time so the signature can't be guessed byte by byte.
 */
export function isValidWebhookSignature(
  rawBody: Buffer | undefined,
  signature: string | undefined,
): boolean {
  if (!rawBody || !signature || !envConfig.paystackSecretKey) return false
  const expected = crypto
    .createHmac('sha512', envConfig.paystackSecretKey)
    .update(rawBody)
    .digest('hex')
  const a = Buffer.from(expected)
  const b = Buffer.from(signature)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

// ---------------------------------------------------------------------------
// Fees: the tenant pays Paystack's fee on top of the rent
// ---------------------------------------------------------------------------

/**
 * Paystack takes `percent` of whatever is charged. To leave the landlord with
 * exactly `amount`, charge amount / (1 - percent), rounded UP to the pesewa.
 */
export function grossUpForFee(amount: Prisma.Decimal, percent: number) {
  const Decimal = Prisma.Decimal
  const totalSubunits = amount
    .times(100)
    .dividedBy(new Decimal(1).minus(new Decimal(percent).dividedBy(100)))
    .ceil()
  const total = totalSubunits.dividedBy(100)
  return { amount, fee: total.minus(amount), total }
}

// ---------------------------------------------------------------------------
// Landlord payouts: banks, subaccounts
// ---------------------------------------------------------------------------

export type PaystackBank = { name: string; code: string; type: string; active?: boolean }
export type BankListType = 'bank' | 'mobile_money'

// Paystack's type names for Ghana: GhIPSS is the interbank network
const PAYSTACK_BANK_TYPE: Record<BankListType, string> = {
  bank: 'ghipss',
  mobile_money: 'mobile_money',
}

/**
 * The bank/MoMo provider list barely changes, so it is cached in memory for a day.
 * Per-server state, but harmless: a cache miss just costs one extra request.
 */
const BANK_CACHE_MS = 24 * 60 * 60 * 1000
const bankCache = new Map<BankListType, { expires: number; banks: PaystackBank[] }>()

export async function listBanks(type: BankListType): Promise<PaystackBank[]> {
  const cached = bankCache.get(type)
  if (cached && cached.expires > Date.now()) return cached.banks

  const banks = await call<PaystackBank[]>(
    `/bank?currency=GHS&type=${PAYSTACK_BANK_TYPE[type]}`,
  )
  const active = banks
    .filter((b) => b.active !== false)
    .map(({ name, code, type }) => ({ name, code, type }))
  bankCache.set(type, { expires: Date.now() + BANK_CACHE_MS, banks: active })
  return active
}

export const clearBankCache = () => bankCache.clear()

type SubaccountInput = {
  businessName: string
  bankCode: string
  accountNumber: string
  email: string
}

type PaystackSubaccount = {
  subaccount_code: string
  account_name?: string | null
  settlement_bank?: string
}

const subaccountBody = (input: SubaccountInput) =>
  JSON.stringify({
    business_name: input.businessName,
    settlement_bank: input.bankCode,
    account_number: input.accountNumber,
    percentage_charge: 0, // no platform fee: the landlord gets everything
    primary_contact_email: input.email,
  })

export function createSubaccount(input: SubaccountInput) {
  return call<PaystackSubaccount>(
    '/subaccount',
    { method: 'POST', body: subaccountBody(input) },
    'Paystack could not verify this account',
  )
}

export function updateSubaccount(code: string, input: SubaccountInput) {
  return call<PaystackSubaccount>(
    `/subaccount/${encodeURIComponent(code)}`,
    { method: 'PUT', body: subaccountBody(input) },
    'Paystack could not verify this account',
  )
}
