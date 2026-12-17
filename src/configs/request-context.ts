import { AsyncLocalStorage } from 'async_hooks'
import type { NextFunction, Request, Response } from 'express'

/**
 * Facts about the request being handled, available anywhere below the route
 * without being passed through every function (the audit log uses them).
 */
export type RequestContext = {
  ip?: string
  userAgent?: string
  /** Set by `authenticate` once the access token is checked */
  userId?: string
}

const storage = new AsyncLocalStorage<RequestContext>()

export function requestContext(
  req: Request,
  _res: Response,
  next: NextFunction,
) {
  storage.run(
    {
      ip: req.ip,
      userAgent: req.get('user-agent')?.slice(0, 255),
    },
    next,
  )
}

/** The current request's context; empty outside a request (jobs, scripts) */
export const currentRequest = (): RequestContext => storage.getStore() ?? {}
