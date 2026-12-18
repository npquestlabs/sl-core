import { z } from 'zod'
import {
  PaymentMethod,
  PaymentStatus,
  PaymentType,
} from '../../generated/prisma'
import { PaginationSchema } from './extras.schema'

// Money: positive, at most 2 decimal places, within Decimal(18,2)
const MoneySchema = z
  .number({ error: 'Amount must be a number' })
  .positive('Amount must be a positive number')
  .max(1_000_000_000_000, 'Amount is too large')
  .refine((n) => Math.round(n * 100) / 100 === n, {
    message: 'Amount can have at most 2 decimal places',
  })

export const CreatePaymentSchema = z.object({
  leaseId: z.string().uuid('Invalid lease ID format'),
  amount: MoneySchema,
  type: z.nativeEnum(PaymentType).default(PaymentType.RENT),
  method: z.nativeEnum(PaymentMethod),
  paidAt: z.coerce.date({ error: 'Invalid paid date' }).optional(),
  dueDate: z.coerce.date({ error: 'Invalid due date' }).optional(),
  // Unique reference (e.g. MoMo transaction ID). Doubles as the idempotency key:
  // sending the same reference twice returns the original payment.
  transactionRef: z.string().trim().min(1).max(255).optional(),
  feeAmount: z.number().nonnegative('Fee must be non-negative').optional(),
})

export const GetPaymentsQuerySchema = PaginationSchema.extend({
  status: z.nativeEnum(PaymentStatus).optional(),
  type: z.nativeEnum(PaymentType).optional(),
  leaseId: z.string().uuid('Invalid lease ID format').optional(),
  unitId: z.string().uuid('Invalid unit ID format').optional(),
  complexId: z.string().uuid('Invalid complex ID format').optional(),
  from: z.coerce.date({ error: 'Invalid from date' }).optional(),
  to: z.coerce.date({ error: 'Invalid to date' }).optional(),
  /** Only what I pay as a tenant, for someone who is also a landlord */
  mine: z.enum(['true']).optional(),
})

export const CheckoutSchema = z.object({
  leaseId: z.string().uuid('Invalid lease ID format'),
  amount: MoneySchema,
  type: z.nativeEnum(PaymentType).default(PaymentType.RENT),
})

export const CancelPaymentSchema = z.object({
  // The tenant reads this too
  reason: z
    .string({ error: 'Say why this payment is being cancelled' })
    .trim()
    .min(3, 'Say why this payment is being cancelled')
    .max(300, 'Use a shorter reason'),
})

export const ReferenceParamSchema = z.object({
  reference: z.string().min(1).max(255),
})

export type CancelPaymentInput = z.infer<typeof CancelPaymentSchema>
export type CheckoutInput = z.infer<typeof CheckoutSchema>
export type CreatePaymentInput = z.infer<typeof CreatePaymentSchema>
export type GetPaymentsQuery = z.infer<typeof GetPaymentsQuerySchema>
