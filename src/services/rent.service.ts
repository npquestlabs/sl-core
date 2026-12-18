import { prisma } from '../configs/prisma'
import { AppError } from '../util/error'
import { LocalUser } from '../types'
import {
  LeaseStatus,
  PaymentStatus,
  PaymentType,
  Prisma,
} from '../../generated/prisma'
import {
  computeRentSchedule,
  GRACE_DAYS,
  RentSchedule,
} from '../util/rent-schedule'

const Decimal = Prisma.Decimal

/** Only money actually received for rent counts towards the rent balance. */
export const countedRentPayment: Prisma.PaymentWhereInput = {
  type: PaymentType.RENT,
  paymentStatus: PaymentStatus.COMPLETED,
  deletedAt: null,
}

const leaseInManagedComplex = (staffId: string): Prisma.LeaseWhereInput => ({
  unit: { complex: { assignments: { some: { staffId } } } },
})

type LeaseTerms = {
  startedAt: Date
  endsAt: Date
  rentAmount: Prisma.Decimal
  rentFrequency: Prisma.LeaseGetPayload<object>['rentFrequency']
  terminatedAt: Date | null
}

export function scheduleFor(
  lease: LeaseTerms,
  rentPaid: Prisma.Decimal,
  now: Date,
) {
  return computeRentSchedule(
    {
      startedAt: lease.startedAt,
      endsAt: lease.endsAt,
      rentAmount: lease.rentAmount,
      rentFrequency: lease.rentFrequency,
      // No rent is charged for periods starting after an early termination
      terminatedAt: lease.terminatedAt,
    },
    rentPaid,
    now,
  )
}

const money = (d: Prisma.Decimal) => d.toFixed(2)

/** JSON shape: money as fixed 2-decimal strings (never floats). */
function serialize(r: RentSchedule) {
  return {
    chargedToDate: money(r.chargedToDate),
    paid: money(r.paid),
    balance: money(r.balance),
    dueNow: money(r.dueNow),
    overdue: money(r.overdue),
    creditBeyondLease: money(r.creditBeyondLease),
    paidThrough: r.paidThrough,
    nextPayment: r.nextPayment
      ? { dueDate: r.nextPayment.dueDate, amount: money(r.nextPayment.amount) }
      : null,
    periods: r.periods.map((p) => ({
      index: p.index,
      dueDate: p.dueDate,
      periodEnd: p.periodEnd,
      amount: money(p.amount),
      paid: money(p.paid),
      outstanding: money(p.outstanding),
      status: p.status,
    })),
  }
}

export async function getLeaseBalance(
  user: LocalUser,
  leaseId: string,
  now = new Date(),
) {
  const access: Prisma.LeaseWhereInput[] = []
  if (user.staff) access.push(leaseInManagedComplex(user.staff.id))
  if (user.tenant) access.push({ tenantId: user.tenant.id })

  const lease = await prisma.lease.findFirst({
    where: { id: leaseId, deletedAt: null, OR: access },
  })
  if (!lease) throw new AppError('Lease not found or access denied', 404)

  const { _sum } = await prisma.payment.aggregate({
    where: { leaseId, ...countedRentPayment },
    _sum: { amount: true },
  })
  const schedule = scheduleFor(lease, _sum.amount ?? new Decimal(0), now)

  return {
    leaseId: lease.id,
    status: lease.status,
    currency: lease.rentCurrency,
    rentAmount: money(lease.rentAmount),
    rentFrequency: lease.rentFrequency,
    graceDays: GRACE_DAYS,
    ...serialize(schedule),
  }
}

/**
 * Every lease in the landlord's complexes that has overdue rent, worst first.
 * Includes leases that ended, were ended early or were renewed: a debt
 * doesn't go away when the lease does.
 * Computed on read: one query for leases, one grouped query for payments.
 */
export async function listArrears(staffId: string, now = new Date()) {
  const leases = await prisma.lease.findMany({
    where: {
      status: {
        in: [
          LeaseStatus.ACTIVE,
          LeaseStatus.EXPIRED,
          LeaseStatus.TERMINATED,
          LeaseStatus.RENEWED,
        ],
      },
      deletedAt: null,
      startedAt: { lte: now },
      ...leaseInManagedComplex(staffId),
    },
    include: {
      tenant: {
        select: { id: true, firstName: true, lastName: true, phone: true },
      },
      unit: {
        select: {
          id: true,
          label: true,
          complex: { select: { id: true, name: true } },
        },
      },
    },
  })
  if (leases.length === 0)
    return { data: [], total: { leases: 0, overdue: '0.00' } }

  const paidByLease = await prisma.payment.groupBy({
    by: ['leaseId'],
    where: { leaseId: { in: leases.map((l) => l.id) }, ...countedRentPayment },
    _sum: { amount: true },
  })
  const paid = new Map(paidByLease.map((p) => [p.leaseId, p._sum.amount]))

  const rows = leases
    .map((lease) => ({
      lease,
      schedule: scheduleFor(lease, paid.get(lease.id) ?? new Decimal(0), now),
    }))
    .filter(({ schedule }) => schedule.overdue.greaterThan(0))
    .sort((a, b) => b.schedule.overdue.comparedTo(a.schedule.overdue))

  const totalOverdue = rows.reduce(
    (acc, r) => acc.plus(r.schedule.overdue),
    new Decimal(0),
  )

  return {
    data: rows.map(({ lease, schedule }) => {
      const oldestOverdue = schedule.periods.find(
        (p) => p.status === 'OVERDUE',
      )!
      return {
        leaseId: lease.id,
        leaseStatus: lease.status,
        tenant: lease.tenant,
        unit: { id: lease.unit.id, label: lease.unit.label },
        complex: lease.unit.complex,
        currency: lease.rentCurrency,
        overdue: money(schedule.overdue),
        dueNow: money(schedule.dueNow),
        overdueSince: oldestOverdue.dueDate,
        overduePeriods: schedule.periods.filter((p) => p.status === 'OVERDUE')
          .length,
      }
    }),
    total: { leases: rows.length, overdue: money(totalOverdue) },
  }
}

/**
 * The headline rent figures for several leases at once (no per-period detail;
 * that's what getLeaseBalance is for). Two queries however many leases.
 */
export async function rentSummaries(
  leases: (LeaseTerms & { id: string; rentCurrency: string })[],
  now = new Date(),
) {
  const paidByLease = await prisma.payment.groupBy({
    by: ['leaseId'],
    where: { leaseId: { in: leases.map((l) => l.id) }, ...countedRentPayment },
    _sum: { amount: true },
  })
  const paid = new Map(paidByLease.map((p) => [p.leaseId, p._sum.amount]))

  return new Map(
    leases.map((lease) => {
      const s = scheduleFor(lease, paid.get(lease.id) ?? new Decimal(0), now)
      return [
        lease.id,
        {
          currency: lease.rentCurrency,
          balance: money(s.balance),
          dueNow: money(s.dueNow),
          overdue: money(s.overdue),
          paidThrough: s.paidThrough,
          nextPayment: s.nextPayment
            ? {
                dueDate: s.nextPayment.dueDate,
                amount: money(s.nextPayment.amount),
              }
            : null,
        },
      ]
    }),
  )
}
