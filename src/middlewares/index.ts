import { Request, Response, NextFunction } from 'express'
import { logger } from '../configs/logger'
import envConfig from '../configs/environment'

// Server-to-server callbacks (no browser Origin); they authenticate by signature
const WEBHOOK_PATH_PREFIX = '/api/v1/payments/webhooks/'

export function bouncer(req: Request, res: Response, next: NextFunction) {
  if (req.path.startsWith(WEBHOOK_PATH_PREFIX)) return next()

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
