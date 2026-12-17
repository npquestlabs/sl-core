import { z } from 'zod'
import type {
  ZodOpenApiContentObject,
  ZodOpenApiOperationObject,
  ZodOpenApiResponseObject,
} from 'zod-openapi'
import { ErrorResponse } from './schemas'

type Role = 'Staff' | 'Tenant' | 'Vendor'

type Op = {
  tag: string
  summary: string
  description?: string
  /** Who may call it. 'public': no token. 'any': any logged-in user. */
  access: 'public' | 'any' | Role[]
  params?: z.ZodObject
  query?: z.ZodObject
  headers?: z.ZodObject
  body?: z.ZodType
  /** A non-JSON body (e.g. a multipart upload); replaces `body`. */
  bodyContent?: ZodOpenApiContentObject
  /** Sits behind the strict auth rate limiter (20 requests / 15 min / IP). */
  authLimited?: boolean
  responses: Record<number, ZodOpenApiResponseObject>
  /** Extra error codes this route returns, with what they mean here. */
  errors?: Record<number, string>
}

const STANDARD: Record<number, string> = {
  400: 'Invalid input; `error` says what is wrong',
  401: 'Missing, invalid or expired access token',
  403: "Logged in, but this role can't use this route",
  429: 'Too many requests from this IP; retry after the `Retry-After` header',
}

export const json = (schema: z.ZodType) => ({
  content: { 'application/json': { schema } },
})

export const ok = (
  description: string,
  schema: z.ZodType,
): ZodOpenApiResponseObject => ({ description, ...json(schema) })

export const binary = { type: 'string', format: 'binary' } as const

/** A file response: the raw bytes, with Content-Disposition naming the file. */
export const fileResponse = (
  description: string,
  contentTypes: string[],
): ZodOpenApiResponseObject => ({
  description,
  headers: {
    'Content-Disposition': {
      description: 'inline (view) or attachment (download), with the file name',
      schema: { type: 'string' },
    },
  },
  content: Object.fromEntries(contentTypes.map((t) => [t, { schema: binary }])),
})

export function op(o: Op): ZodOpenApiOperationObject {
  const who =
    o.access === 'public'
      ? 'Public (no token)'
      : o.access === 'any'
        ? 'Any logged-in user'
        : o.access.join(', ')

  const errors: Record<number, string> = {}
  if (o.body || o.bodyContent || o.query || o.params || o.headers)
    errors[400] = STANDARD[400]
  if (o.access !== 'public') errors[401] = STANDARD[401]
  if (Array.isArray(o.access)) errors[403] = STANDARD[403]
  if (o.authLimited) errors[429] = STANDARD[429]
  Object.assign(errors, o.errors)

  const responses: Record<string, ZodOpenApiResponseObject> = {}
  for (const [code, res] of Object.entries(o.responses)) responses[code] = res
  for (const [code, description] of Object.entries(errors)) {
    responses[code] ??= { description, ...json(ErrorResponse) }
  }

  return {
    tags: [o.tag],
    summary: o.summary,
    description: [`**Who:** ${who}`, o.description]
      .filter(Boolean)
      .join('\n\n'),
    ...(o.access === 'public' ? { security: [] } : {}),
    ...(o.params || o.query || o.headers
      ? {
          // Only the locations that are set: zod-openapi reads every key given
          requestParams: {
            ...(o.params && { path: o.params }),
            ...(o.query && { query: o.query }),
            ...(o.headers && { header: o.headers }),
          },
        }
      : {}),
    ...(o.bodyContent
      ? { requestBody: { required: true, content: o.bodyContent } }
      : o.body
        ? { requestBody: { required: true, ...json(o.body) } }
        : {}),
    responses,
  }
}

/** Path params as Zod objects, for routes that don't validate params themselves. */
export const pathParams = <K extends string>(...names: K[]) =>
  z.object(
    Object.fromEntries(names.map((n) => [n, z.string().uuid()])) as Record<
      K,
      z.ZodString
    >,
  )
