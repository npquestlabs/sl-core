import { z } from 'zod'
import { PayoutAccountType } from '../../generated/prisma'

export const SetPayoutAccountSchema = z.object({
  type: z.nativeEnum(PayoutAccountType),
  bankCode: z.string().trim().min(1, 'Bank or MoMo provider is required').max(50),
  accountNumber: z
    .string()
    .trim()
    .regex(/^\d{8,20}$/, 'Account or MoMo number must be 8-20 digits'),
})

export const BankListQuerySchema = z.object({
  type: z.enum(['bank', 'mobile_money']).default('bank'),
})

export type SetPayoutAccountInput = z.infer<typeof SetPayoutAccountSchema>
