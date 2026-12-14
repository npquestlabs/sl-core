import { prisma } from '../configs/prisma'
import { AppError } from '../util/error'
import { LocalUser } from '../types'
import { PaymentStatus, PaymentType } from '../../generated/prisma'
import { leaseAccessScope } from './lease.service'
import { paymentAccessScope } from './payment.service'
import { getLeaseBalance } from './rent.service'
import {
  LeaseForPdf,
  leaseAgreementPdf,
  receiptPdf,
  rentCardPdf,
} from '../util/pdf'

const person = {
  select: {
    firstName: true,
    lastName: true,
    middleName: true,
    phone: true,
    user: { select: { email: true } },
  },
} as const

const leaseInclude = {
  unit: {
    select: {
      label: true,
      type: true,
      complex: { select: { name: true, address: true, cityName: true } },
    },
  },
  staff: person,
  tenant: {
    select: { ...person.select, email: true },
  },
} as const

type LoadedLease = Awaited<ReturnType<typeof loadLease>>

async function loadLease(user: LocalUser, leaseId: string) {
  const lease = await prisma.lease.findFirst({
    where: { id: leaseId, deletedAt: null, ...leaseAccessScope(user) },
    include: leaseInclude,
  })
  if (!lease) throw new AppError('Lease not found or access denied', 404)
  return lease
}

/** Tenants added by a landlord may have no login yet: use their profile email. */
function forPdf(lease: LoadedLease): LeaseForPdf {
  const { staff, tenant, ...rest } = lease
  return {
    ...rest,
    landlord: { ...staff, email: staff.user.email },
    tenant: { ...tenant, email: tenant.email ?? tenant.user?.email ?? null },
  }
}

export async function leaseAgreement(user: LocalUser, leaseId: string) {
  const lease = await loadLease(user, leaseId)
  return {
    fileName: `tenancy-agreement-${lease.id}.pdf`,
    data: await leaseAgreementPdf(forPdf(lease)),
  }
}

export async function rentCard(user: LocalUser, leaseId: string) {
  const lease = await loadLease(user, leaseId)
  const [payments, balance] = await Promise.all([
    prisma.payment.findMany({
      where: {
        leaseId,
        type: PaymentType.RENT,
        paymentStatus: PaymentStatus.COMPLETED,
        deletedAt: null,
      },
      orderBy: { paidAt: 'asc' },
      select: {
        paidAt: true,
        amount: true,
        method: true,
        transactionRef: true,
      },
    }),
    getLeaseBalance(user, leaseId),
  ])
  return {
    fileName: `rent-card-${lease.id}.pdf`,
    data: await rentCardPdf(forPdf(lease), payments, balance),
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
  return {
    fileName: `receipt-${payment.id}.pdf`,
    data: await receiptPdf({ ...payment, lease: forPdf(payment.lease) }),
  }
}
