import jwt from 'jsonwebtoken'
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
