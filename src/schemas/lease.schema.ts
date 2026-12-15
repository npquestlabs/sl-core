// src/schemas/lease.schema.ts
import { z } from 'zod'
import {
  LeaseDocumentKind,
  LeaseStatus,
  RentFrequency,
} from '../../generated/prisma'
import {
  HouseRulesSchema,
  leaseTermFields,
  moneyAmount,
  refineLateFee,
} from './terms.schema'

const advanceMonths = z
  .number()
  .int('Advance must be a whole number of months')
  .min(0, 'Advance cannot be negative')
  .max(60, 'Advance cannot be more than 60 months')

const noticePeriod = z
  .number()
  .int('Notice period must be a whole number of days')
  .positive('Notice period must be positive')
  .max(365)

const rentAmount = moneyAmount.refine((n) => n > 0, 'Rent must be more than 0')

const endsAfterStart = (
  v: { startedAt?: Date; endsAt?: Date },
  ctx: z.RefinementCtx,
) => {
  if (v.startedAt && v.endsAt && v.endsAt <= v.startedAt) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['endsAt'],
      message: 'End date must be after start date',
    })
  }
}

// --- Schema for Creating a New Lease ---
export const CreateLeaseSchema = z
  .object({
    unitId: z
      .string({ required_error: 'Unit ID is required' })
      .uuid({ message: 'Invalid Unit ID format' }),
    tenantId: z
      .string({ required_error: 'Tenant ID is required' })
      .uuid({ message: 'Invalid Tenant ID format' }),
    startedAt: z.coerce.date({
      required_error: 'Start date is required',
      invalid_type_error: 'Invalid start date format',
    }),
    endsAt: z.coerce.date({
      required_error: 'End date is required',
      invalid_type_error: 'Invalid end date format',
    }),
    /** true: start as a DRAFT to review and send for signing. false: ACTIVE now (signed on paper) */
    draft: z.boolean().optional().default(false),
    /** Defaults to the unit's rent */
    rentAmount: rentAmount.optional(),
    rentFrequency: z.nativeEnum(RentFrequency).optional(),
    advanceMonths: advanceMonths.optional().default(0),
    /** Days of notice the tenant gives to leave. Defaults to the complex's, then 30 */
    noticePeriod: noticePeriod.optional(),
    ...leaseTermFields,
  })
  .superRefine(endsAfterStart)
  .superRefine(refineLateFee)

/** Changes to a DRAFT lease. Once a lease is active its terms are what was agreed. */
export const UpdateLeaseSchema = z
  .object({
    startedAt: z.coerce.date().optional(),
    endsAt: z.coerce.date().optional(),
    rentAmount: rentAmount.optional(),
    rentFrequency: z.nativeEnum(RentFrequency).optional(),
    advanceMonths: advanceMonths.optional(),
    noticePeriod: noticePeriod.optional(),
    ...leaseTermFields,
  })
  .superRefine(endsAfterStart)
  .superRefine(refineLateFee)
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'At least one field is required',
  })

// --- Schema for Renewing an Existing Lease ---
export const RenewLeaseSchema = z.object({
  // Everything else is carried over from the existing lease
  newEndsAt: z.coerce.date({
    required_error: 'New end date is required',
    invalid_type_error: 'Invalid new end date format',
  }),
  advanceMonths: advanceMonths.optional().default(0),
  /** Replaces the house rules; leave out to keep the current ones */
  houseRules: HouseRulesSchema.optional(),
})

// Optional: Define the type for better type safety in services
export const MyLeasesQuerySchema = z.object({
  status: z.nativeEnum(LeaseStatus).optional(),
})

/** The text fields sent alongside the file in a multipart upload. */
export const UploadLeaseDocumentSchema = z.object({
  kind: z.nativeEnum(LeaseDocumentKind),
  title: z.string().trim().min(1).max(255).optional(),
})

export const LeaseIdParamSchema = z.object({
  leaseId: z.string().uuid('Invalid lease ID format'),
})

export const LeaseDocumentParamSchema = LeaseIdParamSchema.extend({
  documentId: z.string().uuid('Invalid document ID format'),
})

export type UploadLeaseDocumentInput = z.infer<typeof UploadLeaseDocumentSchema>
export type MyLeasesQuery = z.infer<typeof MyLeasesQuerySchema>
export type CreateLeaseInput = z.infer<typeof CreateLeaseSchema>
export type RenewLeaseInput = z.infer<typeof RenewLeaseSchema>
export type UpdateLeaseInput = z.infer<typeof UpdateLeaseSchema>
