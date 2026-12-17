import { Request, Response, NextFunction } from 'express'
import { logger } from '../configs/logger'
import envConfig from '../configs/environment'

// Server-to-server callbacks (no browser Origin); they authenticate by signature
const WEBHOOK_PATH_PREFIX = '/api/v1/payments/webhooks/'
// The link in the QR code on a signed agreement: opened by a phone camera or
// typed into any browser, so there is no Origin or x-client. Read-only
const VERIFY_PATH_PREFIX = '/api/v1/verify/'

/** Requests that legitimately come from outside our own apps */
export function isPublicEntry(req: Pick<Request, 'path' | 'method'>) {
  if (req.path.startsWith(WEBHOOK_PATH_PREFIX)) return true
  return (
    req.path.startsWith(VERIFY_PATH_PREFIX) &&
    (req.method === 'GET' || req.method === 'HEAD')
  )
}

/**
 * Turns away traffic that isn't from one of our apps. A filter, not security:
 * curl can send any Origin. Authentication and rate limits are the real locks.
 */
export function bouncer(req: Request, res: Response, next: NextFunction) {
  if (isPublicEntry(req)) return next()

  const origin = req.get('origin')
  const client = req.headers['x-client']
  const permittedOrigin = envConfig.allowedOrigins.includes(origin || 'not-set')
  const permittedClient =
    typeof client == 'string' && client in envConfig.clients

  if (!permittedOrigin || !permittedClient) {
    logger.warn(
      `Blocked request with client: "${client}" from origin: "${origin}"`,
    )
    return res.status(403).json({ error: 'Permission denied' })
  }

  next()
}
