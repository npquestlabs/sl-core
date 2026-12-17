/**
 * The background jobs. Each is idempotent (see runner.ts): every change is a
 * conditional update that only applies to rows still in the state it expects,
 * so a repeated or overlapping run changes nothing the first one didn't.
 */
import {
  LeaseStatus,
  PaymentFailureReason,
  PaymentStatus,
} from '../../generated/prisma'
import { prisma } from '../configs/prisma'
import { logger } from '../configs/logger'
import * as paystack from '../services/paystack.service'
import { CHECKOUT_REF_PREFIX, reconcile } from '../services/payment.service'
import { Job } from './runner'
import { deliverPending } from '../services/notification.service'
import { queueCalendarNotices } from '../notifications/scheduled'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** A lease whose end date has passed is over: ACTIVE -> EXPIRED */
export async function expireLeases({ now }: { now: Date }) {
  const { count } = await prisma.lease.updateMany({
    where: {
      status: LeaseStatus.ACTIVE,
      endsAt: { lte: now },
      deletedAt: null,
    },
    data: { status: LeaseStatus.EXPIRED },
  })
  return { expired: count }
}

export const CHECKOUT_LIMITS = {
  /** Give the tenant (and Paystack's webhook) this long before we ask Paystack ourselves */
  askAfterMs: HOUR,
  /** Still unpaid after this: stop waiting */
  expireAfterMs: DAY,
  /** Paystack calls per run, so one run stays short whatever the backlog */
  batch: 100,
}

/**
 * Online checkouts still PENDING. Usually the tenant walked away; sometimes
 * they paid and the webhook never reached us. Ask Paystack about each one,
 * and give up on those older than a day.
 *
 * Giving up (FAILED, EXPIRED) is reversible: if Paystack later reports the
 * money arrived, reconcile() completes the payment anyway. Taking a tenant's
 * money and showing it as failed would be the one unacceptable outcome.
 */
export async function settleStaleCheckouts({ now }: { now: Date }) {
  if (!paystack.isPaystackConfigured())
    return { skipped: 'Paystack is not configured' }

  const stale = await prisma.payment.findMany({
    where: {
      paymentStatus: PaymentStatus.PENDING,
      transactionRef: { startsWith: CHECKOUT_REF_PREFIX },
      createdAt: { lte: new Date(now.getTime() - CHECKOUT_LIMITS.askAfterMs) },
      deletedAt: null,
    },
    orderBy: { createdAt: 'asc' },
    take: CHECKOUT_LIMITS.batch,
    select: { id: true, transactionRef: true, createdAt: true },
  })

  const tally = {
    checked: stale.length,
    completed: 0,
    failed: 0,
    expired: 0,
    unreachable: 0,
  }
  const expireBefore = now.getTime() - CHECKOUT_LIMITS.expireAfterMs

  for (const p of stale) {
    let status: PaymentStatus | null | undefined
    try {
      const settled = await reconcile(
        await paystack.verifyTransaction(p.transactionRef!),
      )
      status = settled?.paymentStatus
    } catch (e) {
      // Paystack is down or doesn't know the reference. Nothing is lost by
      // expiring an old one anyway: a late success still completes it.
      tally.unreachable++
      logger.warn(
        `Could not check checkout ${p.transactionRef} with Paystack`,
        e,
      )
      status = PaymentStatus.PENDING
    }
    if (status === PaymentStatus.COMPLETED) tally.completed++
    else if (status === PaymentStatus.FAILED) tally.failed++
    else if (
      status === PaymentStatus.PENDING &&
      p.createdAt!.getTime() <= expireBefore
    ) {
      const { count } = await prisma.payment.updateMany({
        where: { id: p.id, paymentStatus: PaymentStatus.PENDING },
        data: {
          paymentStatus: PaymentStatus.FAILED,
          failureReason: PaymentFailureReason.EXPIRED,
        },
      })
      tally.expired += count
    }
  }
  return tally
}

/** Sign-in and signing codes are useless once expired; don't keep emails around */
export async function purgeExpiredOtps({ now }: { now: Date }) {
  const { count } = await prisma.otp.deleteMany({
    where: { expiresAt: { lt: new Date(now.getTime() - DAY) } },
  })
  return { deleted: count }
}

/**
 * Ended sessions and spent tokens. A used refresh token is kept until it would
 * have expired anyway: that is what lets a replayed copy be recognised (and
 * the session ended) rather than just looking unknown.
 */
export async function purgeExpiredSessions({ now }: { now: Date }) {
  const weekAgo = new Date(now.getTime() - 7 * DAY)
  const [tokens, links, sessions] = await prisma.$transaction([
    prisma.refreshToken.deleteMany({ where: { expiresAt: { lt: now } } }),
    prisma.usedLinkToken.deleteMany({ where: { expiresAt: { lt: now } } }),
    // The audit log keeps the history; the rows themselves can go
    prisma.session.deleteMany({
      where: {
        OR: [{ expiresAt: { lt: now } }, { revokedAt: { lt: weekAgo } }],
      },
    }),
  ])
  return {
    refreshTokens: tokens.count,
    linkTokens: links.count,
    sessions: sessions.count,
  }
}

export const JOBS: Job[] = [
  { name: 'expire-leases', everyMs: 15 * MINUTE, run: expireLeases },
  {
    name: 'settle-stale-checkouts',
    everyMs: 15 * MINUTE,
    run: settleStaleCheckouts,
  },
  { name: 'purge-expired-otps', everyMs: DAY, run: purgeExpiredOtps },
  { name: 'purge-expired-sessions', everyMs: DAY, run: purgeExpiredSessions },
  { name: 'queue-calendar-notices', everyMs: HOUR, run: queueCalendarNotices },
  // Due again before the next tick, so it runs every tick (about a minute)
  { name: 'send-notifications', everyMs: 30_000, run: () => deliverPending() },
]
