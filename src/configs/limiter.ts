import rateLimit from 'express-rate-limit'
import envConfig from './environment'

const FIFTEEN_MINUTES = 15 * 60 * 1000

/**
 * Per-IP request limiter. Counts live in this process's memory, so with N
 * servers a client effectively gets N × max; move the store to Redis when
 * scaling out. Skipped under tests so suites that create many users don't
 * throttle themselves; pass skipInTest: false to test the limiter itself.
 */
export function createLimiter(
  max: number,
  { windowMs = FIFTEEN_MINUTES, skipInTest = true } = {},
) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many requests, please try again later' },
    skip: () => skipInTest && envConfig.environment === 'test',
  })
}

/** Everything: a loose ceiling against floods. */
const limiterConfig = createLimiter(100)

/**
 * Login, registration, codes, password resets, invites: the endpoints people
 * guess against. Tight enough to make guessing slow, loose enough that a
 * household behind one router can still sign in.
 */
export const authLimiter = createLimiter(20)

export default limiterConfig
