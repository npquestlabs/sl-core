// Building blocks shared by landlord, tenant, complex, unit and lease schemas
import { z } from 'zod'
import { EarlyTermination, IdType, RenewalOption } from '../../generated/prisma'

/** A money amount in major units, e.g. 1500.50. At most 2 decimal places. */
export const moneyAmount = z
  .number()
  .nonnegative('Amount cannot be negative')
  .max(1e12, 'Amount is too large')
  // 0.1 + 0.2 style float noise is allowed; a third decimal place is not
  .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, {
    message: 'At most 2 decimal places',
  })

const count = (label: string, max: number) =>
  z.number().int(`${label} must be a whole number`).min(0).max(max)

// ---- Identity ------------------------------------------------------------------

/** Ghana Card numbers look like GHA-123456789-0 */
const GHANA_CARD = /^GHA-\d{9}-\d$/

/**
 * An ID document: type and number travel together, so a number is never stored
 * without knowing what it is. Ghana Card numbers are format-checked.
 */
export const identityFields = {
  idType: z.nativeEnum(IdType).optional(),
  idNumber: z.string().trim().toUpperCase().min(4).max(50).optional(),
}

export function refineIdentity<
  T extends { idType?: IdType; idNumber?: string },
>(v: T, ctx: z.RefinementCtx) {
  if (Boolean(v.idType) !== Boolean(v.idNumber)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [v.idType ? 'idNumber' : 'idType'],
      message: 'ID type and ID number must be given together',
    })
    return
  }
  if (
    v.idType === IdType.GH_CARD &&
    v.idNumber &&
    !GHANA_CARD.test(v.idNumber)
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['idNumber'],
      message: 'Ghana Card numbers look like GHA-123456789-0',
    })
  }
}

/** Shows only enough of an ID number to recognise it: GHA-7240•••••-3 */
export function maskIdNumber(idNumber: string | null): string | null {
  if (!idNumber) return null
  if (idNumber.length <= 6) return '•'.repeat(idNumber.length)
  const keepStart = Math.min(8, Math.ceil(idNumber.length / 2))
  return (
    idNumber.slice(0, keepStart) +
    '•'.repeat(idNumber.length - keepStart - 2) +
    idNumber.slice(-2)
  )
}

export const address = z.string().trim().min(3).max(500)

// ---- Lease terms ---------------------------------------------------------------

export const UtilityPayer = z.enum(['TENANT', 'LANDLORD'])

/** Who pays for each utility, e.g. [{ item: 'Electricity', payer: 'TENANT' }] */
export const UtilitiesSchema = z
  .array(
    z.object({
      item: z.string().trim().min(1).max(60),
      payer: UtilityPayer,
    }),
  )
  .max(20, 'At most 20 utilities')
  .refine(
    (list) =>
      new Set(list.map((u) => u.item.toLowerCase())).size === list.length,
    { message: 'Each utility can be listed only once' },
  )

export type Utilities = z.infer<typeof UtilitiesSchema>

export const HouseRulesSchema = z
  .array(z.string().trim().min(1).max(500))
  .max(30, 'At most 30 house rules')

/**
 * The terms an agreement is written from. All optional on input: anything left
 * out of a new lease is filled from the complex's and unit's defaults.
 */
export const leaseTermFields = {
  depositAmount: moneyAmount.optional(),
  depositRefundDays: count('Refund days', 365).optional(),
  lateFeeAmount: moneyAmount.optional(),
  lateFeeCap: moneyAmount.optional(),
  maxOccupants: count('Occupants', 100).optional(),
  utilities: UtilitiesSchema.optional(),
  houseRules: HouseRulesSchema.optional(),
  specialTerms: z.string().trim().max(5000).optional(),
  renewal: z.nativeEnum(RenewalOption).optional(),
  earlyTermination: z.nativeEnum(EarlyTermination).optional(),
  inspectionNoticeHours: count('Inspection notice', 720).optional(),
}

/** The defaults a complex holds for new leases in it. */
export const complexDefaultFields = {
  defaultHouseRules: HouseRulesSchema.optional(),
  defaultUtilities: UtilitiesSchema.optional(),
  defaultDepositMonths: count('Deposit months', 24).optional(),
  defaultDepositRefundDays: count('Refund days', 365).optional(),
  defaultLateFeeAmount: moneyAmount.optional(),
  defaultLateFeeCap: moneyAmount.optional(),
  defaultNoticeDays: count('Notice days', 365).optional(),
  defaultInspectionNoticeHours: count('Inspection notice', 720).optional(),
}

/** Late fee cap below the fee itself makes no sense */
export function refineLateFee<
  T extends { lateFeeAmount?: number; lateFeeCap?: number },
>(v: T, ctx: z.RefinementCtx) {
  if (
    v.lateFeeAmount !== undefined &&
    v.lateFeeCap !== undefined &&
    v.lateFeeCap < v.lateFeeAmount
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['lateFeeCap'],
      message: 'Late fee cap cannot be below the late fee',
    })
  }
}
