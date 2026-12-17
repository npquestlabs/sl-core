import { z } from 'zod'

/**
 * One message when a field is missing, another when it has the wrong type
 * (zod's own message if none is given). zod 4 replaced `required_error` and
 * `invalid_type_error` with a single `error`.
 */
export const typeError = (required: string, invalid?: string) => ({
  error: (issue: { input?: unknown }) =>
    issue.input === undefined ? required : invalid,
})

export const PaginationSchema = z.object({
  limit: z
    .string()
    .transform((val) => parseInt(val, 10))
    .default(15)
    .refine((val) => !isNaN(val) && val > 0, {
      message: 'Limit must be a positive number',
    }),
  page: z
    .string()
    .transform((val) => parseInt(val, 10))
    .default(1)
    .refine((val) => !isNaN(val) && val > 0, {
      message: 'Page must be a positive number',
    }),
  filter: z.string().max(99, 'Filter text too long').optional(),
  order: z.record(z.string(), z.enum(['asc', 'desc'])).optional(),
})

export const EmailSchema = z.object({
  email: z.string().email('Invalid email address'),
})

export const TokenSchema = z.object({
  token: z.string().min(1, 'Token is required'),
})

export const PasswordSchema = z.object({
  password: z.string().min(6, 'Password must be at least 6 characters long'),
})

export const ChangePasswordSchema = PasswordSchema.extend({
  /** Required, unless signed in from a reset link just now (or no password yet) */
  currentPassword: z.string().max(200).optional(),
})

export const RefreshTokenSchema = z.object({
  refreshToken: z.string().min(1, 'Refresh token is required').max(200),
})

export const AuthTokensSchema = z.object({
  access: z.string(),
})

export const MessageResponseSchema = z.object({
  message: z.string(),
})

export const AuthSuccessResponseSchema = z.object({
  ...MessageResponseSchema.shape,
  tokens: AuthTokensSchema,
})

export const IdParamSchema = z.object({
  id: z.string().uuid('Invalid ID format'),
})
