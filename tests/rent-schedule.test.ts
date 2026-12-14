// Pure-function tests: no server, no database
import { Prisma } from '../generated/prisma'
import {
  addMonthsUTC,
  computeRentSchedule,
  RentScheduleInput,
} from '../src/util/rent-schedule'

const D = (v: string | number) => new Prisma.Decimal(v)
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`)
const s = (d: Prisma.Decimal) => d.toFixed(2)

const lease = (over: Partial<RentScheduleInput> = {}): RentScheduleInput => ({
  startedAt: day('2026-01-01'),
  endsAt: day('2027-01-01'),
  rentAmount: D(1000),
  rentFrequency: 'MONTHLY',
  ...over,
})

describe('periods', () => {
  it('monthly lease over a year has 12 periods', () => {
    const r = computeRentSchedule(lease(), D(0), day('2026-01-01'))
    expect(r.periods).toHaveLength(12)
    expect(r.periods[11].dueDate.toISOString()).toBe('2026-12-01T00:00:00.000Z')
    expect(r.periods[11].periodEnd.toISOString()).toBe('2027-01-01T00:00:00.000Z')
  })

  it.each([
    ['QUARTERLY', 4],
    ['BIANNUAL', 2],
    ['YEARLY', 1],
  ] as const)('%s lease over a year has %i periods', (rentFrequency, n) => {
    const r = computeRentSchedule(lease({ rentFrequency }), D(0), day('2026-01-01'))
    expect(r.periods).toHaveLength(n)
  })

  it("month-end start dates don't drift (Jan 31 -> Feb 28 -> Mar 31)", () => {
    const r = computeRentSchedule(
      lease({ startedAt: day('2026-01-31'), endsAt: day('2026-05-01') }),
      D(0),
      day('2026-01-31'),
    )
    expect(r.periods.map((p) => p.dueDate.toISOString().slice(0, 10))).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
      '2026-04-30',
    ])
  })

  it('a lease ending mid-period still charges that last period', () => {
    const r = computeRentSchedule(
      lease({ endsAt: day('2026-03-15') }),
      D(0),
      day('2026-01-01'),
    )
    expect(r.periods).toHaveLength(3)
    expect(r.periods[2].periodEnd.toISOString().slice(0, 10)).toBe('2026-03-15')
  })

  it('termination stops future charges', () => {
    const r = computeRentSchedule(
      lease({ terminatedAt: day('2026-04-10') }),
      D(0),
      day('2026-12-01'),
    )
    expect(r.periods).toHaveLength(4) // Jan, Feb, Mar, Apr
    expect(s(r.chargedToDate)).toBe('4000.00')
  })
})

describe('statuses and grace period', () => {
  const at = (iso: string) => computeRentSchedule(lease(), D(0), day(iso)).periods[2] // due 2026-03-01

  it('UPCOMING before the due date', () => expect(at('2026-02-28').status).toBe('UPCOMING'))
  it('DUE on the due date', () => expect(at('2026-03-01').status).toBe('DUE'))
  it('still DUE on day 5 of grace', () => expect(at('2026-03-06').status).toBe('DUE'))
  it('OVERDUE after the grace period', () =>
    expect(computeRentSchedule(lease(), D(0), new Date('2026-03-06T00:00:01Z')).periods[2].status).toBe('OVERDUE'))
})

describe('balances', () => {
  it('nothing paid, 3 months in: owes 3 periods, 2 overdue, 1 within grace', () => {
    const r = computeRentSchedule(lease(), D(0), day('2026-03-03'))
    expect(s(r.chargedToDate)).toBe('3000.00')
    expect(s(r.balance)).toBe('3000.00')
    expect(s(r.dueNow)).toBe('3000.00')
    expect(s(r.overdue)).toBe('2000.00')
    expect(r.paidThrough).toBeNull()
    expect(r.nextPayment!.dueDate.toISOString().slice(0, 10)).toBe('2026-01-01')
  })

  it('payments fill the oldest period first; a partial payment leaves the rest due', () => {
    const r = computeRentSchedule(lease(), D(1500), day('2026-02-03'))
    expect(r.periods[0].status).toBe('PAID')
    expect(r.periods[1].status).toBe('DUE')
    expect(s(r.periods[1].paid)).toBe('500.00')
    expect(s(r.periods[1].outstanding)).toBe('500.00')
    expect(s(r.balance)).toBe('500.00')
    expect(r.paidThrough!.toISOString().slice(0, 10)).toBe('2026-02-01')
    expect(s(r.nextPayment!.amount)).toBe('500.00')
  })

  it('Ghana-style advance: a year paid upfront means paid through the end, credit shown', () => {
    const r = computeRentSchedule(lease(), D(12000), day('2026-02-15'))
    expect(r.periods.every((p) => p.status === 'PAID')).toBe(true)
    expect(r.paidThrough!.toISOString().slice(0, 10)).toBe('2027-01-01')
    expect(s(r.balance)).toBe('-10000.00') // 2 months charged so far, 10 months in credit
    expect(s(r.overdue)).toBe('0.00')
    expect(r.nextPayment).toBeNull()
  })

  it('overpaying the whole lease is reported as credit beyond the lease', () => {
    const r = computeRentSchedule(lease(), D(12500), day('2026-02-15'))
    expect(s(r.creditBeyondLease)).toBe('500.00')
  })

  it('decimal amounts add up exactly (no floating point drift)', () => {
    const r = computeRentSchedule(lease({ rentAmount: D('333.33') }), D('999.99'), day('2026-03-02'))
    expect(r.periods.slice(0, 3).every((p) => p.status === 'PAID')).toBe(true)
    expect(s(r.balance)).toBe('0.00')
    expect(r.balance.isZero()).toBe(true)
  })
})

describe('addMonthsUTC', () => {
  it.each([
    ['2026-01-31T00:00:00.000Z', 1, '2026-02-28T00:00:00.000Z'],
    ['2028-01-31T00:00:00.000Z', 1, '2028-02-29T00:00:00.000Z'], // leap year
    ['2026-01-31T23:30:00.000Z', 1, '2026-02-28T23:30:00.000Z'], // late-evening times keep their day
    ['2026-11-30T00:00:00.000Z', 3, '2027-02-28T00:00:00.000Z'], // crosses a year
    ['2026-03-15T08:00:00.000Z', 12, '2027-03-15T08:00:00.000Z'],
  ])('%s + %i months = %s', (from, n, expected) => {
    expect(addMonthsUTC(new Date(from), n).toISOString()).toBe(expected)
  })
})
