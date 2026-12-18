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
      advanceMonths: 0,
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

describe('POST /payments/:id/cancel', () => {
  const cancel = (id: string, token = staff.token, reason = 'Typed the wrong amount') =>
    request(app).post(`/api/v1/payments/${id}/cancel`).set(auth(token)).send({ reason })
  const paid = async () =>
    (await request(app).get(`/api/v1/leases/${leaseId}/balance`).set(auth(staff.token)).expect(200))
      .body.paid as string

  it('keeps the payment with its reason, stops counting it and tells the tenant', async () => {
    const before = await paid()
    const transactionRef = ref()
    const body = { leaseId, amount: 900, method: 'MOBILE_MONEY', transactionRef }
    const made = await record(staff.token, body).expect(201)
    expect(await paid()).not.toBe(before)

    const res = await cancel(made.body.id).expect(200)
    expect(res.body).toMatchObject({
      paymentStatus: 'CANCELED',
      cancelReason: 'Typed the wrong amount',
      amount: '900',
    })
    expect(res.body.canceledAt).toBeTruthy()
    expect(await paid()).toBe(before)

    const note = await prisma.notification.findFirstOrThrow({
      where: { userId: tenant.user.id, kind: 'PAYMENT_CANCELED', dedupeKey: { contains: made.body.id } },
    })
    expect(note.body).toContain('Typed the wrong amount')
    const log = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'payment.canceled', targetId: made.body.id },
    })
    expect(log.meta).toMatchObject({ transactionRef })

    // No receipt for it any more, and the real payment can use the same reference
    await request(app)
      .get(`/api/v1/payments/${made.body.id}/receipt`)
      .set(auth(tenant.token))
      .expect(409)
    const again = await record(staff.token, { ...body, amount: 90 }).expect(201)
    expect(again.body.id).not.toBe(made.body.id)
  })

  it('happens once, even when tapped twice', async () => {
    const { body } = await record(staff.token, { leaseId, amount: 5, method: 'CASH' }).expect(201)
    const results = await Promise.all([cancel(body.id), cancel(body.id)])
    expect(results.map((r) => r.status).sort()).toEqual([200, 409])
    expect(
      await prisma.notification.count({
        where: { kind: 'PAYMENT_CANCELED', dedupeKey: { contains: body.id } },
      }),
    ).toBe(1)
  })

  it('needs a reason, and only the managing landlord may do it', async () => {
    const { body } = await record(staff.token, { leaseId, amount: 5, method: 'CASH' }).expect(201)
    await cancel(body.id, staff.token, '  ').expect(400)
    await cancel(body.id, otherStaff.token).expect(404)
    await cancel(body.id, tenant.token).expect(403)
    const p = await prisma.payment.findUniqueOrThrow({ where: { id: body.id } })
    expect(p.paymentStatus).toBe('COMPLETED')
  })

  it('refuses money that was paid online', async () => {
    const online = await prisma.payment.create({
      data: {
        leaseId,
        amount: 100,
        type: 'RENT',
        dueDate: new Date(),
        paymentStatus: 'COMPLETED',
        transactionRef: `sl_${faker.string.uuid()}`,
      },
    })
    const res = await cancel(online.id).expect(409)
    expect(res.body.error).toMatch(/paid online/)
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

  it('pages through payments made on the same day without repeats or gaps', async () => {
    const paidAt = '2026-03-01'
    for (let i = 0; i < 5; i++) {
      await record(staff.token, { leaseId, amount: 10 + i, method: 'CASH', paidAt }).expect(201)
    }
    const seen: number[] = []
    for (const page of [1, 2, 3]) {
      const res = await request(app)
        .get(`/api/v1/payments?from=${paidAt}&to=${paidAt}&limit=2&page=${page}`)
        .set(auth(staff.token))
        .expect(200)
      seen.push(...res.body.data.map((p: { amount: string }) => Number(p.amount)))
      expect(res.body.data[0].lease.unit.complex.name).toBeTruthy()
    }
    expect(seen).toEqual([14, 13, 12, 11, 10]) // newest record first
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
