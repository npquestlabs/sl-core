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
  TEST_PASSWORD,
} from './helpers'

const prefix = `vendors_testrun_${faker.string.alphanumeric(6).toLowerCase()}`
type Session = Awaited<ReturnType<typeof createUserAndLogin>>
let landlord: Session,
  otherLandlord: Session,
  plumber: Session,
  electrician: Session
let unitId: string, otherUnitId: string

const DAY = 86_400_000
const later = (ms: number) => new Date(Date.now() + ms).toISOString()
const as = (s: Session) => auth(s.token)

beforeAll(async () => {
  landlord = await createUserAndLogin(prefix, 'staff')
  otherLandlord = await createUserAndLogin(prefix, 'staff', '2')
  plumber = await createUserAndLogin(prefix, 'vendor')
  electrician = await createUserAndLogin(prefix, 'vendor', '2')
  unitId = (await createComplexWithUnit(landlord.token)).unit.id
  otherUnitId = (await createComplexWithUnit(otherLandlord.token)).unit.id
})

afterAll(() => cleanupByPrefix(prefix))

const addVendor = (by: Session, body: Record<string, unknown>) =>
  request(app).post('/api/v1/vendors').set(as(by)).send(body)

/** A new maintenance request in the landlord's unit, filed by the landlord */
async function newRequest(by = landlord, unit = unitId) {
  const res = await request(app)
    .post(`/api/v1/maintenance/units/${unit}`)
    .set(as(by))
    .send({
      description: `Leaking pipe under the sink ${faker.string.alphanumeric(4)}`,
    })
    .expect(201)
  return res.body.id as string
}
const assign = (id: string, vendorId: string, by = landlord) =>
  request(app)
    .post(`/api/v1/maintenance/${id}/assign`)
    .set(as(by))
    .send({ vendorId })
const respond = (id: string, vendor: Session) =>
  request(app)
    .post(`/api/v1/maintenance/${id}/vendor-response`)
    .set(as(vendor))
    .send({
      vendorResponse: 'I will replace the trap',
      scheduledFor: later(DAY),
      cost: 120,
    })
const complete = (id: string, vendor: Session) =>
  request(app)
    .post(`/api/v1/maintenance/${id}/complete`)
    .set(as(vendor))
    .send({ cost: 120 })
const job = (id: string) =>
  prisma.maintenanceRequest.findUniqueOrThrow({ where: { id } })

// ---------------------------------------------------------------------------

describe('Address book', () => {
  it('adds a new vendor and invites them', async () => {
    const res = await addVendor(landlord, {
      firstName: 'Yaw',
      lastName: 'Mensah',
      email: `${prefix}_yaw@test.local`,
      phone: '+233 24 000 1111',
      specialty: 'Electrical, generators',
    }).expect(201)
    expect(res.body).toMatchObject({
      created: true,
      invited: true,
      vendor: {
        firstName: 'Yaw',
        hasAccount: false,
        specialty: 'Electrical, generators',
      },
    })
    expect(res.body.inviteToken).toEqual(expect.any(String))

    const list = await request(app)
      .get('/api/v1/vendors?filter=generator')
      .set(as(landlord))
      .expect(200)
    expect(list.body.data.map((v: { id: string }) => v.id)).toEqual([
      res.body.vendor.id,
    ])
  })

  it('reuses a known vendor without overwriting their details', async () => {
    const res = await addVendor(landlord, {
      firstName: 'Someone',
      lastName: 'Else',
      email: plumber.user.email.toUpperCase(),
      specialty: 'Roofing',
    }).expect(200)
    expect(res.body).toMatchObject({
      created: false,
      invited: false,
      vendor: {
        id: plumber.user.vendor!.id,
        firstName: 'Test',
        hasAccount: true,
      },
    })
    const v = await prisma.vendor.findUniqueOrThrow({
      where: { id: plumber.user.vendor!.id },
    })
    expect(v.specialty).toBeNull()
  })

  it("keeps each landlord's list to themselves, while the vendor is shared", async () => {
    await request(app)
      .get(`/api/v1/vendors/${plumber.user.vendor!.id}`)
      .set(as(otherLandlord))
      .expect(404)
    const res = await addVendor(otherLandlord, {
      firstName: 'X',
      lastName: 'Y',
      email: plumber.user.email,
    }).expect(200)
    expect(res.body.vendor.id).toBe(plumber.user.vendor!.id)
  })

  it('needs an email or a phone number', async () => {
    await addVendor(landlord, { firstName: 'No', lastName: 'Contact' }).expect(
      400,
    )
  })

  it('is for landlords only', async () => {
    await request(app).get('/api/v1/vendors').set(as(plumber)).expect(403)
  })
})

describe('Invites', () => {
  let token: string
  let vendorId: string
  beforeAll(async () => {
    const res = await addVendor(landlord, {
      firstName: 'Ama',
      lastName: 'Cleaner',
      email: `${prefix}_ama@test.local`,
    }).expect(201)
    token = res.body.inviteToken
    vendorId = res.body.vendor.id
  })

  it("won't take a tenant's invite token in place of a vendor's", async () => {
    const tenantToken = generateToken(
      'tenant_invite',
      { tenantId: vendorId, email: `${prefix}_ama@test.local` },
      { expiresIn: '1h' },
    )
    await request(app)
      .post('/api/v1/auth/vendor-invites/accept')
      .send({ token: tenantToken, password: TEST_PASSWORD })
      .expect(400)
  })

  it('lets the vendor set a password and sign in, once', async () => {
    const res = await request(app)
      .post('/api/v1/auth/vendor-invites/accept')
      .send({ token, password: TEST_PASSWORD })
      .expect(200)
    expect(res.body.tokens.access).toEqual(expect.any(String))
    await request(app)
      .post('/api/v1/auth/vendor-invites/accept')
      .send({ token, password: TEST_PASSWORD })
      .expect(409)
    await request(app)
      .post(`/api/v1/vendors/${vendorId}/invite`)
      .set(as(landlord))
      .expect(409)
  })
})

describe('A vendor’s own profile', () => {
  it('can be changed by the vendor, but not their rating', async () => {
    const res = await request(app)
      .patch('/api/v1/vendors/me')
      .set(as(plumber))
      .send({ specialty: 'Plumbing', phone: '+233 20 555 0000' })
      .expect(200)
    expect(res.body).toMatchObject({
      specialty: 'Plumbing',
      phone: '+233 20 555 0000',
    })

    await request(app)
      .patch('/api/v1/vendors/me')
      .set(as(plumber))
      .send({ rating: 5 })
      .expect(400)
    await request(app)
      .patch('/api/v1/vendors/me')
      .set(as(landlord))
      .send({ specialty: 'x y' })
      .expect(403)
  })
})

// ---------------------------------------------------------------------------

describe('Assigning work', () => {
  beforeAll(async () => {
    for (const v of [plumber, electrician]) {
      await addVendor(landlord, {
        firstName: 'a',
        lastName: 'b',
        email: v.user.email,
      })
    }
  })

  it('gives a job to a vendor from my list, and tells them once', async () => {
    const id = await newRequest()
    const res = await assign(id, plumber.user.vendor!.id).expect(200)
    expect(res.body).toMatchObject({
      vendorId: plumber.user.vendor!.id,
      status: 'PENDING',
    })
    await assign(id, plumber.user.vendor!.id).expect(200) // again: no change

    const notes = await prisma.notification.findMany({
      where: {
        userId: plumber.user.id,
        kind: 'MAINTENANCE_ASSIGNED',
        dedupeKey: { contains: id },
      },
    })
    expect(notes).toHaveLength(1)
    expect(notes[0].title).toMatch(/^New job at A1, Test Court/)
  })

  it("won't assign a vendor who isn't in my list", async () => {
    const id = await newRequest()
    const stranger = await prisma.vendor.create({
      data: {
        firstName: 'Not',
        lastName: 'Mine',
        email: `${prefix}_stranger@test.local`,
      },
    })
    const res = await assign(id, stranger.id).expect(404)
    expect(res.body.error).toMatch(/not found in your list/)
  })

  it("won't let another landlord assign or edit my requests", async () => {
    const id = await newRequest()
    await addVendor(otherLandlord, {
      firstName: 'a',
      lastName: 'b',
      email: plumber.user.email,
    })
    await assign(id, plumber.user.vendor!.id, otherLandlord).expect(404)

    await request(app)
      .put(`/api/v1/maintenance/${id}`)
      .set(as(otherLandlord))
      .send({ description: 'Hijacked by the landlord next door' })
      .expect(404)
    expect((await job(id)).description).not.toMatch(/Hijacked/)
  })

  it('ignores a vendor id sent to the general update', async () => {
    const id = await newRequest()
    await request(app)
      .put(`/api/v1/maintenance/${id}`)
      .set(as(landlord))
      .send({
        description: 'Leaking pipe, now also dripping',
        vendorId: plumber.user.vendor!.id,
      })
      .expect(200)
    const r = await job(id)
    expect(r.vendorId).toBeNull()
    expect(r.description).toBe('Leaking pipe, now also dripping')
  })

  it('reassigning starts over, and the old vendor loses access', async () => {
    const id = await newRequest()
    await assign(id, plumber.user.vendor!.id).expect(200)
    await respond(id, plumber).expect(200)
    expect(await job(id)).toMatchObject({ status: 'SCHEDULED' })

    await assign(id, electrician.user.vendor!.id).expect(200)
    const r = await job(id)
    expect(r).toMatchObject({
      vendorId: electrician.user.vendor!.id,
      status: 'PENDING',
      vendorResponse: null,
      scheduledFor: null,
      cost: null,
    })
    await respond(id, plumber).expect(404)
  })

  it('can be taken back', async () => {
    const id = await newRequest()
    await assign(id, plumber.user.vendor!.id).expect(200)
    const res = await request(app)
      .delete(`/api/v1/maintenance/${id}/assign`)
      .set(as(landlord))
      .expect(200)
    expect(res.body.vendorId).toBeNull()
    await respond(id, plumber).expect(404)
  })
})

describe('A landlord running a repair', () => {
  const url = (id: string) => `/api/v1/maintenance/${id}`
  const change = (id: string, body: object, who = landlord) =>
    request(app).put(url(id)).set(as(who)).send(body)
  const told = (userId: string, kind: 'MAINTENANCE_SCHEDULED' | 'MAINTENANCE_COMPLETED' | 'MAINTENANCE_CANCELED', id: string) =>
    prisma.notification.count({
      where: { userId, kind, dedupeKey: { contains: id } },
    })
  /** Reported by somebody else, so there is someone to tell */
  const reported = async () => {
    const id = await newRequest()
    await prisma.maintenanceRequest.update({
      where: { id },
      data: { creatorId: otherLandlord.user.id },
    })
    return id
  }

  it('opens one request with its reporter, only in their own complexes', async () => {
    const id = await newRequest()
    const res = await request(app).get(url(id)).set(as(landlord)).expect(200)
    expect(res.body).toMatchObject({
      id,
      vendor: null,
      photos: [],
      unit: { label: 'A1', complex: { name: 'Test Court' } },
    })
    expect(res.body.reporter.lastName).toBeTruthy()
    expect(JSON.stringify(res.body)).not.toMatch(/password|idNumber/i)
    await request(app).get(url(id)).set(as(otherLandlord)).expect(404)
    await request(app).get(url(id)).set(as(plumber)).expect(403)
  })

  it('plans and finishes it without a vendor, and the reporter hears', async () => {
    const id = await reported()
    const scheduledFor = new Date(Date.now() + 86_400_000).toISOString()
    await change(id, { status: 'SCHEDULED', scheduledFor }).expect(200)
    await change(id, { status: 'SCHEDULED', scheduledFor }).expect(200) // same day: no news
    expect(await told(otherLandlord.user.id, 'MAINTENANCE_SCHEDULED', id)).toBe(1)

    const done = await change(id, { status: 'COMPLETED', cost: 120 }).expect(200)
    expect(done.body.completedAt).toBeTruthy()
    expect(await told(otherLandlord.user.id, 'MAINTENANCE_COMPLETED', id)).toBe(1)

    // Finished is final, but a wrong cost can still be put right
    await change(id, { status: 'PENDING' }).expect(409)
    await change(id, { cost: 100 }).expect(200)
  })

  it('cancelling tells the reporter and the vendor', async () => {
    const id = await reported()
    await assign(id, plumber.user.vendor!.id).expect(200)
    await change(id, { status: 'CANCELED' }).expect(200)
    expect(await told(otherLandlord.user.id, 'MAINTENANCE_CANCELED', id)).toBe(1)
    expect(await told(plumber.user.id, 'MAINTENANCE_CANCELED', id)).toBe(1)
    await change(id, { status: 'COMPLETED' }).expect(409)
  })

  it('lists by progress and by words', async () => {
    const id = await newRequest()
    const word = `zebra${Date.now()}`
    await change(id, { description: `The ${word} gate is stuck` }).expect(200)
    const ids = async (query: string) =>
      (
        await request(app)
          .get(`/api/v1/maintenance?limit=100&${query}`)
          .set(as(landlord))
          .expect(200)
      ).body.data.map((r: { id: string }) => r.id)
    expect(await ids(`filter=${word}`)).toEqual([id])
    expect(await ids(`filter=${word}&show=open`)).toEqual([id])
    expect(await ids(`filter=${word}&show=completed`)).toEqual([])
    await change(id, { status: 'COMPLETED' }).expect(200)
    expect(await ids(`filter=${word}&show=open`)).toEqual([])
    expect(await ids(`filter=${word}&show=completed`)).toEqual([id])
    await request(app).get('/api/v1/maintenance?show=lost').set(as(landlord)).expect(400)
  })
})

describe('Doing the work', () => {
  let id: string
  beforeAll(async () => {
    id = await newRequest()
    await assign(id, plumber.user.vendor!.id).expect(200)
  })

  it('shows the vendor their jobs, with who to call, but no tenant details', async () => {
    const res = await request(app)
      .get('/api/v1/maintenance/assigned')
      .set(as(plumber))
      .expect(200)
    const mine = res.body.data.find((j: { id: string }) => j.id === id)
    expect(mine).toMatchObject({
      status: 'PENDING',
      unit: { label: 'A1' },
      complex: { name: 'Test Court', cityName: 'Accra' },
    })
    expect(mine.contacts).toEqual([
      expect.objectContaining({
        firstName: 'Test',
        lastName: 'staff',
        role: 'SUPERADMIN',
      }),
    ])
    expect(mine).not.toHaveProperty('creator')
    expect(mine).not.toHaveProperty('creatorId')

    const theirs = await request(app)
      .get('/api/v1/maintenance/assigned')
      .set(as(electrician))
      .expect(200)
    expect(theirs.body.data.map((j: { id: string }) => j.id)).not.toContain(id)
  })

  it('opens one job and lists by progress, only their own', async () => {
    const url = '/api/v1/maintenance/assigned'
    const one = await request(app)
      .get(`${url}/${id}`)
      .set(as(plumber))
      .expect(200)
    expect(one.body).toMatchObject({ id, photos: [], unit: { label: 'A1' } })
    expect(JSON.stringify(one.body)).not.toMatch(/creator|tenant/i)
    await request(app).get(`${url}/${id}`).set(as(electrician)).expect(404)
    await request(app).get(`${url}/${id}`).set(as(landlord)).expect(403)

    const ids = async (show: string) =>
      (
        await request(app)
          .get(`${url}?limit=100&show=${show}`)
          .set(as(plumber))
          .expect(200)
      ).body.data.map((j: { id: string }) => j.id)
    expect(await ids('open')).toContain(id)
    expect(await ids('closed')).not.toContain(id)
  })

  it("won't let another vendor touch it", async () => {
    await respond(id, electrician).expect(404)
    await complete(id, electrician).expect(404)
  })

  it("can't be marked done before it's scheduled", async () => {
    await complete(id, plumber).expect(409)
  })

  it('moves from scheduled to done, and then stays done', async () => {
    await respond(id, plumber).expect(200)
    await respond(id, plumber).expect(200) // rescheduling is fine
    await complete(id, plumber).expect(200)
    expect(await job(id)).toMatchObject({ status: 'COMPLETED' })

    await respond(id, plumber).expect(409)
    await complete(id, plumber).expect(409)
    await assign(id, electrician.user.vendor!.id).expect(409)
  })

  it('counts a job as done once when the vendor taps twice', async () => {
    const twice = await newRequest()
    await assign(twice, plumber.user.vendor!.id).expect(200)
    await respond(twice, plumber).expect(200)
    const results = await Promise.all([
      complete(twice, plumber),
      complete(twice, plumber),
    ])
    expect(results.map((r) => r.status).sort()).toEqual([200, 409])
    const done = await prisma.notification.findMany({
      where: { kind: 'MAINTENANCE_COMPLETED', dedupeKey: { contains: twice } },
    })
    expect(done).toHaveLength(1) // the landlord, told once
  })
})

describe('Removing a vendor', () => {
  it('waits until their open work is reassigned', async () => {
    const id = await newRequest()
    await assign(id, electrician.user.vendor!.id).expect(200)
    const res = await request(app)
      .delete(`/api/v1/vendors/${electrician.user.vendor!.id}`)
      .set(as(landlord))
      .expect(409)
    expect(res.body.error).toMatch(/unfinished job/)

    await request(app)
      .delete(`/api/v1/maintenance/${id}/assign`)
      .set(as(landlord))
      .expect(200)
    // Their other jobs for me are finished or reassigned by now
    await prisma.maintenanceRequest.updateMany({
      where: {
        vendorId: electrician.user.vendor!.id,
        status: { not: 'COMPLETED' },
      },
      data: { status: 'CANCELED' },
    })
    await request(app)
      .delete(`/api/v1/vendors/${electrician.user.vendor!.id}`)
      .set(as(landlord))
      .expect(200)
    await request(app)
      .get(`/api/v1/vendors/${electrician.user.vendor!.id}`)
      .set(as(landlord))
      .expect(404)
    // The vendor themselves is untouched
    expect(
      await prisma.vendor.findUnique({
        where: { id: electrician.user.vendor!.id },
      }),
    ).not.toBeNull()
  })

  it('shows a landlord only the work done in their own complexes', async () => {
    const mineId = await newRequest()
    await assign(mineId, plumber.user.vendor!.id).expect(200)
    const theirsId = await newRequest(otherLandlord, otherUnitId)
    await assign(theirsId, plumber.user.vendor!.id, otherLandlord).expect(200)

    const res = await request(app)
      .get(`/api/v1/vendors/${plumber.user.vendor!.id}`)
      .set(as(landlord))
      .expect(200)
    const ids = res.body.jobs.map((j: { id: string }) => j.id)
    expect(ids).toContain(mineId)
    expect(ids).not.toContain(theirsId)
  })
})
