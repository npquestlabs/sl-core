import z from 'zod'
import { UnitType } from '../../generated/prisma'
import { PaginationSchema } from './extras.schema'

export const ListUnitsQuerySchema = PaginationSchema.extend({
  /** Only the units of this complex */
  complexId: z.string().uuid('Invalid complex ID').optional(),
})

const count = (max: number) => z.number().int().min(0).max(max)

/** What the agreement says the premises are: rooms and notable features */
const premisesFields = {
  bedrooms: count(50).optional(),
  bathrooms: count(50).optional(),
  features: z.array(z.string().trim().min(1).max(100)).max(30).optional(),
  maxOccupants: count(100).optional(),
}

export const CreateUnitSchema = z.object({
  type: z.nativeEnum(UnitType),
  label: z.string().optional().default(''),
  description: z.string().optional(),
  notes: z.string().optional(),
  rentAmount: z.number().optional(),
  rentCurrency: z.string().optional(),
  rentDuration: z.number().optional(),
  ...premisesFields,
})

// No defaults here: a default would overwrite the stored value on every update
export const UpdateUnitSchema = z
  .object({
    type: z.nativeEnum(UnitType).optional(),
    label: z.string().trim().min(1).max(100).optional(),
    description: z.string().optional(),
    notes: z.string().optional(),
    rentAmount: z.number().optional(),
    rentCurrency: z.string().optional(),
    rentDuration: z.number().optional(),
    ...premisesFields,
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'At least one allowed field is required for update',
  })

export const CreateUnitInBulkSchema = z
  .object({
    quantity: z.number().min(1, 'Quantity is required').optional(),
    labeling: z.string().optional(),
    notes: z.string().optional(),
  })
  .refine((obj) => obj.quantity !== undefined || obj.labeling !== undefined, {
    message: 'At least one allowed field is required for bulk creation',
  })
