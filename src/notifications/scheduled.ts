/**
 * Notices that come from the calendar rather than from something someone did:
 * rent due soon, rent gone overdue, a lease about to end. Run on a schedule;
 * safe to run as often as you like, because each notice has a dedupe key and
 * is created at most once.
 */
import { LeaseStatus, Prisma } from '../../generated/prisma'
import { prisma } from '../configs/prisma'
import { countedRentPayment, scheduleFor } from '../services/rent.service'
import { GRACE_DAYS } from '../util/rent-schedule'
import {
  notify,
  tenantRecipient,
  userRecipient,
} from '../services/notification.service'
import * as msg from './messages'

const DAY = 86_400_000

export const NOTICE_RULES = {
  /** Remind this many days before rent is due */
  dueSoonDays: 3,
  /**
   * Announce a period going overdue only this soon after it does. Old arrears
   * (say, on the day this feature ships) are on the arrears list, not in a
   * burst of emails about months long gone.
   */
  overdueWindowDays: 7,
  /** Warn this many days before a lease ends */
  endingDays: 30,
  /** Calendar notices go out between these hours (Ghana: GMT all year) */
  daytime: { fromHour: 8, toHour: 20 },
}

/** Now if it's daytime, else 8am next: nobody wants a rent reminder at 3am */
export function nextDaytime(now: Date) {
  const { fromHour, toHour } = NOTICE_RULES.daytime
  const h = now.getUTCHours()
  if (h >= fromHour && h < toHour) return now
  const morning = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
      fromHour,
    ),
  )
  return h >= toHour ? new Date(morning.getTime() + DAY) : morning
}

const fullName = (p: { firstName: string; lastName: string }) =>
  `${p.firstName} ${p.lastName}`

export async function queueCalendarNotices({ now }: { now: Date }) {
  const sendAfter = nextDaytime(now)
  const dueSoonUntil = new Date(now.getTime() + NOTICE_RULES.dueSoonDays * DAY)
  const endingUntil = new Date(now.getTime() + NOTICE_RULES.endingDays * DAY)

  const leases = await prisma.lease.findMany({
    where: {
      status: LeaseStatus.ACTIVE,
      deletedAt: null,
      startedAt: { lte: dueSoonUntil },
    },
    select: {
      id: true,
      rentCurrency: true,
      rentAmount: true,
      rentFrequency: true,
      startedAt: true,
      endsAt: true,
      terminatedAt: true,
      tenant: {
        select: {
          firstName: true,
          lastName: true,
          userId: true,
          email: true,
          user: { select: { email: true } },
        },
      },
      staff: { select: { user: { select: { id: true, email: true } } } },
      unit: { select: { label: true, complex: { select: { name: true } } } },
    },
  })
  if (leases.length === 0) return { leases: 0, queued: 0 }

  const paidByLease = await prisma.payment.groupBy({
    by: ['leaseId'],
    where: { leaseId: { in: leases.map((l) => l.id) }, ...countedRentPayment },
    _sum: { amount: true },
  })
  const paid = new Map(paidByLease.map((p) => [p.leaseId, p._sum.amount]))

  let queued = 0
  for (const lease of leases) {
    const tenant = tenantRecipient(lease.tenant)
    const landlord = userRecipient(lease.staff.user)
    const tenantName = fullName(lease.tenant)
    const schedule = scheduleFor(
      lease,
      paid.get(lease.id) ?? new Prisma.Decimal(0),
      now,
    )

    for (const p of schedule.periods) {
      if (
        p.status !== 'PAID' &&
        p.outstanding.gt(0) &&
        p.dueDate > now &&
        p.dueDate <= dueSoonUntil
      ) {
        queued += await notify(prisma, msg.rentDueSoon(lease, p), [tenant], {
          sendAfter,
        })
      }
    }

    // The newest overdue period, if it went overdue recently
    const latest = schedule.periods.filter((p) => p.status === 'OVERDUE').at(-1)
    if (latest) {
      const overdueSince = latest.dueDate.getTime() + GRACE_DAYS * DAY
      if (
        now.getTime() - overdueSince <=
        NOTICE_RULES.overdueWindowDays * DAY
      ) {
        queued += await notify(
          prisma,
          msg.rentOverdueToTenant(lease, latest, schedule.overdue),
          [tenant],
          { sendAfter },
        )
        queued += await notify(
          prisma,
          msg.rentOverdueToLandlord(
            lease,
            tenantName,
            latest,
            schedule.overdue,
          ),
          [landlord],
          { sendAfter },
        )
      }
    }

    if (lease.endsAt > now && lease.endsAt <= endingUntil) {
      queued += await notify(
        prisma,
        msg.leaseEnding(lease, 'TENANT', tenantName),
        [tenant],
        {
          sendAfter,
        },
      )
      queued += await notify(
        prisma,
        msg.leaseEnding(lease, 'LANDLORD', tenantName),
        [landlord],
        { sendAfter },
      )
    }
  }
  return { leases: leases.length, queued }
}
