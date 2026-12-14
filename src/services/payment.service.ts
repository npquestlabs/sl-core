import { prisma } from '../configs/prisma'
import { AppError } from '../util/error'
import { CreatePaymentInput, GetPaymentsQuery } from '../schemas/payment.schema'
import { PaymentStatus, Prisma } from '../../generated/prisma'
import { LocalUser, PaginatedResponse } from '../types'

const paymentInclude = {
  lease: {
    select: {
      id: true,
      status: true,
      unit: { select: { id: true, label: true, complexId: true } },
      tenant: { select: { id: true, firstName: true, lastName: true } },
    },
  },
} satisfies Prisma.PaymentInclude

export type PaymentWithLease = Prisma.PaymentGetPayload<{
  include: typeof paymentInclude
}>

/** Leases a staff member may act on: those in complexes they are assigned to. */
export const staffLeaseScope = (staffId: string): Prisma.LeaseWhereInput => ({
  unit: { complex: { assignments: { some: { staffId } } } },
})

/** Which payments a user may see: staff via assigned complexes, tenants via their leases. */
export function paymentAccessScope(user: LocalUser): Prisma.PaymentWhereInput {
  const or: Prisma.PaymentWhereInput[] = []
  if (user.staff) or.push({ lease: staffLeaseScope(user.staff.id) })
  if (user.tenant) or.push({ lease: { tenantId: user.tenant.id } })
  // No role -> match nothing
  return or.length ? { OR: or } : { id: { in: [] } }
}

/**
 * Records a payment received for a lease.
 *
 * Idempotent on transactionRef: retrying the same request (double tap, network
 * retry) returns the payment created the first time instead of a duplicate.
 * Returns { payment, created } so the controller can answer 201 vs 200.
 */
export async function recordPayment(
  staffId: string,
  input: CreatePaymentInput,
): Promise<{ payment: PaymentWithLease; created: boolean }> {
  const lease = await prisma.lease.findFirst({
    where: { id: input.leaseId, ...staffLeaseScope(staffId) },
    select: { id: true, rentCurrency: true },
  })
  if (!lease) {
    throw new AppError('Lease not found or access denied', 404)
  }

  if (input.transactionRef) {
    const existing = await findByTransactionRef(input.transactionRef)
    if (existing) return replayOrConflict(existing, input.leaseId)
  }

  const paidAt = input.paidAt ?? new Date()
  try {
    const payment = await prisma.payment.create({
      data: {
        leaseId: lease.id,
        amount: new Prisma.Decimal(input.amount.toFixed(2)),
        currency: lease.rentCurrency,
        type: input.type,
        method: input.method,
        paidAt,
        dueDate: input.dueDate ?? paidAt,
        // Recorded by staff = money already received
        paymentStatus: PaymentStatus.COMPLETED,
        transactionRef: input.transactionRef,
        feeAmount:
          input.feeAmount !== undefined
            ? new Prisma.Decimal(input.feeAmount.toFixed(2))
            : undefined,
      },
      include: paymentInclude,
    })
    return { payment, created: true }
  } catch (error) {
    // Two identical requests raced past the check above: the unique index on
    // transactionRef let exactly one insert win. Return the winner.
    if (
      input.transactionRef &&
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      const existing = await findByTransactionRef(input.transactionRef)
      if (existing) return replayOrConflict(existing, input.leaseId)
    }
    throw error
  }
}

function findByTransactionRef(transactionRef: string) {
  return prisma.payment.findUnique({
    where: { transactionRef },
    include: paymentInclude,
  })
}

function replayOrConflict(existing: PaymentWithLease, leaseId: string) {
  if (existing.leaseId !== leaseId) {
    throw new AppError(
      'This transaction reference is already used by another payment',
      409,
    )
  }
  return { payment: existing, created: false }
}

export async function listPayments(
  user: LocalUser,
  query: GetPaymentsQuery,
): Promise<PaginatedResponse<PaymentWithLease>> {
  const { page, limit, status, type, leaseId, unitId, complexId, from, to } = query

  const where: Prisma.PaymentWhereInput = {
    AND: [
      paymentAccessScope(user),
      { deletedAt: null },
      status ? { paymentStatus: status } : {},
      type ? { type } : {},
      leaseId ? { leaseId } : {},
      unitId ? { lease: { unitId } } : {},
      complexId ? { lease: { unit: { complexId } } } : {},
      from || to ? { paidAt: { gte: from, lte: to } } : {},
    ],
  }

  const [data, total] = await Promise.all([
    prisma.payment.findMany({
      where,
      include: paymentInclude,
      orderBy: { paidAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.payment.count({ where }),
  ])

  return { data, meta: { page, limit, total } }
}

export async function getPayment(user: LocalUser, id: string) {
  const payment = await prisma.payment.findFirst({
    where: { id, deletedAt: null, ...paymentAccessScope(user) },
    include: paymentInclude,
  })
  if (!payment) {
    throw new AppError('Payment not found', 404)
  }
  return payment
}
