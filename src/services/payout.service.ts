import { prisma } from '../configs/prisma'
import { audit } from './audit.service'
import { AppError } from '../util/error'
import { LocalUser } from '../types'
import { PayoutAccount, PayoutAccountType, StaffRole } from '../../generated/prisma'
import { SetPayoutAccountInput } from '../schemas/payout.schema'
import * as paystack from './paystack.service'

const LIST_TYPE: Record<PayoutAccountType, paystack.BankListType> = {
  BANK: 'bank',
  MOBILE_MONEY: 'mobile_money',
}

/** What the landlord sees: never the full account number or the subaccount code. */
const toView = (a: PayoutAccount) => ({
  type: a.type,
  bankCode: a.bankCode,
  bankName: a.bankName,
  accountNumberLast4: a.accountNumberLast4,
  accountName: a.accountName,
  currency: a.currency,
  updatedAt: a.updatedAt,
})

export const listBanks = (type: paystack.BankListType) => paystack.listBanks(type)

export async function getPayoutAccount(staffId: string) {
  const account = await prisma.payoutAccount.findUnique({ where: { staffId } })
  if (!account) throw new AppError('No payout account set up yet', 404)
  return toView(account)
}

/**
 * Creates (or changes) where this landlord receives online rent. Paystack checks
 * the account exists; we keep only the last 4 digits.
 */
export async function setPayoutAccount(user: LocalUser, input: SetPayoutAccountInput) {
  const staff = user.staff!
  const banks = await paystack.listBanks(LIST_TYPE[input.type])
  const bank = banks.find((b) => b.code === input.bankCode)
  if (!bank) throw new AppError('Unknown bank or MoMo provider', 400)

  const details = {
    businessName: `${staff.firstName} ${staff.lastName}`,
    bankCode: input.bankCode,
    accountNumber: input.accountNumber,
    email: user.email,
  }

  const existing = await prisma.payoutAccount.findUnique({ where: { staffId: staff.id } })
  const sub = existing
    ? await paystack.updateSubaccount(existing.subaccountCode, details)
    : await paystack.createSubaccount(details)

  const data = {
    type: input.type,
    bankCode: bank.code,
    bankName: bank.name,
    accountNumberLast4: input.accountNumber.slice(-4),
    accountName: sub.account_name ?? null,
  }
  const saved = await prisma.$transaction(async (tx) => {
    const account = await tx.payoutAccount.upsert({
      where: { staffId: staff.id },
      create: { staffId: staff.id, subaccountCode: sub.subaccount_code, ...data },
      update: data,
    })
    // Where the rent goes: if it is ever changed by a thief, this shows when
    await audit(
      'payout.account_set',
      {
        target: { type: 'payout_account', id: account.id },
        meta: {
          bankName: data.bankName,
          last4: data.accountNumberLast4,
          previousLast4: existing?.accountNumberLast4 ?? null,
        },
      },
      tx,
    )
    return account
  })
  return { created: !existing, account: toView(saved) }
}

/**
 * Who receives a lease's rent: the owner (SUPERADMIN) of the lease's complex,
 * not whichever staff member happened to create the lease.
 */
export async function payoutAccountForLease(leaseId: string) {
  const owner = await prisma.complexAssignment.findFirst({
    where: {
      role: StaffRole.SUPERADMIN,
      complex: { units: { some: { leases: { some: { id: leaseId } } } } },
    },
    orderBy: { createdAt: 'asc' },
    include: { staff: { include: { payoutAccount: true } } },
  })
  return owner?.staff.payoutAccount ?? null
}

/** Which of these complexes can be paid online: the same owner as above */
export async function complexesPaidOnline(complexIds: string[]) {
  if (!paystack.isPaystackConfigured()) return new Set<string>()
  const owners = await prisma.complexAssignment.findMany({
    where: { role: StaffRole.SUPERADMIN, complexId: { in: complexIds } },
    orderBy: { createdAt: 'asc' },
    select: {
      complexId: true,
      staff: { select: { payoutAccount: { select: { id: true } } } },
    },
  })
  const first = new Map<string, boolean>()
  for (const { complexId, staff } of owners) {
    if (!first.has(complexId)) {
      first.set(complexId, Boolean(staff.payoutAccount))
    }
  }
  return new Set([...first].filter(([, ready]) => ready).map(([id]) => id))
}
