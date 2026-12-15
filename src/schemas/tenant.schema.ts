import { z } from 'zod'
import { PaginationSchema } from './extras.schema'
import { address, identityFields, refineIdentity } from './terms.schema'

const name = (label: string) =>
  z.string().trim().min(1, `${label} is required`).max(255)

export const AddTenantSchema = z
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
    phone: z.string().trim().min(7, 'Invalid phone number').max(50).optional(),
    // Only used when this creates a new tenant record: an existing person's
    // details are theirs to change, not another landlord's
    address: address.optional(),
    ...identityFields,
  })
  .superRefine(refineIdentity)
  .refine((t) => t.email || t.phone, {
    message: 'An email or phone number is required',
  })

/** A tenant updating their own details (PATCH /tenants/me) */
export const UpdateMyTenantProfileSchema = z
  .object({
    phone: z.string().trim().min(7, 'Invalid phone number').max(50).optional(),
    address: address.optional(),
    ...identityFields,
  })
  .superRefine(refineIdentity)
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'At least one field is required',
  })

export const ListTenantsQuerySchema = PaginationSchema

export const AcceptInviteSchema = z.object({
  token: z.string().min(1, 'Token is required'),
  password: z.string().min(6, 'Password must be at least 6 characters long'),
})

export const InviteTokenSchema = z.object({
  tenantId: z.string().uuid(),
  email: z.string().email(),
})

export type AddTenantInput = z.infer<typeof AddTenantSchema>
export type UpdateMyTenantProfileInput = z.infer<
  typeof UpdateMyTenantProfileSchema
>
export type AcceptInviteInput = z.infer<typeof AcceptInviteSchema>
