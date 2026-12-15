import { prisma } from '../configs/prisma'
import { AppError } from '../util/error'
import { LocalUser } from '../types'
import { PaymentStatus, PaymentType, Prisma } from '../../generated/prisma'
import { leaseAccessScope } from './lease.service'
import { paymentAccessScope } from './payment.service'
import {
  countedRentPayment,
  getLeaseBalance,
  scheduleFor,
} from './rent.service'
import {
  DocLease,
  loadLogo,
  receiptNumber,
  receiptPdf,
  rentCardPdf,
} from '../documents'

const person = {
  firstName: true,
  middleName: true,
  lastName: true,
  phone: true,
  user: { select: { email: true } },
} as const

const leaseInclude = {
  unit: {
    select: {
      label: true,
      complex: { select: { name: true, address: true, cityName: true } },
    },
  },
  staff: {
    select: {
      ...person,
      businessName: true,
      address: true,
      brandColor: true,
      logoKey: true,
    },
  },
  tenant: { select: { ...person, email: true } },
} satisfies Prisma.LeaseInclude

type LoadedLease = Prisma.LeaseGetPayload<{ include: typeof leaseInclude }>

async function loadLease(user: LocalUser, leaseId: string) {
  const lease = await prisma.lease.findFirst({
    where: { id: leaseId, deletedAt: null, ...leaseAccessScope(user) },
    include: leaseInclude,
  })
  if (!lease) throw new AppError('Lease not found or access denied', 404)
  return lease
}

/** Tenants added by a landlord may have no login yet: use their profile email. */
function toDocLease(lease: LoadedLease): DocLease {
  const { staff, tenant } = lease
  return {
    ...lease,
    landlord: { ...staff, email: staff.user.email },
    tenant: { ...tenant, email: tenant.email ?? tenant.user?.email ?? null },
  }
}

export async function rentCard(user: LocalUser, leaseId: string) {
  const lease = await loadLease(user, leaseId)
  const [payments, balance, logo] = await Promise.all([
    prisma.payment.findMany({
      where: { leaseId, ...countedRentPayment },
      orderBy: [{ paidAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        paidAt: true,
        amount: true,
        method: true,
        transactionRef: true,
      },
    }),
    getLeaseBalance(user, leaseId),
    loadLogo(lease.staff.logoKey),
  ])
  return {
    fileName: `rent-card-${lease.id}.pdf`,
    data: await rentCardPdf(
      toDocLease(lease),
      balance.periods,
      payments,
      balance,
      {
        logo,
      },
    ),
  }
}

/**
 * What a rent payment did, replayed from the schedule: rent paid before it,
 * then with it. The periods whose paid amount changed are the ones it covered;
 * the balance is as it stood at the moment it was paid.
 */
async function standingAfter(
  payment: {
    id: string
    leaseId: string
    amount: Prisma.Decimal
    paidAt: Date | null
  },
  lease: LoadedLease,
) {
  const at = payment.paidAt ?? new Date()
  // Payments before this one: earlier, or at the same instant with a lower id
  const { _sum } = await prisma.payment.aggregate({
    where: {
      leaseId: payment.leaseId,
      ...countedRentPayment,
      id: { not: payment.id },
      OR: [{ paidAt: { lt: at } }, { paidAt: at, id: { lt: payment.id } }],
    },
    _sum: { amount: true },
  })
  const before = _sum.amount ?? new Prisma.Decimal(0)
  const prior = scheduleFor(lease, before, at)
  const after = scheduleFor(lease, before.plus(payment.amount), at)

  const touched = after.periods.filter(
    (p, i) => !p.paid.eq(prior.periods[i].paid),
  )
  return {
    covered: touched.length
      ? { from: touched[0].dueDate, to: touched[touched.length - 1].periodEnd }
      : null,
    balanceAfter: after.balance.toFixed(2),
    paidThrough: after.paidThrough,
  }
}

/** Only for money actually received: a receipt for a pending payment would be false. */
export async function paymentReceipt(user: LocalUser, paymentId: string) {
  const payment = await prisma.payment.findFirst({
    where: { id: paymentId, deletedAt: null, ...paymentAccessScope(user) },
    include: { lease: { include: leaseInclude } },
  })
  if (!payment) throw new AppError('Payment not found', 404)
  if (payment.paymentStatus !== PaymentStatus.COMPLETED) {
    throw new AppError(
      `No receipt: the payment is ${payment.paymentStatus?.toLowerCase() ?? 'not completed'}`,
      409,
    )
  }

  const standing =
    payment.type === PaymentType.RENT
      ? await standingAfter(payment, payment.lease)
      : { covered: null, balanceAfter: '0.00', paidThrough: null }
  const logo = await loadLogo(payment.lease.staff.logoKey)

  return {
    fileName: `receipt-${receiptNumber(payment)}.pdf`,
    data: await receiptPdf(payment, toDocLease(payment.lease), standing, {
      logo,
    }),
  }
}
