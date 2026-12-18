import crypto from 'crypto'
import { audit } from './audit.service'
import { prisma } from '../configs/prisma'
import { AppError } from '../util/error'
import { logger } from '../configs/logger'
import {
  CheckoutInput,
  CreatePaymentInput,
  GetPaymentsQuery,
} from '../schemas/payment.schema'
import {
  LeaseStatus,
  PaymentFailureReason,
  PaymentMethod,
  PaymentStatus,
  PaymentType,
  Prisma,
} from '../../generated/prisma'
import * as paystack from './paystack.service'
import { payoutAccountForLease } from './payout.service'
import { countedRentPayment, scheduleFor } from './rent.service'
import { notify, tenantRecipient } from './notification.service'
import { paymentCanceled, paymentReceived } from '../notifications/messages'
import envConfig from '../configs/environment'
import { LocalUser, PaginatedResponse } from '../types'

const paymentInclude = {
  lease: {
    select: {
      id: true,
      status: true,
      unit: {
        select: {
          id: true,
          label: true,
          complexId: true,
          complex: { select: { name: true } },
        },
      },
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
    select: { id: true, rentCurrency: true, status: true },
  })
  if (!lease) {
    throw new AppError('Lease not found or access denied', 404)
  }
  // Nothing is owed on a lease nobody has agreed to yet
  if (lease.status === LeaseStatus.DRAFT) {
    throw new AppError('This lease is still a draft', 409)
  }

  if (input.transactionRef) {
    const existing = await findByTransactionRef(input.transactionRef)
    if (existing) return replayOrConflict(existing, input.leaseId)
  }

  const paidAt = input.paidAt ?? new Date()
  try {
    const payment = await prisma.$transaction(async (tx) => {
      const created = await tx.payment.create({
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
      // In the same transaction: a recorded payment always tells the tenant
      await notifyPaymentReceived(tx, created.id)
      await audit(
        'payment.recorded',
        {
          target: { type: 'payment', id: created.id },
          meta: {
            leaseId: created.leaseId,
            amount: created.amount.toFixed(2),
            method: created.method,
          },
        },
        tx,
      )
      return created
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
  const { page, limit, status, type, leaseId, unitId, complexId, from, to, mine } =
    query

  const where: Prisma.PaymentWhereInput = {
    AND: [
      paymentAccessScope(user),
      { deletedAt: null },
      // One person can be both: their rent must not mix with their tenants'
      mine ? paymentAccessScope({ ...user, staff: null }) : {},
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
      // Many payments share a date: without a tie-breaker, pages could repeat
      // one and miss another
      orderBy: [{ paidAt: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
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

/**
 * Takes back a payment the landlord recorded by mistake. It stays on record
 * with the reason, but no longer counts towards rent. Only for payments
 * recorded by hand: money that moved online can't be un-happened here.
 */
export async function cancelPayment(
  user: LocalUser,
  id: string,
  reason: string,
) {
  const payment = await prisma.payment.findFirst({
    where: {
      id,
      deletedAt: null,
      lease: staffLeaseScope(user.staff!.id),
    },
  })
  if (!payment) throw new AppError('Payment not found', 404)
  if (payment.transactionRef?.startsWith(CHECKOUT_REF_PREFIX)) {
    throw new AppError(
      'This was paid online, so it cannot be cancelled here',
      409,
    )
  }

  return prisma.$transaction(async (tx) => {
    // Only while it still counts, so cancelling twice happens once
    const { count } = await tx.payment.updateMany({
      where: { id, paymentStatus: PaymentStatus.COMPLETED },
      data: {
        paymentStatus: PaymentStatus.CANCELED,
        canceledAt: new Date(),
        cancelReason: reason,
        // Freed, so the same transaction can be recorded again correctly.
        // The audit log keeps it
        transactionRef: null,
      },
    })
    if (count === 0) {
      throw new AppError('Only a received payment can be cancelled', 409)
    }
    await audit(
      'payment.canceled',
      {
        target: { type: 'payment', id },
        meta: {
          leaseId: payment.leaseId,
          amount: payment.amount.toFixed(2),
          transactionRef: payment.transactionRef,
          reason,
        },
      },
      tx,
    )
    const p = await tx.payment.findUniqueOrThrow({
      where: { id },
      select: noticeSelect,
    })
    // They were told it was received, and may hold its receipt
    await notify(tx, paymentCanceled(p.lease, p, reason), [
      tenantRecipient(p.lease.tenant),
    ])
    return tx.payment.findUniqueOrThrow({
      where: { id },
      include: paymentInclude,
    })
  })
}

// ---------------------------------------------------------------------------
// Online payments (Paystack)
// ---------------------------------------------------------------------------

/**
 * Tenant starts paying online. A PENDING payment is stored *before* any money
 * moves, keyed by our own reference, so every later webhook/verify can find it.
 */
/** Online checkout references start with this; manual records never do */
export const CHECKOUT_REF_PREFIX = 'sl_'

export async function startCheckout(user: LocalUser, input: CheckoutInput) {
  const tenantId = user.tenant!.id
  const lease = await prisma.lease.findFirst({
    where: {
      id: input.leaseId,
      tenantId,
      // A lease that is over can still be paid off, but not paid into (below)
      status: {
        in: [
          LeaseStatus.ACTIVE,
          LeaseStatus.EXPIRED,
          LeaseStatus.TERMINATED,
          LeaseStatus.RENEWED,
        ],
      },
      deletedAt: null,
    },
    select: {
      id: true,
      status: true,
      rentCurrency: true,
      startedAt: true,
      endsAt: true,
      rentAmount: true,
      rentFrequency: true,
      terminatedAt: true,
    },
  })
  if (!lease) {
    throw new AppError('Lease not found', 404)
  }
  // Renewed early, the old lease still runs to its last day
  const running =
    lease.status === LeaseStatus.ACTIVE ||
    (lease.status === LeaseStatus.RENEWED && lease.endsAt > new Date())
  if (!running) {
    await checkArrearsPayment(lease, input)
  }
  if (!paystack.isPaystackConfigured()) {
    throw new AppError('Online payments are not configured', 503)
  }

  // Money goes straight to the complex owner's account, never to the platform
  const payout = await payoutAccountForLease(lease.id)
  if (!payout) {
    throw new AppError(
      "Your landlord hasn't set up online payments yet. Please pay them directly.",
      409,
    )
  }

  // The tenant pays Paystack's fee on top, so the landlord receives the full amount
  const { amount, fee, total } = paystack.grossUpForFee(
    new Prisma.Decimal(input.amount.toFixed(2)),
    envConfig.paystackFeePercent,
  )

  const reference = `${CHECKOUT_REF_PREFIX}${crypto.randomUUID()}`
  const payment = await prisma.payment.create({
    data: {
      leaseId: lease.id,
      amount, // what counts towards rent
      tenantFee: fee,
      currency: lease.rentCurrency,
      type: input.type,
      dueDate: new Date(),
      paidAt: null,
      paymentStatus: PaymentStatus.PENDING,
      transactionRef: reference,
      settlementSubaccount: payout.subaccountCode,
    },
  })

  try {
    const checkout = await paystack.initializeTransaction({
      email: user.email,
      amount: total.toFixed(2),
      currency: payment.currency,
      reference,
      subaccount: payout.subaccountCode,
      metadata: { paymentId: payment.id, leaseId: lease.id },
    })
    return {
      paymentId: payment.id,
      reference,
      authorizationUrl: checkout.authorization_url,
      // Show this to the tenant before they pay
      breakdown: {
        currency: payment.currency,
        amount: amount.toFixed(2),
        fee: fee.toFixed(2),
        total: total.toFixed(2),
      },
    }
  } catch (error) {
    await prisma.payment.update({
      where: { id: payment.id },
      data: {
        paymentStatus: PaymentStatus.FAILED,
        failureReason: PaymentFailureReason.CHECKOUT_FAILED,
      },
    })
    throw error
  }
}

/** After a lease ends, the tenant may pay what they still owe, and no more */
async function checkArrearsPayment(
  lease: Parameters<typeof scheduleFor>[0] & { id: string; rentCurrency: string },
  input: CheckoutInput,
) {
  if (input.type !== PaymentType.RENT) {
    throw new AppError('This lease has ended: only unpaid rent can be paid', 409)
  }
  const paid = await prisma.payment.aggregate({
    where: { leaseId: lease.id, ...countedRentPayment },
    _sum: { amount: true },
  })
  const { dueNow } = scheduleFor(
    lease,
    paid._sum.amount ?? new Prisma.Decimal(0),
    new Date(),
  )
  if (dueNow.lte(0)) {
    throw new AppError('This lease has ended and nothing is owed on it', 409)
  }
  if (dueNow.lt(input.amount)) {
    throw new AppError(
      `This lease has ended: you can pay up to ${lease.rentCurrency} ${dueNow.toFixed(2)}, what is still owed`,
      409,
    )
  }
}

/**
 * We gave up waiting for it, but it may still have been paid: the one kind of
 * failure that Paystack can overturn.
 */
const expiredUnpaid = {
  paymentStatus: PaymentStatus.FAILED,
  failureReason: PaymentFailureReason.EXPIRED,
} satisfies Prisma.PaymentWhereInput

const isExpiredUnpaid = (p: {
  paymentStatus: PaymentStatus | null
  failureReason: PaymentFailureReason | null
}) =>
  p.paymentStatus === PaymentStatus.FAILED &&
  p.failureReason === PaymentFailureReason.EXPIRED

const CHANNEL_TO_METHOD: Record<string, PaymentMethod> = {
  card: PaymentMethod.CARD,
  mobile_money: PaymentMethod.MOBILE_MONEY,
  bank: PaymentMethod.BANK_TRANSFER,
  bank_transfer: PaymentMethod.BANK_TRANSFER,
}

/**
 * Applies what Paystack says about a transaction to our payment. Safe to call
 * any number of times, in any order (webhook retries, verify calls, the
 * stale-checkout job): a payment only ever moves out of PENDING once. The
 * exception is one we expired ourselves, which a success still completes.
 */
export async function reconcile(tx: paystack.PaystackTransaction) {
  const payment = await prisma.payment.findUnique({
    where: { transactionRef: tx.reference },
  })
  if (!payment) {
    logger.warn(`Paystack event for unknown reference ${tx.reference}`)
    return null
  }
  const revive = isExpiredUnpaid(payment) && tx.status === 'success'
  if (payment.paymentStatus !== PaymentStatus.PENDING && !revive) {
    return payment // already settled: duplicate or late event
  }
  if (revive) {
    logger.warn(`Expired checkout ${tx.reference} was paid after all`)
  }

  let next: Prisma.PaymentUpdateManyMutationInput | null = null

  if (tx.status === 'success') {
    // Paystack charged rent + the fee the tenant agreed to pay on top
    const expectedTotal = payment.amount.plus(payment.tenantFee ?? 0)
    const amountMatches = tx.amount === paystack.toSubunit(expectedTotal.toString())
    const currencyMatches = tx.currency === payment.currency
    if (amountMatches && currencyMatches) {
      next = {
        paymentStatus: PaymentStatus.COMPLETED,
        paidAt: tx.paid_at ? new Date(tx.paid_at) : new Date(),
        method: tx.channel ? CHANNEL_TO_METHOD[tx.channel] ?? null : null,
        feeAmount:
          tx.fees != null ? new Prisma.Decimal((tx.fees / 100).toFixed(2)) : null,
        failureReason: null,
      }
    } else {
      logger.error('Paystack amount/currency mismatch', {
        reference: tx.reference,
        expected: { amount: payment.amount.toString(), currency: payment.currency },
        received: { amount: tx.amount, currency: tx.currency },
      })
      next = {
        paymentStatus: PaymentStatus.FAILED,
        failureReason: PaymentFailureReason.AMOUNT_MISMATCH,
      }
    }
  } else if (tx.status === 'failed' || tx.status === 'reversed') {
    next = {
      paymentStatus: PaymentStatus.FAILED,
      failureReason: PaymentFailureReason.DECLINED,
    }
  }
  // 'abandoned', 'ongoing', ...: the tenant may still finish; stay PENDING

  if (next) {
    const update = next
    await prisma.$transaction(async (db) => {
      // Conditional update: if two events race, only the first one changes the row
      const { count } = await db.payment.updateMany({
        where: {
          id: payment.id,
          OR: [{ paymentStatus: PaymentStatus.PENDING }, expiredUnpaid],
        },
        data: update,
      })
      // ...and only that one tells the tenant
      if (count === 1 && update.paymentStatus === PaymentStatus.COMPLETED) {
        await notifyPaymentReceived(db, payment.id)
      }
    })
  }
  return prisma.payment.findUnique({ where: { id: payment.id } })
}

/** What the tenant's notices need: how much, where, and who to tell */
const noticeSelect = {
  id: true,
  amount: true,
  currency: true,
  paidAt: true,
  lease: {
    select: {
      id: true,
      rentCurrency: true,
      unit: { select: { label: true, complex: { select: { name: true } } } },
      tenant: {
        select: { userId: true, email: true, user: { select: { email: true } } },
      },
    },
  },
} satisfies Prisma.PaymentSelect

async function notifyPaymentReceived(db: Prisma.TransactionClient, paymentId: string) {
  const p = await db.payment.findUniqueOrThrow({
    where: { id: paymentId },
    select: noticeSelect,
  })
  await notify(db, paymentReceived(p.lease, p), [tenantRecipient(p.lease.tenant)])
}

/** Called by the app after Paystack redirects back: ask Paystack, never trust the browser. */
export async function verifyPayment(user: LocalUser, reference: string) {
  const payment = await prisma.payment.findFirst({
    where: { transactionRef: reference, deletedAt: null, ...paymentAccessScope(user) },
  })
  if (!payment) {
    throw new AppError('Payment not found', 404)
  }
  if (payment.paymentStatus === PaymentStatus.PENDING || isExpiredUnpaid(payment)) {
    await reconcile(await paystack.verifyTransaction(reference))
  }
  return getPayment(user, payment.id)
}

export async function handlePaystackWebhook(event: paystack.PaystackWebhookEvent) {
  if (event.event === 'charge.success' || event.event === 'charge.failed') {
    await reconcile(event.data)
  }
  // Other event types are acknowledged and ignored
}
