import { z } from 'zod'
import { address, identityFields, refineIdentity } from './terms.schema'

export const SignAgreementSchema = z
  .object({
    /** The 6-digit code emailed by POST .../agreement/code */
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/, 'The code is 6 digits'),
    /** Your full name, as written in the agreement (middle name optional) */
    typedName: z.string().trim().min(2).max(255),
    /** An explicit "I have read it and sign it": a signature needs intent */
    consent: z.literal(true, {
      errorMap: () => ({ message: 'Confirm you have read and agree to sign' }),
    }),
    /** Required if the agreement has no address for you yet */
    address: address.optional(),
    ...identityFields,
    witness: z
      .object({
        name: z.string().trim().min(2).max(255),
        address: address.optional(),
        phone: z.string().trim().min(7).max(50).optional(),
      })
      .optional(),
  })
  .superRefine(refineIdentity)

export const RequestChangesSchema = z.object({
  message: z.string().trim().min(3).max(1000),
})

export const VerificationCodeParamSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9]{4}-[A-Za-z0-9]{4}$/, 'Codes look like 7QF4-K2MX'),
})

export type SignAgreementInput = z.infer<typeof SignAgreementSchema>
