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

const prefix = `lease_testrun_${faker.string.alphanumeric(6).toLowerCase()}`

let staff: Awaited<ReturnType<typeof createUserAndLogin>>
let otherStaff: Awaited<ReturnType<typeof createUserAndLogin>>
let tenant: Awaited<ReturnType<typeof createUserAndLogin>>
let otherTenant: Awaited<ReturnType<typeof createUserAndLogin>>

beforeAll(async () => {
  staff = await createUserAndLogin(prefix, 'staff')
  otherStaff = await createUserAndLogin(prefix, 'staff', '2')
  tenant = await createUserAndLogin(prefix, 'tenant')
  otherTenant = await createUserAndLogin(prefix, 'tenant', '2')
  await addTenantContact(staff.token, tenant)
  await addTenantContact(staff.token, otherTenant)
})

afterAll(async () => {
  await cleanupByPrefix(prefix)
  await prisma.$disconnect()
})

const leaseBody = (unitId: string, tenantId: string, from = 0, to = 365) => ({
  unitId,
  tenantId,
  startedAt: daysFromNow(from),
  endsAt: daysFromNow(to),
  advanceSeconds: 0,
  noticePeriod: 30,
})

const createLease = async (unitId: string, from = 0, to = 365) => {
  const res = await request(app)
    .post('/api/v1/leases')
    .set(auth(staff.token))
    .send(leaseBody(unitId, tenant.user.tenant!.id, from, to))
  expect(res.status).toBe(201)
  return res.body
}

describe('POST /leases', () => {
  it('creates a lease using the unit rent and never leaks password hashes', async () => {
    const { unit } = await createComplexWithUnit(staff.token)
    const lease = await createLease(unit.id)

    expect(lease.status).toBe('ACTIVE')
    expect(Number(lease.rentAmount)).toBe(1500)
    expect(lease.staffId).toBe(staff.user.staff!.id)
    expect(lease.tenant.user.password).toBeUndefined()
    expect(lease.staff.user.password).toBeUndefined()
  })

  it('rejects invalid input with 400', async () => {
    await request(app)
      .post('/api/v1/leases')
      .set(auth(staff.token))
      .send({ unitId: 'not-a-uuid' })
      .expect(400)
  })

  it('rejects an end date before the start date', async () => {
    const { unit } = await createComplexWithUnit(staff.token)
    await request(app)
      .post('/api/v1/leases')
      .set(auth(staff.token))
      .send(leaseBody(unit.id, tenant.user.tenant!.id, 10, 5))
      .expect(400)
  })

  it('forbids tenants from creating leases', async () => {
    const { unit } = await createComplexWithUnit(staff.token)
    await request(app)
      .post('/api/v1/leases')
      .set(auth(tenant.token))
      .send(leaseBody(unit.id, tenant.user.tenant!.id))
      .expect(403)
  })

  it("returns 404 for a unit in someone else's complex", async () => {
    const { unit } = await createComplexWithUnit(otherStaff.token)
    await request(app)
      .post('/api/v1/leases')
      .set(auth(staff.token))
      .send(leaseBody(unit.id, tenant.user.tenant!.id))
      .expect(404)
  })

  it('returns 400 when the unit has no rent set', async () => {
    const { unit } = await createComplexWithUnit(staff.token, { rentAmount: undefined })
    await request(app)
      .post('/api/v1/leases')
      .set(auth(staff.token))
      .send(leaseBody(unit.id, tenant.user.tenant!.id))
      .expect(400)
  })

  it('returns 409 for an overlapping lease on the same unit', async () => {
    const { unit } = await createComplexWithUnit(staff.token)
    await createLease(unit.id, 0, 365)
    await request(app)
      .post('/api/v1/leases')
      .set(auth(staff.token))
      .send(leaseBody(unit.id, otherTenant.user.tenant!.id, 100, 200))
      .expect(409)
  })
})

describe('GET /leases and /leases/:leaseId', () => {
  it('lists only leases in complexes the staff manages', async () => {
    const { unit } = await createComplexWithUnit(staff.token)
    const lease = await createLease(unit.id)

    const mine = await request(app).get('/api/v1/leases').set(auth(staff.token)).expect(200)
    expect(mine.body.map((l: { id: string }) => l.id)).toContain(lease.id)

    const theirs = await request(app)
      .get('/api/v1/leases')
      .set(auth(otherStaff.token))
      .expect(200)
    expect(theirs.body.map((l: { id: string }) => l.id)).not.toContain(lease.id)
  })

  it('lets the managing staff and the leased tenant view it, and nobody else', async () => {
    const { unit } = await createComplexWithUnit(staff.token)
    const lease = await createLease(unit.id)
    const url = `/api/v1/leases/${lease.id}`

    await request(app).get(url).set(auth(staff.token)).expect(200)
    const asTenant = await request(app).get(url).set(auth(tenant.token)).expect(200)
    expect(asTenant.body.tenant.user.password).toBeUndefined()

    await request(app).get(url).set(auth(otherTenant.token)).expect(404)
    await request(app).get(url).set(auth(otherStaff.token)).expect(404)
  })
})

describe('Renew and terminate', () => {
  it('renews an active lease into a linked new lease', async () => {
    const { unit } = await createComplexWithUnit(staff.token)
    const lease = await createLease(unit.id, 0, 365)

    const renewed = await request(app)
      .post(`/api/v1/leases/${lease.id}/renew`)
      .set(auth(staff.token))
      .send({ newEndsAt: daysFromNow(730), advanceSeconds: 0 })
      .expect(200)

    expect(renewed.body.parentLeaseId).toBe(lease.id)
    expect(renewed.body.status).toBe('ACTIVE')
    const old = await prisma.lease.findUnique({ where: { id: lease.id } })
    expect(old!.status).toBe('RENEWED')

    // A RENEWED lease cannot be renewed again
    await request(app)
      .post(`/api/v1/leases/${lease.id}/renew`)
      .set(auth(staff.token))
      .send({ newEndsAt: daysFromNow(900), advanceSeconds: 0 })
      .expect(400)
  })

  it('rejects a renewal that does not extend the lease', async () => {
    const { unit } = await createComplexWithUnit(staff.token)
    const lease = await createLease(unit.id, 0, 365)
    await request(app)
      .post(`/api/v1/leases/${lease.id}/renew`)
      .set(auth(staff.token))
      .send({ newEndsAt: daysFromNow(100), advanceSeconds: 0 })
      .expect(400)
  })

  it('terminates a lease once, and only for managing staff', async () => {
    const { unit } = await createComplexWithUnit(staff.token)
    const lease = await createLease(unit.id)
    const url = `/api/v1/leases/${lease.id}/terminate`

    await request(app).put(url).set(auth(otherStaff.token)).expect(404)
    await request(app).put(url).set(auth(tenant.token)).expect(403)

    const res = await request(app).put(url).set(auth(staff.token)).expect(200)
    expect(res.body.status).toBe('TERMINATED')
    await request(app).put(url).set(auth(staff.token)).expect(400)
  })
})

describe('Maintenance requests', () => {
  it('lets a tenant with an active lease report an issue, visible to staff', async () => {
    const { unit } = await createComplexWithUnit(staff.token)
    await createLease(unit.id)

    const created = await request(app)
      .post(`/api/v1/maintenance/units/${unit.id}`)
      .set(auth(tenant.token))
      .send({ description: 'The kitchen sink is leaking' })
      .expect(201)
    expect(created.body.status).toBe('PENDING')

    const list = await request(app)
      .get(`/api/v1/maintenance/units/${unit.id}`)
      .set(auth(staff.token))
      .expect(200)
    expect(JSON.stringify(list.body)).toContain(created.body.id)
  })

  it('blocks tenants who do not lease the unit', async () => {
    const { unit } = await createComplexWithUnit(staff.token)
    await createLease(unit.id)
    await request(app)
      .post(`/api/v1/maintenance/units/${unit.id}`)
      .set(auth(otherTenant.token))
      .send({ description: 'I do not live here at all' })
      .expect(404)
  })

  it('validates the description', async () => {
    const { unit } = await createComplexWithUnit(staff.token)
    await request(app)
      .post(`/api/v1/maintenance/units/${unit.id}`)
      .set(auth(staff.token))
      .send({ description: 'short' })
      .expect(400)
  })
})
