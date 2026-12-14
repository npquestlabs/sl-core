import crypto from 'crypto'
import { addMinutes, subSeconds } from 'date-fns'
import { prisma } from '../configs/prisma'
import { AppError } from '../util/error'

/** Wrong guesses allowed per code before it is burned. */
export const MAX_OTP_ATTEMPTS = 5
/** Minimum gap between two codes for the same email (stops email bombing). */
export const OTP_RESEND_COOLDOWN_SECONDS = 60

// Codes are stored hashed, like passwords: a leaked row doesn't reveal a live code
const hash = (code: string) => crypto.createHash('sha256').update(code).digest('hex')

const sameHash = (a: string, b: string) =>
  a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b))

/**
 * Issues a new code for an email, replacing any previous one.
 * Refused with 429 if the last code was issued less than a minute ago.
 */
export async function createOtp(email: string, code: string, expiresInMinutes = 10) {
  const recent = await prisma.otp.findFirst({
    where: {
      email,
      createdAt: { gt: subSeconds(new Date(), OTP_RESEND_COOLDOWN_SECONDS) },
    },
  })
  if (recent) {
    throw new AppError(
      `Please wait ${OTP_RESEND_COOLDOWN_SECONDS} seconds before requesting another code`,
      429,
    )
  }

  // Old codes must be gone *before* the new one exists: run in order, atomically
  const [, created] = await prisma.$transaction([
    prisma.otp.deleteMany({ where: { email } }),
    prisma.otp.create({
      data: {
        email,
        codeHash: hash(code),
        expiresAt: addMinutes(new Date(), expiresInMinutes),
      },
    }),
  ])
  return created
}

/**
 * Checks a code and, if right, consumes it. Returns true exactly once per code.
 *
 * Every wrong guess is counted in the database (so it holds across servers and
 * IP addresses). After MAX_OTP_ATTEMPTS wrong guesses the code is dead, even if
 * the right one comes next. Both the counting and the consuming are conditional
 * updates, so concurrent requests can't race past the limit or reuse a code.
 */
export async function verifyOtp(email: string, code: string): Promise<boolean> {
  const current = await prisma.otp.findFirst({
    where: { email, used: false, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
  })
  if (!current || current.attempts >= MAX_OTP_ATTEMPTS) return false

  const live = { id: current.id, used: false, attempts: { lt: MAX_OTP_ATTEMPTS } }

  if (!sameHash(hash(code), current.codeHash)) {
    await prisma.otp.updateMany({ where: live, data: { attempts: { increment: 1 } } })
    return false
  }

  const consumed = await prisma.otp.updateMany({ where: live, data: { used: true } })
  return consumed.count === 1
}
