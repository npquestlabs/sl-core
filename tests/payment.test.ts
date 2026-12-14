import request from 'supertest'
import { faker } from '@faker-js/faker'
import { app } from '../src/configs/server'
import { prisma } from '../src/configs/prisma'
import {
  auth,
  cleanupByPrefix,
  createComplexWithUnit,
  createUserAndLogin,
  daysFromNow,
  addTenantContact,
} from './helpers'

const prefix = `pay_testrun_${faker.string.alphanumeric(6).toLowerCase()}`

type Session = Awaited<ReturnType<typeof createUserAndLogin>>
let staff: Session, otherStaff: Session, tenant: Session, otherTenant: Session
let leaseId: string
let otherLeaseId: string

const ref = () => `MOMO-${faker.string.alphanumeric(12).toUpperCase()}`

async function setupLease(owner: Session, leaseTenant: Session) {
  await addTenantContact(owner.token, leaseTenant)
  const { unit } = await createComplexWithUnit(owner.token)
  const res = await request(app)
    .post('/api/v1/leases')
    .set(auth(owner.token))
    .send({
      unitId: unit.id,
      tenantId: leaseTenant.user.tenant!.id,
      startedAt: daysFromNow(0),
      endsAt: daysFromNow(365),
      advanceSeconds: 0,
      noticePeriod: 30,
    })
  if (res.status !== 201) throw new Error(res.text)
  return res.body.id as string
}

beforeAll(async () => {
  staff = await createUserAndLogin(prefix, 'staff')
  otherStaff = await createUserAndLogin(prefix, 'staff', '2')
  tenant = await createUserAndLogin(prefix, 'tenant')
  otherTenant = await createUserAndLogin(prefix, 'tenant', '2')
  leaseId = await setupLease(staff, tenant)
  otherLeaseId = await setupLease(otherStaff, otherTenant)
})

afterAll(async () => {
  await cleanupByPrefix(prefix)
  await prisma.$disconnect()
})

const record = (token: string, body: Record<string, unknown>) =>
  request(app).post('/api/v1/payments').set(auth(token)).send(body)

describe('POST /payments', () => {
  it('records a payment with exact decimal amount and lease currency', async () => {
    const res = await record(staff.token, {
      leaseId,
      amount: 1500.5,
      method: 'MOBILE_MONEY',
      transactionRef: ref(),
    }).expect(201)

    expect(res.body.amount).toBe('1500.5')
    expect(res.body.currency).toBe('GHS')
    expect(res.body.type).toBe('RENT')
    expect(res.body.paymentStatus).toBe('COMPLETED')
    expect(res.body.lease.tenant.id).toBe(tenant.user.tenant!.id)
  })

  it('works without a transaction reference (e.g. cash)', async () => {
    await record(staff.token, { leaseId, amount: 200, method: 'CASH' }).expect(201)
    await record(staff.token, { leaseId, amount: 200, method: 'CASH' }).expect(201)
  })

  it.each([
    [{ amount: -5 }, 'negative amount'],
    [{ amount: 0 }, 'zero amount'],
    [{ amount: 10.123 }, 'more than 2 decimals'],
    [{ amount: '100' }, 'amount as string'],
    [{ method: 'BITCOIN' }, 'unknown method'],
    [{ leaseId: 'nope' }, 'invalid lease id'],
  ] as [Record<string, unknown>, string][])('rejects %j (%s) with 400', async (override) => {
    await record(staff.token, {
      leaseId,
      amount: 100,
      method: 'CASH',
      ...override,
    }).expect(400)
  })

  it("returns 404 for a lease in someone else's complex", async () => {
    await record(staff.token, {
      leaseId: otherLeaseId,
      amount: 100,
      method: 'CASH',
    }).expect(404)
  })

  it('forbids tenants from recording payments', async () => {
    await record(tenant.token, { leaseId, amount: 100, method: 'CASH' }).expect(403)
  })
})

describe('Idempotency', () => {
  it('replaying the same request returns the original payment (200), not a duplicate', async () => {
    const body = { leaseId, amount: 750, method: 'MOBILE_MONEY', transactionRef: ref() }

    const first = await record(staff.token, body).expect(201)
    const second = await record(staff.token, body).expect(200)

    expect(second.body.id).toBe(first.body.id)
    expect(
      await prisma.payment.count({ where: { transactionRef: body.transactionRef } }),
    ).toBe(1)
  })

  it('5 identical requests at the same instant create exactly one payment', async () => {
    const body = { leaseId, amount: 999, method: 'MOBILE_MONEY', transactionRef: ref() }

    const results = await Promise.all(
      Array.from({ length: 5 }, () => record(staff.token, body)),
    )

    const statuses = results.map((r) => r.status).sort()
    expect(statuses.filter((s) => s === 201)).toHaveLength(1)
    expect(statuses.filter((s) => s === 200)).toHaveLength(4)
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1)
    expect(
      await prisma.payment.count({ where: { transactionRef: body.transactionRef } }),
    ).toBe(1)
  })

  it('reusing a reference on a different lease is a 409 conflict', async () => {
    const transactionRef = ref()
    await record(staff.token, {
      leaseId,
      amount: 100,
      method: 'MOBILE_MONEY',
      transactionRef,
    }).expect(201)

    const secondLease = await setupLease(staff, otherTenant)
    await record(staff.token, {
      leaseId: secondLease,
      amount: 100,
      method: 'MOBILE_MONEY',
      transactionRef,
    }).expect(409)
  })
})

describe('GET /payments', () => {
  it('staff see payments for their complexes only', async () => {
    const theirs = await record(otherStaff.token, {
      leaseId: otherLeaseId,
      amount: 300,
      method: 'CASH',
    }).expect(201)

    const res = await request(app)
      .get('/api/v1/payments')
      .set(auth(staff.token))
      .expect(200)

    expect(res.body.meta.total).toBeGreaterThan(0)
    const ids = res.body.data.map((p: { id: string }) => p.id)
    expect(ids).not.toContain(theirs.body.id)
    for (const p of res.body.data) expect(p.lease.id).toBe(leaseId)
  })

  it('tenants see only their own payments', async () => {
    const mine = await request(app).get('/api/v1/payments').set(auth(tenant.token)).expect(200)
    expect(mine.body.data.length).toBeGreaterThan(0)
    for (const p of mine.body.data) expect(p.lease.tenant.id).toBe(tenant.user.tenant!.id)

    const theirs = await request(app)
      .get('/api/v1/payments')
      .set(auth(otherTenant.token))
      .expect(200)
    for (const p of theirs.body.data) expect(p.lease.tenant.id).toBe(otherTenant.user.tenant!.id)
  })

  it('paginates and filters', async () => {
    const page = await request(app)
      .get('/api/v1/payments?limit=2&page=1')
      .set(auth(staff.token))
      .expect(200)
    expect(page.body.data.length).toBeLessThanOrEqual(2)
    expect(page.body.meta.limit).toBe(2)

    const filtered = await request(app)
      .get(`/api/v1/payments?leaseId=${leaseId}&status=COMPLETED&type=RENT`)
      .set(auth(staff.token))
      .expect(200)
    expect(filtered.body.meta.total).toBeGreaterThan(0)

    const future = await request(app)
      .get(`/api/v1/payments?from=${daysFromNow(30)}`)
      .set(auth(staff.token))
      .expect(200)
    expect(future.body.meta.total).toBe(0)

    await request(app)
      .get('/api/v1/payments?status=NOT_A_STATUS')
      .set(auth(staff.token))
      .expect(400)
  })

  it('GET /payments/:id respects access rules', async () => {
    const created = await record(staff.token, { leaseId, amount: 120, method: 'CASH' }).expect(201)
    const url = `/api/v1/payments/${created.body.id}`

    await request(app).get(url).set(auth(staff.token)).expect(200)
    await request(app).get(url).set(auth(tenant.token)).expect(200)
    await request(app).get(url).set(auth(otherStaff.token)).expect(404)
    await request(app).get(url).set(auth(otherTenant.token)).expect(404)
    await request(app).get('/api/v1/payments/not-a-uuid').set(auth(staff.token)).expect(400)
  })
})
