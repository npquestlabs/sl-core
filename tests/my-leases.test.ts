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

const prefix = `myleases_testrun_${faker.string.alphanumeric(6).toLowerCase()}`

let landlord: Awaited<ReturnType<typeof createUserAndLogin>>
let otherLandlord: Awaited<ReturnType<typeof createUserAndLogin>>
let tenant: Awaited<ReturnType<typeof createUserAndLogin>>
let otherTenant: Awaited<ReturnType<typeof createUserAndLogin>>

// The tenant's leases, built once in beforeAll
let current: { id: string; unitId: string }
let ended: { id: string; unitId: string }
let elsewhere: { id: string }

const createLease = async (
  token: string,
  unitId: string,
  tenantId: string,
  from: number,
  to: number,
) => {
  const res = await request(app)
    .post('/api/v1/leases')
    .set(auth(token))
    .send({
      unitId,
      tenantId,
      startedAt: daysFromNow(from),
      endsAt: daysFromNow(to),
      advanceMonths: 0,
      noticePeriod: 30,
    })
  expect(res.status).toBe(201)
  return res.body
}

const mine = (token: string, query = '') =>
  request(app).get(`/api/v1/leases/mine${query}`).set(auth(token))

beforeAll(async () => {
  landlord = await createUserAndLogin(prefix, 'staff')
  otherLandlord = await createUserAndLogin(prefix, 'staff', '2')
  tenant = await createUserAndLogin(prefix, 'tenant')
  otherTenant = await createUserAndLogin(prefix, 'tenant', '2')
  await addTenantContact(landlord.token, tenant)
  await addTenantContact(landlord.token, otherTenant)
  await addTenantContact(otherLandlord.token, tenant)
  const tenantId = tenant.user.tenant!.id

  // Ended early: created first so "newest first" alone would put it on top
  const a = await createComplexWithUnit(landlord.token)
  ended = await createLease(landlord.token, a.unit.id, tenantId, -60, 300)
  await request(app)
    .put(`/api/v1/leases/${ended.id}/terminate`)
    .set(auth(landlord.token))
    .expect(200)

  // Current home: started 10 days ago, so the first month's rent is overdue
  const b = await createComplexWithUnit(landlord.token)
  current = await createLease(landlord.token, b.unit.id, tenantId, -10, 355)

  // A second landlord rents to the same person (one identity across landlords)
  const c = await createComplexWithUnit(otherLandlord.token)
  elsewhere = await createLease(
    otherLandlord.token,
    c.unit.id,
    tenantId,
    30,
    395,
  )

  // Someone else's lease with the first landlord: must never show up
  const d = await createComplexWithUnit(landlord.token)
  await createLease(
    landlord.token,
    d.unit.id,
    otherTenant.user.tenant!.id,
    0,
    365,
  )
})

afterAll(async () => {
  await cleanupByPrefix(prefix)
  await prisma.$disconnect()
})

describe('GET /leases/mine', () => {
  it('lists only my leases, across landlords, current first and history last', async () => {
    const res = await mine(tenant.token).expect(200)
    const ids = res.body.map((l: { id: string }) => l.id)
    expect(ids).toEqual([current.id, elsewhere.id, ended.id])
    expect(res.body.map((l: { status: string }) => l.status)).toEqual([
      'ACTIVE',
      'ACTIVE',
      'TERMINATED',
    ])
  })

  it('shows where the lease is and how to reach the landlord, nothing more', async () => {
    const [lease] = (await mine(tenant.token).expect(200)).body
    expect(lease.unit).toMatchObject({ id: current.unitId, label: 'A1' })
    expect(lease.unit.complex).toEqual(
      expect.objectContaining({
        id: expect.any(String),
        name: expect.any(String),
      }),
    )
    expect(Object.keys(lease.landlord).sort()).toEqual([
      'email',
      'firstName',
      'lastName',
      'phone',
    ])
    expect(lease.landlord.email).toBe(landlord.user.email)
    expect(lease.staffId).toBeUndefined()
    expect(JSON.stringify(lease)).not.toMatch(/password/i)
  })

  it('says what I owe next, and updates when I pay', async () => {
    let [lease] = (await mine(tenant.token).expect(200)).body
    expect(lease.rent).toMatchObject({
      currency: 'GHS',
      dueNow: '1500.00',
      overdue: '1500.00', // due 10 days ago, past the 5-day grace
      nextPayment: { amount: '1500.00' },
    })
    expect(new Date(lease.rent.nextPayment.dueDate).getTime()).toBe(
      new Date(lease.startedAt).getTime(),
    )

    await request(app)
      .post('/api/v1/payments')
      .set(auth(landlord.token))
      .send({ leaseId: current.id, amount: 1500, method: 'CASH' })
      .expect(201)
    ;[lease] = (await mine(tenant.token).expect(200)).body
    expect(lease.rent).toMatchObject({ dueNow: '0.00', overdue: '0.00' })
    expect(new Date(lease.rent.nextPayment.dueDate).getTime()).toBeGreaterThan(
      Date.now(),
    )
  })

  it('can leave out the rent my own tenants pay me', async () => {
    const payments = async (token: string, query: string) =>
      (
        await request(app)
          .get(`/api/v1/payments${query}`)
          .set(auth(token))
          .expect(200)
      ).body.meta.total
    expect(await payments(landlord.token, '')).toBeGreaterThan(0)
    expect(await payments(landlord.token, '?mine=true')).toBe(0)
    expect(await payments(tenant.token, '?mine=true')).toBe(
      await payments(tenant.token, ''),
    )
  })

  it('filters by status', async () => {
    const res = await mine(tenant.token, '?status=TERMINATED').expect(200)
    expect(res.body.map((l: { id: string }) => l.id)).toEqual([ended.id])
    expect(res.body[0].terminatedAt).toEqual(expect.any(String))
    await mine(tenant.token, '?status=NOPE').expect(400)
  })

  it('is for tenants only', async () => {
    await mine(landlord.token).expect(403)
    await request(app).get('/api/v1/leases/mine').expect(401)
  })

  it('returns an empty list for a tenant with no leases', async () => {
    const loner = await createUserAndLogin(prefix, 'tenant', '3')
    expect((await mine(loner.token).expect(200)).body).toEqual([])
  })
})

describe('Terminated leases are kept, not deleted', () => {
  it('can still be opened by the tenant and the landlord', async () => {
    for (const token of [tenant.token, landlord.token]) {
      const res = await request(app)
        .get(`/api/v1/leases/${ended.id}`)
        .set(auth(token))
        .expect(200)
      expect(res.body.status).toBe('TERMINATED')
      expect(res.body.terminatedAt).toEqual(expect.any(String))
    }
  })

  it("stay in the landlord's lease list", async () => {
    const res = await request(app)
      .get('/api/v1/leases')
      .set(auth(landlord.token))
      .expect(200)
    expect(res.body.map((l: { id: string }) => l.id)).toContain(ended.id)
  })

  it("don't block re-letting the unit", async () => {
    await createLease(
      landlord.token,
      ended.unitId,
      otherTenant.user.tenant!.id,
      1,
      200,
    )
  })
})
