// src/schemas/lease.schema.ts
import { z } from 'zod'
import {
  LeaseDocumentKind,
  LeaseStatus,
  RentFrequency,
} from '../../generated/prisma'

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
      // coerce attempts to convert string/number to Date
      required_error: 'Start date is required',
      invalid_type_error: 'Invalid start date format',
    }),
    endsAt: z.coerce.date({
      required_error: 'End date is required',
      invalid_type_error: 'Invalid end date format',
    }),
    advanceSeconds: z
      .number({ required_error: 'Advance seconds is required' })
      .int({ message: 'Advance seconds must be an integer' })
      .nonnegative({ message: 'Advance seconds cannot be negative' }),
    // Rent amount fetched from Unit, Currency hardcoded to GHS (as per original code)
    noticePeriod: z
      .number({ required_error: 'Notice period is required' })
      .int({ message: 'Notice period must be an integer' })
      .positive({ message: 'Notice period must be positive' }),
    rules: z.string().optional(), // Optional lease rules text
    // How often rentAmount is charged; defaults to MONTHLY
    rentFrequency: z.nativeEnum(RentFrequency).optional(),
  })
  .refine((data) => data.endsAt > data.startedAt, {
    message: 'End date must be after start date',
    path: ['endsAt'], // Point error to the endsAt field
  })

// --- Schema for Renewing an Existing Lease ---
export const RenewLeaseSchema = z.object({
  // unitId, tenantId, staffId, rentAmount, currency, noticePeriod are derived from the existing lease
  newEndsAt: z.coerce.date({
    required_error: 'New end date is required',
    invalid_type_error: 'Invalid new end date format',
  }),
  advanceSeconds: z
    .number({ required_error: 'Advance seconds is required' })
    .int({ message: 'Advance seconds must be an integer' })
    .nonnegative({ message: 'Advance seconds cannot be negative' }),
  rules: z.string().optional(), // Optional updated lease rules text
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
