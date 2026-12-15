import { Prisma, RentFrequency } from '../../generated/prisma'

const Decimal = Prisma.Decimal
type Decimal = Prisma.Decimal

/** An unpaid period becomes OVERDUE this many days after its due date. */
export const GRACE_DAYS = 5

const DAY_MS = 86_400_000
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY_MS)

/**
 * Adds calendar months in UTC, clamping to the month's last day (Jan 31 + 1 = Feb 28).
 * Done in UTC on purpose: date libraries use the server's local timezone, which
 * would make due dates depend on where the server runs.
 */
export function addMonthsUTC(d: Date, months: number): Date {
  const y = d.getUTCFullYear()
  const m = d.getUTCMonth() + months
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()
  return new Date(
    Date.UTC(
      y,
      m,
      Math.min(d.getUTCDate(), lastDay),
      d.getUTCHours(),
      d.getUTCMinutes(),
      d.getUTCSeconds(),
      d.getUTCMilliseconds(),
    ),
  )
}

export const MONTHS_PER_PERIOD: Record<RentFrequency, number> = {
  MONTHLY: 1,
  QUARTERLY: 3,
  BIANNUAL: 6,
  YEARLY: 12,
}

export type PeriodStatus = 'PAID' | 'UPCOMING' | 'DUE' | 'OVERDUE'

export type RentPeriod = {
  index: number
  dueDate: Date // period start; rent for the period is due on this day
  periodEnd: Date // exclusive
  amount: Decimal
  paid: Decimal
  outstanding: Decimal
  status: PeriodStatus
}

export type RentScheduleInput = {
  startedAt: Date
  endsAt: Date
  rentAmount: Decimal
  rentFrequency: RentFrequency
  /** When the lease was terminated early: no rent is charged for periods starting after it */
  terminatedAt?: Date | null
}

export type RentSchedule = {
  periods: RentPeriod[]
  chargedToDate: Decimal // rent for every period whose due date has arrived
  paid: Decimal // completed RENT payments
  balance: Decimal // chargedToDate - paid; negative = credit (paid ahead)
  dueNow: Decimal // unpaid on periods already due (DUE + OVERDUE)
  overdue: Decimal // unpaid on OVERDUE periods only
  paidThrough: Date | null // end of the last fully paid period in an unbroken run from the start
  nextPayment: { dueDate: Date; amount: Decimal } | null // first period not fully paid
  creditBeyondLease: Decimal // paid more than the whole lease costs
}

/**
 * Derives a lease's rent periods and balance from its terms and the total rent
 * paid. Pure: no I/O, all money in Decimal.
 *
 * - Periods start at startedAt and repeat every N months until endsAt (or
 *   termination). Each period is computed from the start date (start + k*N
 *   months), not from the previous period, so month-end dates don't drift
 *   (Jan 31 -> Feb 28 -> Mar 31, not Mar 28).
 * - Payments fill the oldest unpaid period first.
 */
export function computeRentSchedule(
  lease: RentScheduleInput,
  rentPaid: Decimal,
  now: Date,
): RentSchedule {
  const step = MONTHS_PER_PERIOD[lease.rentFrequency]
  const stopAt =
    lease.terminatedAt && lease.terminatedAt < lease.endsAt
      ? lease.terminatedAt
      : lease.endsAt

  const periods: RentPeriod[] = []
  let remaining = new Decimal(rentPaid)

  for (let k = 0; ; k++) {
    const dueDate = addMonthsUTC(lease.startedAt, k * step)
    if (dueDate >= stopAt) break
    const nextStart = addMonthsUTC(lease.startedAt, (k + 1) * step)
    const periodEnd = nextStart < lease.endsAt ? nextStart : lease.endsAt

    const amount = new Decimal(lease.rentAmount)
    const paid = Decimal.min(remaining, amount)
    remaining = remaining.minus(paid)
    const outstanding = amount.minus(paid)

    let status: PeriodStatus
    if (outstanding.isZero()) status = 'PAID'
    else if (dueDate > now) status = 'UPCOMING'
    else if (now <= addDays(dueDate, GRACE_DAYS)) status = 'DUE'
    else status = 'OVERDUE'

    periods.push({ index: k, dueDate, periodEnd, amount, paid, outstanding, status })
  }

  const sum = (ps: RentPeriod[], pick: (p: RentPeriod) => Decimal) =>
    ps.reduce((acc, p) => acc.plus(pick(p)), new Decimal(0))

  const arrived = periods.filter((p) => p.dueDate <= now)
  const chargedToDate = sum(arrived, (p) => p.amount)

  let paidThrough: Date | null = null
  for (const p of periods) {
    if (p.status !== 'PAID') break
    paidThrough = p.periodEnd
  }

  const next = periods.find((p) => p.status !== 'PAID')

  return {
    periods,
    chargedToDate,
    paid: new Decimal(rentPaid),
    balance: chargedToDate.minus(rentPaid),
    dueNow: sum(
      periods.filter((p) => p.status === 'DUE' || p.status === 'OVERDUE'),
      (p) => p.outstanding,
    ),
    overdue: sum(
      periods.filter((p) => p.status === 'OVERDUE'),
      (p) => p.outstanding,
    ),
    paidThrough,
    nextPayment: next ? { dueDate: next.dueDate, amount: next.outstanding } : null,
    creditBeyondLease: remaining,
  }
}
