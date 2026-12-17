import jwt from 'jsonwebtoken'
import { randomUUID } from 'crypto'
import { prisma } from '../configs/prisma'
import { Prisma } from '../../generated/prisma'
import config from '../configs/environment'
import { AppError } from './error'

/**
 * Every token carries the purpose it was issued for, and every verifier states
 * the purpose it accepts. Without this, all tokens share one secret and any of
 * them (e.g. a password-reset link) could be used as a login.
 */
export type TokenPurpose =
  | 'access'
  | 'email'
  | 'oauth_completion'
  | 'tenant_invite'
  | 'vendor_invite'

type TokenClaims = { purpose: TokenPurpose }

export function generateToken<T extends object>(
  purpose: TokenPurpose,
  data: T,
  options: jwt.SignOptions = { expiresIn: '1h' },
): string {
  return jwt.sign({ ...data, purpose }, config.jwtSecret, options)
}

export function verifyToken<T>(token: string, purpose: TokenPurpose): T {
  let decoded: jwt.JwtPayload & Partial<TokenClaims>
  try {
    decoded = jwt.verify(token, config.jwtSecret) as jwt.JwtPayload
  } catch {
    throw new AppError('Invalid or expired token', 400)
  }

  if (decoded.purpose !== purpose) {
    throw new AppError('Invalid or expired token', 400)
  }

  // A validator middleware must be used to check the shape of the payload
  return decoded as T
}

// ---- Emailed links (sign-in, password reset) ----------------------------------

export const LINK_TOKEN_MINUTES = 15

/** A sign-in link for this email. It works once (see `useLinkToken`). */
export const generateLinkToken = (email: string) =>
  generateToken(
    'email',
    { email, jti: randomUUID() },
    { expiresIn: LINK_TOKEN_MINUTES * 60 },
  )

/**
 * Checks an emailed link and burns it: a link sitting in an inbox, a forwarded
 * email or browser history must not log anyone in a second time.
 */
export async function useLinkToken(token: string): Promise<string> {
  const { email, jti, exp } = verifyToken<{
    email?: unknown
    jti?: unknown
    exp?: number
  }>(token, 'email')
  if (typeof email !== 'string' || typeof jti !== 'string' || !exp) {
    throw new AppError('Invalid or expired token', 400)
  }
  try {
    await prisma.usedLinkToken.create({
      data: { jti, expiresAt: new Date(exp * 1000) },
    })
  } catch (e) {
    if (
      e instanceof Prisma.PrismaClientKnownRequestError &&
      e.code === 'P2002'
    ) {
      throw new AppError('This link has already been used', 400)
    }
    throw e
  }
  return email
}
