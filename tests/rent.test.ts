import request from 'supertest'
import { faker } from '@faker-js/faker'
import { app } from '../src/configs/server'
import { prisma } from '../src/configs/prisma'
import { addMonthsUTC } from '../src/util/rent-schedule'
import {
  addTenantContact,
  auth,
  cleanupByPrefix,
  createComplexWithUnit,
  createUserAndLogin,
} from './helpers'

const prefix = `rent_testrun_${faker.string.alphanumeric(6).toLowerCase()}`
type Session = Awaited<ReturnType<typeof createUserAndLogin>>
let staff: Session, otherStaff: Session, tenant: Session, otherTenant: Session

const DAY = 86_400_000
const now = () => new Date()
/** A lease that started 2 months + `extraDays` ago, so 3 monthly periods have come due. */
const startedMonthsAgo = (months: number, extraDays: number) =>
  new Date(addMonthsUTC(now(), -months).getTime() - extraDays * DAY)

async function lease(
  owner: Session,
  opts: { startedAt: Date; months?: number; rentFrequency?: string; rent?: number },
) {
  const { unit } = await createComplexWithUnit(owner.token, { rentAmount: opts.rent ?? 1000 })
  const res = await request(app)
    .post('/api/v1/leases')
    .set(auth(owner.token))
    .send({
      unitId: unit.id,
      tenantId: tenant.user.tenant!.id,
      startedAt: opts.startedAt.toISOString(),
      endsAt: addMonthsUTC(opts.startedAt, opts.months ?? 12).toISOString(),
      advanceMonths: 0,
      noticePeriod: 30,
      ...(opts.rentFrequency && { rentFrequency: opts.rentFrequency }),
    })
  if (res.status !== 201) throw new Error(res.text)
  return res.body as { id: string; rentFrequency: string; endsAt: string }
}

const balance = (token: string, leaseId: string) =>
  request(app).get(`/api/v1/leases/${leaseId}/balance`).set(auth(token))

const pay = (leaseId: string, amount: number, type = 'RENT') =>
  request(app)
    .post('/api/v1/payments')
    .set(auth(staff.token))
    .send({ leaseId, amount, type, method: 'CASH' })
    .expect(201)

beforeAll(async () => {
  staff = await createUserAndLogin(prefix, 'staff')
  otherStaff = await createUserAndLogin(prefix, 'staff', '2')
  tenant = await createUserAndLogin(prefix, 'tenant')
  otherTenant = await createUserAndLogin(prefix, 'tenant', '2')
  await addTenantContact(staff.token, tenant)
  await addTenantContact(otherStaff.token, tenant)
})

afterAll(async () => {
  await cleanupByPrefix(prefix)
  await prisma.$disconnect()
})

describe('GET /leases/:leaseId/balance', () => {
  it('2 periods overdue + 1 within grace, nothing paid', async () => {
    const l = await lease(staff, { startedAt: startedMonthsAgo(2, 2) })
    const res = await balance(staff.token, l.id).expect(200)

    expect(res.body).toMatchObject({
      rentFrequency: 'MONTHLY',
      currency: 'GHS',
      rentAmount: '1000.00',
      graceDays: 5,
      chargedToDate: '3000.00',
      paid: '0.00',
      balance: '3000.00',
      dueNow: '3000.00',
      overdue: '2000.00',
      paidThrough: null,
    })
    expect(res.body.periods).toHaveLength(12)
    expect(res.body.periods.slice(0, 4).map((p: { status: string }) => p.status)).toEqual([
      'OVERDUE',
      'OVERDUE',
      'DUE',
      'UPCOMING',
    ])
  })

  it('payments reduce the balance oldest-first; only completed RENT counts', async () => {
    const l = await lease(staff, { startedAt: startedMonthsAgo(2, 2) })
    await pay(l.id, 1500)
    await pay(l.id, 5000, 'DEPOSIT') // not rent
    // An unfinished online checkout is not money received
    await prisma.payment.create({
      data: {
        leaseId: l.id,
        amount: 9999,
        type: 'RENT',
        dueDate: now(),
        paidAt: null,
        paymentStatus: 'PENDING',
      },
    })

    const res = await balance(tenant.token, l.id).expect(200)
    expect(res.body).toMatchObject({
      paid: '1500.00',
      balance: '1500.00',
      overdue: '500.00',
      dueNow: '1500.00',
    })
    expect(res.body.periods[0].status).toBe('PAID')
    expect(res.body.periods[1]).toMatchObject({ status: 'OVERDUE', paid: '500.00', outstanding: '500.00' })
    expect(res.body.nextPayment.amount).toBe('500.00')
  })

  it('a year paid in advance: credit balance, paid through lease end', async () => {
    const l = await lease(staff, { startedAt: startedMonthsAgo(1, 3) })
    await pay(l.id, 12000)
    const res = await balance(staff.token, l.id).expect(200)
    expect(res.body.balance).toBe('-10000.00')
    expect(res.body.overdue).toBe('0.00')
    expect(res.body.nextPayment).toBeNull()
    expect(res.body.paidThrough).toBe(l.endsAt)
  })

  it('access: managing staff and the tenant only; bad id is 400', async () => {
    const l = await lease(staff, { startedAt: startedMonthsAgo(0, 1) })
    await balance(otherTenant.token, l.id).expect(404)
    await balance(otherStaff.token, l.id).expect(404)
    await balance(staff.token, 'not-a-uuid').expect(400)
  })
})

describe('rent frequency', () => {
  it('a quarterly lease has 4 periods a year; renewal keeps the frequency', async () => {
    const l = await lease(staff, { startedAt: startedMonthsAgo(0, 1), rentFrequency: 'QUARTERLY' })
    expect(l.rentFrequency).toBe('QUARTERLY')

    const res = await balance(staff.token, l.id).expect(200)
    expect(res.body.periods).toHaveLength(4)
    expect(res.body.chargedToDate).toBe('1000.00')

    const renewed = await request(app)
      .post(`/api/v1/leases/${l.id}/renew`)
      .set(auth(staff.token))
      .send({ newEndsAt: addMonthsUTC(now(), 30).toISOString(), advanceMonths: 0 })
      .expect(200)
    expect(renewed.body.rentFrequency).toBe('QUARTERLY')
  })

  it('rejects an unknown frequency', async () => {
    const { unit } = await createComplexWithUnit(staff.token)
    await request(app)
      .post('/api/v1/leases')
      .set(auth(staff.token))
      .send({
        unitId: unit.id,
        tenantId: tenant.user.tenant!.id,
        startedAt: now().toISOString(),
        endsAt: addMonthsUTC(now(), 12).toISOString(),
        advanceMonths: 0,
        noticePeriod: 30,
        rentFrequency: 'WEEKLY',
      })
      .expect(400)
  })
})

describe('terminated leases', () => {
  it('stop charging at termination but keep their arrears visible', async () => {
    const l = await lease(staff, { startedAt: startedMonthsAgo(2, 10) })
    await request(app).put(`/api/v1/leases/${l.id}/terminate`).set(auth(staff.token)).expect(200)

    const res = await balance(staff.token, l.id).expect(200)
    expect(res.body.status).toBe('TERMINATED')
    expect(res.body.periods).toHaveLength(3) // nothing after today's termination
    expect(res.body.overdue).toBe('3000.00')
  })

  it('keep what is owed on the arrears list, as renewed leases do, until it is paid', async () => {
    const ended = await lease(staff, { startedAt: startedMonthsAgo(2, 10) })
    await request(app).put(`/api/v1/leases/${ended.id}/terminate`).set(auth(staff.token)).expect(200)
    const old = await lease(staff, { startedAt: startedMonthsAgo(2, 10) })
    const renewed = await request(app)
      .post(`/api/v1/leases/${old.id}/renew`)
      .set(auth(staff.token))
      .send({ newEndsAt: addMonthsUTC(now(), 24).toISOString(), advanceMonths: 0 })
      .expect(200)

    const arrears = async () =>
      (await request(app).get('/api/v1/leases/arrears').set(auth(staff.token)).expect(200)).body
        .data as { leaseId: string; leaseStatus: string; overdue: string }[]
    const rows = await arrears()
    expect(rows.find((r) => r.leaseId === ended.id)).toMatchObject({
      leaseStatus: 'TERMINATED',
      overdue: '3000.00',
    })
    expect(rows.find((r) => r.leaseId === old.id)).toMatchObject({
      leaseStatus: 'RENEWED',
      overdue: '3000.00',
    })
    // Owed once: the new lease hasn't started, so it adds nothing
    expect(rows.find((r) => r.leaseId === renewed.body.id)).toBeUndefined()

    await pay(ended.id, 3000)
    await pay(old.id, 3000)
    const ids = (await arrears()).map((r) => r.leaseId)
    expect(ids).not.toContain(ended.id)
    expect(ids).not.toContain(old.id)
  })
})

describe('GET /leases/arrears', () => {
  it("lists my overdue leases worst first, excluding paid-up and other landlords' leases", async () => {
    const worst = await lease(staff, { startedAt: startedMonthsAgo(3, 10), rent: 2000 })
    const mild = await lease(staff, { startedAt: startedMonthsAgo(1, 10), rent: 500 })
    const paidUp = await lease(staff, { startedAt: startedMonthsAgo(1, 10), rent: 800 })
    await pay(paidUp.id, 1600)
    const theirs = await lease(otherStaff, { startedAt: startedMonthsAgo(3, 10) })

    const res = await request(app).get('/api/v1/leases/arrears').set(auth(staff.token)).expect(200)
    const ids = res.body.data.map((r: { leaseId: string }) => r.leaseId)

    expect(ids).toContain(worst.id)
    expect(ids).toContain(mild.id)
    expect(ids).not.toContain(paidUp.id)
    expect(ids).not.toContain(theirs.id)
    expect(ids.indexOf(worst.id)).toBeLessThan(ids.indexOf(mild.id))

    const w = res.body.data.find((r: { leaseId: string }) => r.leaseId === worst.id)
    expect(w).toMatchObject({ overdue: '8000.00', overduePeriods: 4, currency: 'GHS' })
    expect(w.tenant.id).toBe(tenant.user.tenant!.id)
    expect(w.unit.label).toBe('A1')

    // Totals add up across the list
    const sum = res.body.data.reduce((acc: number, r: { overdue: string }) => acc + Number(r.overdue) * 100, 0)
    expect(Number(res.body.total.overdue) * 100).toBe(sum)
    expect(res.body.total.leases).toBe(res.body.data.length)
  })

  it('shows on the staff dashboard summary', async () => {
    const list = await request(app).get('/api/v1/leases/arrears').set(auth(staff.token)).expect(200)
    const summary = await request(app).get('/api/v1/staff/summary').set(auth(staff.token)).expect(200)
    expect(summary.body.leasesInArrears).toBe(list.body.total.leases)
    expect(summary.body.totalArrears).toBe(list.body.total.overdue)
    expect(summary.body.leasesInArrears).toBeGreaterThan(0)
  })

  it('is staff only', async () => {
    await request(app).get('/api/v1/leases/arrears').set(auth(tenant.token)).expect(403)
  })
})
