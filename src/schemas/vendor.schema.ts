import { z } from 'zod'
import { PaginationSchema } from './extras.schema'

const name = (label: string) =>
  z.string().trim().min(1, `${label} is required`).max(255)
const phone = z.string().trim().min(7, 'Invalid phone number').max(50)
const specialty = z.string().trim().min(2).max(255)

/** A landlord adds a vendor they use to their address book */
export const AddVendorSchema = z
  .object({
    firstName: name('First name'),
    lastName: name('Last name'),
    middleName: z.string().trim().max(255).optional(),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .email('Invalid email address')
      .max(255)
      .optional(),
    phone: phone.optional(),
    specialty: specialty.optional(),
  })
  .refine((v) => v.email || v.phone, {
    message: 'An email or phone number is required',
  })

export const ListVendorsQuerySchema = PaginationSchema

/** A vendor updating their own details (PATCH /vendors/me) */
export const UpdateMyVendorProfileSchema = z
  .object({
    firstName: name('First name').optional(),
    lastName: name('Last name').optional(),
    phone: phone.optional(),
    specialty: specialty.optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'At least one field is required',
  })

export const VendorInviteTokenSchema = z.object({
  vendorId: z.string().uuid(),
  email: z.string().email(),
})

export const AssignVendorSchema = z.object({
  vendorId: z.string().uuid('Invalid vendor ID'),
})

export type AddVendorInput = z.infer<typeof AddVendorSchema>
export type UpdateMyVendorProfileInput = z.infer<
  typeof UpdateMyVendorProfileSchema
>
