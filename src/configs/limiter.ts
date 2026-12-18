import type { Request } from 'express'
import rateLimit from 'express-rate-limit'
import envConfig from './environment'
import { AuthUser } from '../types'
import { verifyToken } from '../util/token'

const FIFTEEN_MINUTES = 15 * 60 * 1000

/**
 * Request limiter, per IP unless `keyFor` says otherwise. Counts live in this
 * process's memory, so with N servers a client effectively gets N × max; move
 * the store to Redis when scaling out. Skipped under tests so suites that
 * create many users don't throttle themselves; pass skipInTest: false to test
 * the limiter itself.
 */
export function createLimiter(
  max: number,
  {
    windowMs = FIFTEEN_MINUTES,
    skipInTest = true,
    keyFor = (req: Request) => `ip:${req.ip}`,
    skipWhen = (() => false) as (req: Request) => boolean,
  } = {},
) {
  return rateLimit({
    windowMs,
    max,
    keyGenerator: keyFor,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many requests, please try again later' },
    skip: (req) =>
      (skipInTest && envConfig.environment === 'test') || skipWhen(req),
  })
}

/**
 * Signed-in people are counted by account, everyone else by IP. Mobile
 * networks put many customers behind one address, so counting by IP alone
 * would let strangers use up each other's allowance. The token is verified,
 * not just read: a made-up one must not buy a fresh allowance.
 */
export function accountOrIp(req: Request): string {
  const header = req.headers.authorization
  if (header?.startsWith('Bearer ')) {
    try {
      return `user:${verifyToken<AuthUser>(header.slice(7), 'access').id}`
    } catch {
      // Expired or invalid: fall through to the address
    }
  }
  return `ip:${req.ip}`
}

/**
 * Everything: a loose ceiling against floods. One screen makes several
 * requests, so a busy landlord makes hundreds in 15 minutes.
 */
const limiterConfig = createLimiter(1000, { keyFor: accountOrIp })

/** Who an auth request is about: the email typed, else the signed-in account */
export function authSubject(req: Request): string | null {
  const body = req.body as
    | { email?: unknown; user?: { email?: unknown } }
    | undefined
  const email = body?.email ?? body?.user?.email
  if (typeof email === 'string' && email.trim()) {
    return `email:${email.trim().toLowerCase().slice(0, 255)}`
  }
  const key = accountOrIp(req)
  return key.startsWith('user:') ? key : null
}

/**
 * Login, registration, codes, password resets, invites: the endpoints people
 * guess against. Two limits, and a request must pass both:
 *
 * - per person and address: makes guessing one account's password slow, without
 *   strangers behind the same mobile network using up each other's tries, and
 *   without letting an attacker elsewhere lock the owner out
 * - per address: caps someone trying a few passwords on many accounts. Also the
 *   only limit on requests that name nobody (emailed tokens, Google codes)
 */
export function createAuthLimiters({
  perPerson = 20,
  perIp = 100,
  skipInTest = true,
} = {}) {
  return [
    createLimiter(perIp, { skipInTest }),
    createLimiter(perPerson, {
      skipInTest,
      keyFor: (req) => `${req.ip}|${authSubject(req)}`,
      skipWhen: (req) => authSubject(req) === null,
    }),
  ]
}

export const authLimiters = createAuthLimiters()

export default limiterConfig
