import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import request from 'supertest'
import { faker } from '@faker-js/faker'
import { app } from '../src/configs/server'
import { prisma } from '../src/configs/prisma'
import { LocalDiskStorage, setStorage } from '../src/services/storage.service'
import { maskIdNumber } from '../src/schemas/terms.schema'
import {
  addTenantContact,
  auth,
  cleanupByPrefix,
  createComplexWithUnit,
  createUserAndLogin,
  daysFromNow,
} from './helpers'

const prefix = `terms_testrun_${faker.string.alphanumeric(6).toLowerCase()}`
let storageDir: string

let landlord: Awaited<ReturnType<typeof createUserAndLogin>>
let tenant: Awaited<ReturnType<typeof createUserAndLogin>>
let tenantId: string

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('rest-of-a-png'),
])
const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff]),
  Buffer.from('jpeg'),
])
const PDF = Buffer.from('%PDF-1.4\n%%EOF\n')

const UTILITIES = [
  { item: 'Electricity', payer: 'TENANT' },
  { item: 'Water', payer: 'TENANT' },
  { item: 'Refuse', payer: 'LANDLORD' },
]
const RULES = ['No goats, sheep or fowls', 'Quiet hours 10 pm to 6 am']

/** A complex whose lease defaults are set, with one unit described */
async function complexWithDefaults(unit: Record<string, unknown> = {}) {
  const { complex, unit: created } = await createComplexWithUnit(
    landlord.token,
    {
      bedrooms: 2,
      bathrooms: 2,
      features: ['Balcony', 'Fitted kitchen'],
      maxOccupants: 4,
      ...unit,
    },
  )
  await request(app)
    .patch(`/api/v1/complexes/${complex.id}`)
    .set(auth(landlord.token))
    .send({
      defaultHouseRules: RULES,
      defaultUtilities: UTILITIES,
      defaultDepositMonths: 2,
      defaultDepositRefundDays: 30,
      defaultLateFeeAmount: 50,
      defaultLateFeeCap: 200,
      defaultNoticeDays: 90,
      defaultInspectionNoticeHours: 48,
    })
    .expect(200)
  return { complex, unit: created }
}

const createLease = (body: Record<string, unknown>) =>
  request(app)
    .post('/api/v1/leases')
    .set(auth(landlord.token))
    .send({
      tenantId,
      startedAt: daysFromNow(10),
      endsAt: daysFromNow(375),
      ...body,
    })

const patchLease = (id: string, body: Record<string, unknown>) =>
  request(app)
    .patch(`/api/v1/leases/${id}`)
    .set(auth(landlord.token))
    .send(body)

beforeAll(async () => {
  storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sl-core-terms-'))
  setStorage(new LocalDiskStorage(storageDir))
  landlord = await createUserAndLogin(prefix, 'staff')
  tenant = await createUserAndLogin(prefix, 'tenant')
  await addTenantContact(landlord.token, tenant)
  tenantId = tenant.user.tenant!.id
})

afterAll(async () => {
  setStorage(undefined)
  await fs.rm(storageDir, { recursive: true, force: true })
  await cleanupByPrefix(prefix)
  await prisma.$disconnect()
})

describe('Lease terms: defaults are copied from the complex and unit', () => {
  it('fills every term left out from the defaults', async () => {
    const { unit } = await complexWithDefaults()
    const res = await createLease({ unitId: unit.id, draft: true }).expect(201)

    expect(res.body).toMatchObject({
      status: 'DRAFT',
      noticePeriod: 90,
      depositRefundDays: 30,
      maxOccupants: 4,
      utilities: UTILITIES,
      houseRules: RULES,
      inspectionNoticeHours: 48,
      advanceMonths: 0,
    })
    // 2 months of the unit's GHS 1,500 monthly rent
    expect(Number(res.body.depositAmount)).toBe(3000)
    expect(Number(res.body.lateFeeAmount)).toBe(50)
    expect(Number(res.body.lateFeeCap)).toBe(200)
  })

  it('works the deposit out per month when rent is charged quarterly', async () => {
    const { unit } = await complexWithDefaults()
    const res = await createLease({
      unitId: unit.id,
      rentAmount: 3000,
      rentFrequency: 'QUARTERLY',
    }).expect(201)
    // GHS 3,000 a quarter is GHS 1,000 a month: 2 months = 2,000
    expect(Number(res.body.depositAmount)).toBe(2000)
    expect(Number(res.body.rentAmount)).toBe(3000)
  })

  it('uses what the landlord typed over the defaults', async () => {
    const { unit } = await complexWithDefaults()
    const res = await createLease({
      unitId: unit.id,
      advanceMonths: 12,
      noticePeriod: 60,
      depositAmount: 1500,
      houseRules: ['Parking in bay B4 only'],
      utilities: [{ item: 'Water', payer: 'LANDLORD' }],
      specialTerms: 'Landlord repaints the bedroom before move-in.',
      renewal: 'BY_AGREEMENT',
      earlyTermination: 'ADVANCE_REFUNDED_AFTER_NOTICE',
    }).expect(201)
    expect(res.body).toMatchObject({
      status: 'ACTIVE', // no draft flag: signed on paper, active at once
      advanceMonths: 12,
      noticePeriod: 60,
      houseRules: ['Parking in bay B4 only'],
      utilities: [{ item: 'Water', payer: 'LANDLORD' }],
      specialTerms: 'Landlord repaints the bedroom before move-in.',
      renewal: 'BY_AGREEMENT',
      earlyTermination: 'ADVANCE_REFUNDED_AFTER_NOTICE',
    })
    expect(Number(res.body.depositAmount)).toBe(1500)
  })

  it("keeps a lease's terms when the complex defaults change later (copy, not link)", async () => {
    const { complex, unit } = await complexWithDefaults()
    const lease = (await createLease({ unitId: unit.id }).expect(201)).body
    await request(app)
      .patch(`/api/v1/complexes/${complex.id}`)
      .set(auth(landlord.token))
      .send({
        defaultHouseRules: ['A brand new rule'],
        defaultDepositMonths: 6,
      })
      .expect(200)

    const stored = await prisma.lease.findUniqueOrThrow({
      where: { id: lease.id },
    })
    expect(stored.houseRules).toEqual(RULES)
    expect(stored.depositAmount?.toNumber()).toBe(3000)
  })

  it('leaves terms empty when the complex has no defaults', async () => {
    const { unit } = await createComplexWithUnit(landlord.token)
    const res = await createLease({ unitId: unit.id }).expect(201)
    expect(res.body).toMatchObject({
      depositAmount: null,
      utilities: null,
      houseRules: [],
      noticePeriod: 30,
    })
  })

  it('needs a rent amount when the unit has none', async () => {
    const { unit } = await createComplexWithUnit(landlord.token, {
      rentAmount: undefined,
    })
    await prisma.unit.update({
      where: { id: unit.id },
      data: { rentAmount: null },
    })
    const res = await createLease({ unitId: unit.id }).expect(400)
    expect(res.body.error).toMatch(/rent amount/i)
    await createLease({ unitId: unit.id, rentAmount: 900 }).expect(201)
  })

  it.each([
    ['a third decimal place', { depositAmount: 10.505 }],
    ['a late fee cap below the fee', { lateFeeAmount: 100, lateFeeCap: 50 }],
    ['the same utility twice', { utilities: [UTILITIES[0], UTILITIES[0]] }],
    ['an unknown payer', { utilities: [{ item: 'Gas', payer: 'NEIGHBOUR' }] }],
    ['a fractional advance', { advanceMonths: 1.5 }],
    ['a blank house rule', { houseRules: ['  '] }],
  ])('rejects %s', async (_, body) => {
    const { unit } = await createComplexWithUnit(landlord.token)
    await createLease({ unitId: unit.id, ...body }).expect(400)
  })
})

describe('Draft leases', () => {
  let draftId: string

  beforeAll(async () => {
    const { unit } = await complexWithDefaults()
    draftId = (await createLease({ unitId: unit.id, draft: true }).expect(201))
      .body.id
  })

  it('can be edited while a draft', async () => {
    const res = await patchLease(draftId, {
      rentAmount: 1750.5,
      advanceMonths: 6,
      houseRules: ['Only this rule'],
      maxOccupants: 3,
    }).expect(200)
    expect(res.body).toMatchObject({
      advanceMonths: 6,
      houseRules: ['Only this rule'],
      maxOccupants: 3,
      status: 'DRAFT',
    })
    expect(Number(res.body.rentAmount)).toBe(1750.5)
  })

  it('checks edits against what is already stored', async () => {
    // Stored late fee is 50: a cap of 20 alone is below it
    await patchLease(draftId, { lateFeeCap: 20 }).expect(400)
    // An end date before the stored start
    await patchLease(draftId, { endsAt: daysFromNow(5) }).expect(400)
    await patchLease(draftId, {}).expect(400)
  })

  it('is invisible to the tenant', async () => {
    const mine = await request(app)
      .get('/api/v1/leases/mine')
      .set(auth(tenant.token))
      .expect(200)
    expect(mine.body.map((l: { id: string }) => l.id)).not.toContain(draftId)
    await request(app)
      .get(`/api/v1/leases/${draftId}`)
      .set(auth(tenant.token))
      .expect(404)
    await request(app)
      .get(`/api/v1/leases/${draftId}/agreement`)
      .set(auth(tenant.token))
      .expect(404)
  })

  it('is visible to the landlord', async () => {
    const res = await request(app)
      .get(`/api/v1/leases/${draftId}`)
      .set(auth(landlord.token))
      .expect(200)
    expect(res.body.status).toBe('DRAFT')
  })

  it('takes no payments and cannot be terminated', async () => {
    await request(app)
      .post('/api/v1/payments')
      .set(auth(landlord.token))
      .send({ leaseId: draftId, amount: 100, method: 'CASH' })
      .expect(409)
    await request(app)
      .put(`/api/v1/leases/${draftId}/terminate`)
      .set(auth(landlord.token))
      .expect(409)
  })

  it('refuses edits once the lease is active', async () => {
    const { unit } = await createComplexWithUnit(landlord.token)
    const active = (await createLease({ unitId: unit.id }).expect(201)).body
    const res = await patchLease(active.id, {
      houseRules: ['Sneaky change'],
    }).expect(409)
    expect(res.body.error).toMatch(/draft/i)
  })

  it("refuses another landlord's draft", async () => {
    const other = await createUserAndLogin(prefix, 'staff', 'other')
    await request(app)
      .patch(`/api/v1/leases/${draftId}`)
      .set(auth(other.token))
      .send({ maxOccupants: 9 })
      .expect(404)
  })
})

describe('Renewal carries the agreed terms over', () => {
  it('copies terms, replacing house rules only when given', async () => {
    const { unit } = await complexWithDefaults()
    const lease = (
      await createLease({
        unitId: unit.id,
        startedAt: daysFromNow(-300),
        endsAt: daysFromNow(60),
        specialTerms: 'Keep the garden tidy',
      }).expect(201)
    ).body

    const kept = await request(app)
      .post(`/api/v1/leases/${lease.id}/renew`)
      .set(auth(landlord.token))
      .send({ newEndsAt: daysFromNow(430), advanceMonths: 3 })
      .expect(200)
    expect(kept.body).toMatchObject({
      houseRules: RULES,
      utilities: UTILITIES,
      specialTerms: 'Keep the garden tidy',
      advanceMonths: 3,
      maxOccupants: 4,
    })
    expect(Number(kept.body.depositAmount)).toBe(3000)

    const renewedAgain = await request(app)
      .post(`/api/v1/leases/${kept.body.id}/renew`)
      .set(auth(landlord.token))
      .send({ newEndsAt: daysFromNow(800), houseRules: ['New rule'] })
      .expect(200)
    expect(renewedAgain.body.houseRules).toEqual(['New rule'])
    expect(renewedAgain.body.advanceMonths).toBe(0)
  })
})

describe('Units and complexes', () => {
  it('describes the premises, and updating one field leaves the label alone', async () => {
    const { unit } = await complexWithDefaults({ label: 'B4' })
    expect(unit).toMatchObject({ label: 'B4' })
    const res = await request(app)
      .patch(`/api/v1/units/${unit.id}`)
      .set(auth(landlord.token))
      .send({ notes: 'Repainted', description: 'Corner unit' })
      .expect(200)
    const stored = await prisma.unit.findUniqueOrThrow({
      where: { id: unit.id },
    })
    expect(stored).toMatchObject({
      label: 'B4', // used to be blanked by every update
      notes: 'Repainted',
      description: 'Corner unit', // used to be dropped (misspelt field)
      bedrooms: 2,
      features: ['Balcony', 'Fitted kitchen'],
    })
    expect(res.status).toBe(200)
  })

  it('ignores fields that have no column instead of crashing', async () => {
    const { complex, unit } = await createComplexWithUnit(landlord.token, {
      rentAdvance: 3,
    })
    expect(unit.id).toBeDefined()
    await request(app)
      .patch(`/api/v1/complexes/${complex.id}`)
      .set(auth(landlord.token))
      .send({ street: 'Oxford Street', name: 'Palm Court' })
      .expect(200)
  })
})

describe('Landlord profile', () => {
  const patchMe = (body: Record<string, unknown>) =>
    request(app).patch('/api/v1/staff/me').set(auth(landlord.token)).send(body)

  it('stores legal identity and document colour', async () => {
    const res = await patchMe({
      businessName: 'Mensah Properties',
      address: '14 Oxford Street, Osu, Accra',
      idType: 'GH_CARD',
      idNumber: 'gha-711122233-6',
      brandColor: '#135c42',
      phone: '+233205550142',
    }).expect(200)
    expect(res.body).toMatchObject({
      businessName: 'Mensah Properties',
      idNumber: 'GHA-711122233-6', // their own profile: in full, uppercased
      brandColor: '#135C42',
      hasLogo: false,
    })
    expect(res.body).not.toHaveProperty('logoKey')
  })

  it.each([
    ['a malformed Ghana Card', { idType: 'GH_CARD', idNumber: 'GHA-12-3' }],
    ['an ID number without its type', { idNumber: 'P1234567' }],
    ['an ID type without a number', { idType: 'PASSPORT' }],
    ['a colour name', { brandColor: 'green' }],
  ])('rejects %s', async (_, body) => {
    await patchMe(body).expect(400)
  })

  it('accepts other ID types without the Ghana Card format', async () => {
    await patchMe({ idType: 'PASSPORT', idNumber: 'G1234567' }).expect(200)
  })
})

describe('Letterhead logo', () => {
  const putLogo = (file: Buffer, name = 'logo.png') =>
    request(app)
      .put('/api/v1/staff/me/logo')
      .set(auth(landlord.token))
      .attach('file', file, name)

  const logoFiles = async () => {
    const dir = path.join(storageDir, 'logos', landlord.user.staff!.id)
    return fs.readdir(dir).catch(() => [] as string[])
  }

  it('stores a PNG and serves the exact bytes back as an image', async () => {
    const put = await putLogo(PNG).expect(200)
    expect(put.body).toEqual({
      contentType: 'image/png',
      sizeBytes: PNG.length,
    })

    const me = await request(app)
      .get('/api/v1/staff/me')
      .set(auth(landlord.token))
    expect(me.body.hasLogo).toBe(true)
    expect(me.body).not.toHaveProperty('logoKey')

    const got = await request(app)
      .get('/api/v1/staff/me/logo')
      .set(auth(landlord.token))
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => cb(null, Buffer.concat(chunks)))
      })
      .expect(200)
    expect(got.headers['content-type']).toBe('image/png')
    expect(got.headers['x-content-type-options']).toBe('nosniff')
    expect(Buffer.compare(got.body as Buffer, PNG)).toBe(0)
  })

  it('replaces the old file instead of keeping both', async () => {
    await putLogo(JPEG, 'logo.jpg').expect(200)
    expect(await logoFiles()).toHaveLength(1)
  })

  it('refuses PDFs and other files, whatever their name', async () => {
    await putLogo(PDF, 'logo.png').expect(415)
    await putLogo(Buffer.from('<svg onload=alert(1)>'), 'logo.png').expect(415)
  })

  it('refuses a logo over 2 MB', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)])
    await putLogo(big).expect(413)
  })

  it('removes the logo and its file', async () => {
    await request(app)
      .delete('/api/v1/staff/me/logo')
      .set(auth(landlord.token))
      .expect(204)
    expect(await logoFiles()).toHaveLength(0)
    await request(app)
      .get('/api/v1/staff/me/logo')
      .set(auth(landlord.token))
      .expect(404)
    // Again: nothing to remove is fine
    await request(app)
      .delete('/api/v1/staff/me/logo')
      .set(auth(landlord.token))
      .expect(204)
  })

  it('is for staff only', async () => {
    await request(app)
      .get('/api/v1/staff/me/logo')
      .set(auth(tenant.token))
      .expect(403)
  })
})

describe('Tenant identity belongs to the tenant', () => {
  const email = () =>
    `${prefix}_person${faker.string.alphanumeric(5)}@test.local`.toLowerCase()

  it('a landlord can give ID and address for a new tenant, and sees the ID masked', async () => {
    const res = await request(app)
      .post('/api/v1/tenants')
      .set(auth(landlord.token))
      .send({
        firstName: 'Kofi',
        lastName: 'Boateng',
        email: email(),
        address: 'House 22, Abeka Lapaz, Accra',
        idType: 'GH_CARD',
        idNumber: 'GHA-724012345-3',
      })
      .expect(201)
    expect(res.body.tenant).toMatchObject({
      address: 'House 22, Abeka Lapaz, Accra',
      idType: 'GH_CARD',
      idNumber: 'GHA-7240•••••-3',
    })
  })

  it('adding an existing person does not overwrite their details', async () => {
    const shared = email()
    await request(app)
      .post('/api/v1/tenants')
      .set(auth(landlord.token))
      .send({
        firstName: 'Esi',
        lastName: 'Owusu',
        email: shared,
        idType: 'PASSPORT',
        idNumber: 'G7654321',
      })
      .expect(201)
    const other = await createUserAndLogin(prefix, 'staff', 'second')
    const res = await request(app)
      .post('/api/v1/tenants')
      .set(auth(other.token))
      .send({
        firstName: 'Esi',
        lastName: 'Owusu',
        email: shared,
        idType: 'PASSPORT',
        idNumber: 'X0000000',
      })
      .expect(200)
    const stored = await prisma.tenant.findUniqueOrThrow({
      where: { id: res.body.tenant.id },
    })
    expect(stored.idNumber).toBe('G7654321')
  })

  it('the tenant updates their own details and sees their ID in full', async () => {
    const res = await request(app)
      .patch('/api/v1/tenants/me')
      .set(auth(tenant.token))
      .send({
        address: 'House 22, Abeka Lapaz, Accra',
        idType: 'GH_CARD',
        idNumber: 'GHA-724012345-3',
      })
      .expect(200)
    expect(res.body).toMatchObject({
      id: tenantId,
      address: 'House 22, Abeka Lapaz, Accra',
      idNumber: 'GHA-724012345-3',
    })

    // The landlord sees it masked
    const seen = await request(app)
      .get(`/api/v1/tenants/${tenantId}`)
      .set(auth(landlord.token))
      .expect(200)
    expect(seen.body.idNumber).toBe('GHA-7240•••••-3')
  })

  it("checks the tenant's ID like everyone else's", async () => {
    await request(app)
      .patch('/api/v1/tenants/me')
      .set(auth(tenant.token))
      .send({ idType: 'GH_CARD', idNumber: '12345' })
      .expect(400)
    await request(app)
      .patch('/api/v1/tenants/me')
      .set(auth(tenant.token))
      .send({})
      .expect(400)
  })

  it('is not open to landlords', async () => {
    await request(app)
      .patch('/api/v1/tenants/me')
      .set(auth(landlord.token))
      .send({ address: 'Somewhere' })
      .expect(403)
  })
})

describe('maskIdNumber', () => {
  it.each([
    ['GHA-724012345-3', 'GHA-7240•••••-3'],
    ['G1234567', 'G123••67'],
    ['12345', '•••••'],
    [null, null],
  ])('%s -> %s', (input, expected) => {
    expect(maskIdNumber(input)).toBe(expected)
  })
})
