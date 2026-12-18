import { z } from 'zod'
import { PaginationSchema, typeError } from './extras.schema'

export const ListMaintenanceQuerySchema = PaginationSchema.extend({
  /** open: waiting, planned or being fixed. closed: completed or canceled */
  show: z.enum(['open', 'closed', 'completed', 'canceled']).optional(),
})

export const CreateMaintenanceRequestSchema = z
  .object({
    description: z
      .string(typeError('Description is required'))
      .min(10, { message: 'Description must be at least 10 characters long' }),
    // Photos are uploaded to POST /maintenance/{id}/photos, not linked
    scheduledFor: z.coerce
      .date({ error: 'Invalid scheduled date format' })
      .optional(),
  })
  .refine(
    (data) => {
      if (data.scheduledFor) {
        return data.scheduledFor > new Date()
      }
      return true
    },
    {
      message: 'Scheduled date must be in the future',
      path: ['scheduledFor'],
    },
  )

export const UpdateMaintenanceRequestSchema = z
  .object({
    description: z
      .string()
      .min(10, { message: 'Description must be at least 10 characters long' })
      .optional(),
    // Photos are uploaded to POST /maintenance/{id}/photos, not linked
    status: z
      .enum(['PENDING', 'SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELED'])
      .optional(),
    // No vendorId here: assigning goes through POST /maintenance/{id}/assign,
    // which checks the vendor is in the landlord's own list. No vendorResponse
    // either: that is the vendor's to write.
    scheduledFor: z.coerce
      .date({ error: 'Invalid scheduled date format' })
      .optional(),
    completedAt: z.coerce
      .date({ error: 'Invalid completion date format' })
      .optional(),
    cost: z
      .number()
      .positive({ message: 'Cost must be a positive number' })
      .optional(),
    paymentStatus: z
      .enum(['PENDING', 'PAID', 'OVERDUE', 'CANCELED'])
      .optional(),
  })
  .refine(
    (data) => {
      if (data.scheduledFor) {
        return data.scheduledFor > new Date()
      }
      return true
    },
    {
      message: 'Scheduled date must be in the future',
      path: ['scheduledFor'],
    },
  )
  .refine(
    (data) => {
      if (data.completedAt && data.status !== 'COMPLETED') {
        return false
      }
      return true
    },
    {
      message: 'Status must be COMPLETED when providing completion date',
      path: ['status'],
    },
  )

// -- Schema for vendor response
export const VendorResponseSchema = z
  .object({
    vendorResponse: z.string(typeError('Response is required')).min(10, {
      message: 'Response must be at least 10 characters long',
    }),
    scheduledFor: z.coerce.date(
      typeError('Scheduled date is required', 'Invalid scheduled date format'),
    ),
    cost: z.number(typeError('Cost estimate is required')).positive({
      message: 'Cost must be a positive number',
    }),
  })
  .refine((data) => data.scheduledFor > new Date(), {
    message: 'Scheduled date must be in the future',
    path: ['scheduledFor'],
  })

// -- Schema for completing maintenance
export const CompleteMaintenanceSchema = z.object({
  completedAt: z.coerce
    .date(
      typeError(
        'Completion date is required',
        'Invalid completion date format',
      ),
    )
    // A function, so "now" is when the request arrives, not when the server started
    .default(() => new Date()),
  cost: z.number(typeError('Actual cost is required')).positive({
    message: 'Cost must be a positive number',
  }),
  receiptUrl: z
    .string()
    .url({
      message: 'Invalid receipt URL',
    })
    .optional(),
})

// Type definitions
export type ListMaintenanceQuery = z.infer<typeof ListMaintenanceQuerySchema>
export type CreateMaintenanceRequestInput = z.infer<
  typeof CreateMaintenanceRequestSchema
>
export type UpdateMaintenanceRequestInput = z.infer<
  typeof UpdateMaintenanceRequestSchema
>
export type VendorResponseInput = z.infer<typeof VendorResponseSchema>
export type CompleteMaintenanceInput = z.infer<typeof CompleteMaintenanceSchema>

export const PhotoParamSchema = z.object({
  id: z.string().uuid('Invalid ID format'),
  photoId: z.string().uuid('Invalid photo ID'),
})

export const PhotoQuerySchema = z.object({
  /** "thumb": the 400px preview, for lists */
  size: z.enum(['full', 'thumb']).default('full'),
})
