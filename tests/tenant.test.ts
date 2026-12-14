import request from 'supertest'
import { faker } from '@faker-js/faker'
import { app } from '../src/configs/server'
import { prisma } from '../src/configs/prisma'
import { generateToken } from '../src/util/token'
import {
  auth,
  cleanupByPrefix,
  createComplexWithUnit,
  createUserAndLogin,
  daysFromNow,
} from './helpers'

const prefix = `tenant_testrun_${faker.string.alphanumeric(6).toLowerCase()}`
type Session = Awaited<ReturnType<typeof createUserAndLogin>>
let staff: Session, otherStaff: Session

const newEmail = (tag: string) => `${prefix}_${tag}_${faker.string.alphanumeric(5)}@test.local`.toLowerCase()

const addTenant = (token: string, body: Record<string, unknown>) =>
  request(app).post('/api/v1/tenants').set(auth(token)).send(body)

const acceptInvite = (token: string, password = 'TenantPassw0rd!') =>
  request(app).post('/api/v1/auth/tenant-invites/accept').send({ token, password })

const leaseUnitTo = async (token: string, tenantId: string) => {
  const { unit } = await createComplexWithUnit(token)
  return request(app)
    .post('/api/v1/leases')
    .set(auth(token))
    .send({
      unitId: unit.id,
      tenantId,
      startedAt: daysFromNow(0),
      endsAt: daysFromNow(365),
      advanceSeconds: 0,
      noticePeriod: 30,
    })
}

beforeAll(async () => {
  staff = await createUserAndLogin(prefix, 'staff')
  otherStaff = await createUserAndLogin(prefix, 'staff', '2')
})

afterAll(async () => {
  await cleanupByPrefix(prefix)
  await prisma.$disconnect()
})

describe('Full onboarding journey', () => {
  it('landlord adds a new tenant, leases to them, tenant accepts invite and sees the lease', async () => {
    const email = newEmail('journey')

    // 1. Landlord adds a person who has no account yet
    const added = await addTenant(staff.token, {
      firstName: 'Kofi',
      lastName: 'Boateng',
      email: email.toUpperCase(), // normalised to lowercase
      phone: '+233201234567',
    }).expect(201)
    expect(added.body.created).toBe(true)
    expect(added.body.invited).toBe(true)
    expect(added.body.tenant).toMatchObject({ email, hasAccount: false })
    expect(added.body.inviteToken).toBeDefined()

    // 2. Lease can be created right away, before the tenant has an account
    const lease = await leaseUnitTo(staff.token, added.body.tenant.id)
    expect(lease.status).toBe(201)

    // 3. Tenant accepts the invite and is logged in
    const accepted = await acceptInvite(added.body.inviteToken).expect(200)
    expect(accepted.body.tokens.access).toBeDefined()
    expect(accepted.body.user.tenant.id).toBe(added.body.tenant.id)

    // 4. The lease is already in their account
    const myLease = await request(app)
      .get(`/api/v1/leases/${lease.body.id}`)
      .set(auth(accepted.body.tokens.access))
      .expect(200)
    expect(myLease.body.tenantId).toBe(added.body.tenant.id)

    // 5. They can log in with the password they chose
    await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: 'TenantPassw0rd!' })
      .expect(200)

    // 6. The invite can't be used twice
    await acceptInvite(added.body.inviteToken).expect(409)
  })
})

describe('POST /tenants', () => {
  it('requires an email or phone, and validates input', async () => {
    await addTenant(staff.token, { firstName: 'A', lastName: 'B' }).expect(400)
    await addTenant(staff.token, { firstName: 'A', lastName: 'B', email: 'nope' }).expect(400)
    await addTenant(staff.token, { lastName: 'B', phone: '0201234567' }).expect(400)
  })

  it('a phone-only tenant is added without an invite', async () => {
    const res = await addTenant(staff.token, {
      firstName: 'Ama',
      lastName: 'Phone',
      phone: '0241234567',
    }).expect(201)
    expect(res.body.invited).toBe(false)
    expect(res.body.inviteToken).toBeUndefined()
    // cleanup: phone-only tenants have no prefixed email
    await prisma.tenant.delete({ where: { id: res.body.tenant.id } })
  })

  it('the same email added by two landlords is the same person (no duplicates)', async () => {
    const email = newEmail('shared')
    const first = await addTenant(staff.token, { firstName: 'Esi', lastName: 'Shared', email }).expect(201)
    const second = await addTenant(otherStaff.token, {
      firstName: 'Esi',
      lastName: 'Shared',
      email,
    }).expect(200)

    expect(second.body.created).toBe(false)
    expect(second.body.invited).toBe(false) // already invited once
    expect(second.body.tenant.id).toBe(first.body.tenant.id)
    expect(await prisma.tenant.count({ where: { email } })).toBe(1)

    // adding again is harmless
    await addTenant(staff.token, { firstName: 'Esi', lastName: 'Shared', email }).expect(200)
  })

  it('adding someone who already has a tenant account links them, no invite', async () => {
    const existing = await createUserAndLogin(prefix, 'tenant', 'existing')
    const res = await addTenant(staff.token, {
      firstName: 'Whatever',
      lastName: 'Name',
      email: existing.user.email,
    }).expect(200)
    expect(res.body.tenant.id).toBe(existing.user.tenant!.id)
    expect(res.body.tenant.hasAccount).toBe(true)
    expect(res.body.invited).toBe(false)
  })

  it('only staff can add tenants', async () => {
    const tenant = await createUserAndLogin(prefix, 'tenant', 'nostaff')
    await addTenant(tenant.token, { firstName: 'A', lastName: 'B', email: newEmail('x') }).expect(403)
  })
})

describe('GET /tenants', () => {
  it("lists my tenants (searchable), never another landlord's", async () => {
    const mine = await addTenant(staff.token, {
      firstName: 'Yaw',
      lastName: 'Searchable',
      email: newEmail('mine'),
    }).expect(201)
    const theirs = await addTenant(otherStaff.token, {
      firstName: 'Akua',
      lastName: 'Private',
      email: newEmail('theirs'),
    }).expect(201)

    const list = await request(app).get('/api/v1/tenants').set(auth(staff.token)).expect(200)
    const ids = list.body.data.map((t: { id: string }) => t.id)
    expect(ids).toContain(mine.body.tenant.id)
    expect(ids).not.toContain(theirs.body.tenant.id)

    const search = await request(app)
      .get('/api/v1/tenants?filter=searchab')
      .set(auth(staff.token))
      .expect(200)
    expect(search.body.data.map((t: { id: string }) => t.id)).toEqual([mine.body.tenant.id])

    await request(app).get(`/api/v1/tenants/${mine.body.tenant.id}`).set(auth(staff.token)).expect(200)
    await request(app).get(`/api/v1/tenants/${theirs.body.tenant.id}`).set(auth(staff.token)).expect(404)
  })

  it("a tenant's detail only shows leases in my complexes", async () => {
    const email = newEmail('twolandlords')
    const t = await addTenant(staff.token, { firstName: 'Two', lastName: 'Leases', email }).expect(201)
    await addTenant(otherStaff.token, { firstName: 'Two', lastName: 'Leases', email }).expect(200)
    await leaseUnitTo(staff.token, t.body.tenant.id).then((r) => expect(r.status).toBe(201))
    await leaseUnitTo(otherStaff.token, t.body.tenant.id).then((r) => expect(r.status).toBe(201))

    const detail = await request(app)
      .get(`/api/v1/tenants/${t.body.tenant.id}`)
      .set(auth(staff.token))
      .expect(200)
    expect(detail.body.leases).toHaveLength(1)
    expect(detail.body.leases[0].staffId).toBe(staff.user.staff!.id)
  })
})

describe('Leasing requires the tenant in my address book', () => {
  it("cannot lease to a tenant I haven't added", async () => {
    const stranger = await addTenant(otherStaff.token, {
      firstName: 'Not',
      lastName: 'Mine',
      email: newEmail('stranger'),
    }).expect(201)
    const res = await leaseUnitTo(staff.token, stranger.body.tenant.id)
    expect(res.status).toBe(404)
  })
})

describe('Invites', () => {
  it('can be resent, but not to someone who already has an account', async () => {
    const t = await addTenant(staff.token, { firstName: 'Re', lastName: 'Send', email: newEmail('resend') }).expect(201)
    const resent = await request(app)
      .post(`/api/v1/tenants/${t.body.tenant.id}/invite`)
      .set(auth(staff.token))
      .expect(200)
    expect(resent.body.inviteToken).toBeDefined()

    await acceptInvite(resent.body.inviteToken).expect(200)
    await request(app)
      .post(`/api/v1/tenants/${t.body.tenant.id}/invite`)
      .set(auth(staff.token))
      .expect(409)
  })

  it('rejects forged, wrong-purpose and garbage tokens', async () => {
    const t = await addTenant(staff.token, { firstName: 'Tok', lastName: 'En', email: newEmail('tok') }).expect(201)

    // A password-reset token for the same person is not an invite
    const wrongPurpose = generateToken('email', { tenantId: t.body.tenant.id, email: t.body.tenant.email })
    await acceptInvite(wrongPurpose).expect(400)
    await acceptInvite('garbage').expect(400)

    // An invite token can't be used as a login either
    await request(app)
      .get('/api/v1/leases')
      .set(auth(t.body.inviteToken))
      .expect(401)
  })

  it('double-clicking the link creates exactly one account', async () => {
    const t = await addTenant(staff.token, { firstName: 'Dbl', lastName: 'Click', email: newEmail('dbl') }).expect(201)
    const results = await Promise.all([1, 2, 3].map(() => acceptInvite(t.body.inviteToken)))
    const statuses = results.map((r) => r.status).sort()
    expect(statuses.filter((s) => s === 200)).toHaveLength(1)
    expect(await prisma.user.count({ where: { email: t.body.tenant.email } })).toBe(1)
  })

  it('validates the password', async () => {
    const t = await addTenant(staff.token, { firstName: 'Pw', lastName: 'Short', email: newEmail('pw') }).expect(201)
    await acceptInvite(t.body.inviteToken, '123').expect(400)
  })
})

describe('Self sign-up claims an existing tenant record', () => {
  it('a tenant who registers themselves gets the record (and lease) their landlord created', async () => {
    const email = newEmail('selfsignup')
    const added = await addTenant(staff.token, { firstName: 'Self', lastName: 'Signup', email }).expect(201)
    const lease = await leaseUnitTo(staff.token, added.body.tenant.id)
    expect(lease.status).toBe(201)

    const user = {
      email,
      password: 'SelfPassw0rd!',
      tenant: { firstName: 'Self', lastName: 'Signup' },
    }
    const one = await request(app)
      .post('/api/v1/auth/register/stage-one')
      .send({ email, user })
      .expect(200)
    const two = await request(app)
      .post('/api/v1/auth/register/stage-two')
      .send({ otp: one.body.otp, user })
      .expect(201)

    expect(two.body.user.tenant.id).toBe(added.body.tenant.id)
    expect(await prisma.tenant.count({ where: { email } })).toBe(1)
    await request(app)
      .get(`/api/v1/leases/${lease.body.id}`)
      .set(auth(two.body.tokens.access))
      .expect(200)
  })
})
