import crypto from 'crypto'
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

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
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
}) {
  return call<{ authorization_url: string; access_code: string; reference: string }>(
    '/transaction/initialize',
    {
      method: 'POST',
      body: JSON.stringify({
        email: input.email,
        amount: toSubunit(input.amount),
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
