import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { createHash } from 'crypto'
import request from 'supertest'
import { faker } from '@faker-js/faker'
import { app } from '../src/configs/server'
import { prisma } from '../src/configs/prisma'
import { LocalDiskStorage, setStorage } from '../src/services/storage.service'
import { createOtp, verifyOtp } from '../src/services/otp.service'
import { amountInWords, numberInWords } from '../src/util/amount-in-words'
import { typedNameMatches } from '../src/util/agreement-terms'
import {
  addTenantContact,
  auth,
  cleanupByPrefix,
  createComplexWithUnit,
  createUserAndLogin,
  daysFromNow,
} from './helpers'
import { pdfText } from './pdf-text'

const prefix = `sign_testrun_${faker.string.alphanumeric(6).toLowerCase()}`
let storageDir: string

let landlord: Awaited<ReturnType<typeof createUserAndLogin>>
let tenant: Awaited<ReturnType<typeof createUserAndLogin>>
let tenantId: string

const TENANT_NAME = 'Test tenant' // createUserAndLogin: firstName Test, lastName <role>
const LANDLORD_NAME = 'Test staff'
const ADDRESS = 'House 22, Abeka Lapaz, Accra'
const PDF = Buffer.from('%PDF-1.4\n%%EOF\n')

const api = (method: 'get' | 'post' | 'patch', url: string, token?: string) => {
  const r = request(app)[method](`/api/v1${url}`)
  return token ? r.set(auth(token)) : r
}

async function draftLease(body: Record<string, unknown> = {}, unitId?: string) {
  const unit = unitId ?? (await createComplexWithUnit(landlord.token)).unit.id
  const res = await api('post', '/leases', landlord.token)
    .send({
      unitId: unit,
      tenantId,
      startedAt: daysFromNow(10),
      endsAt: daysFromNow(375),
      draft: true,
      advanceMonths: 12,
      houseRules: ['No goats, sheep or fowls'],
      depositAmount: 1500,
      ...body,
    })
    .expect(201)
  return res.body as { id: string; unitId: string }
}

const send = (leaseId: string) =>
  api('post', `/leases/${leaseId}/agreement/send`, landlord.token)

async function codeFor(token: string, leaseId: string) {
  const res = await api(
    'post',
    `/leases/${leaseId}/agreement/code`,
    token,
  ).expect(200)
  return res.body.code as string
}

const sign = (token: string, leaseId: string, body: Record<string, unknown>) =>
  api('post', `/leases/${leaseId}/agreement/sign`, token).send({
    consent: true,
    ...body,
  })

const signAsTenant = async (
  leaseId: string,
  extra: Record<string, unknown> = {},
) =>
  sign(tenant.token, leaseId, {
    code: await codeFor(tenant.token, leaseId),
    typedName: TENANT_NAME,
    address: ADDRESS,
    ...extra,
  })

const signAsLandlord = async (
  leaseId: string,
  extra: Record<string, unknown> = {},
) =>
  sign(landlord.token, leaseId, {
    code: await codeFor(landlord.token, leaseId),
    typedName: LANDLORD_NAME,
    address: '14 Oxford Street, Osu, Accra',
    ...extra,
  })

const storedFiles = async () => {
  const dir = path.join(storageDir, 'agreements')
  const leases = await fs.readdir(dir).catch(() => [] as string[])
  const files = await Promise.all(
    leases.map(async (l) =>
      (await fs.readdir(path.join(dir, l))).map((f) => `${l}/${f}`),
    ),
  )
  return files.flat()
}

/** Asserts the status, showing the error body if it's wrong */
function status(res: request.Response, expected: number) {
  if (res.status !== expected) {
    throw new Error(`expected ${expected}, got ${res.status}: ${res.text}`)
  }
  return res
}

/** Wrapped lines joined back up, so a sentence can be matched whole */
const flat = (text: string) => text.replace(/\s+/g, ' ')

const pdfBody = (r: request.Test) =>
  r.buffer(true).parse((res, cb) => {
    const chunks: Buffer[] = []
    res.on('data', (c: Buffer) => chunks.push(c))
    res.on('end', () => cb(null, Buffer.concat(chunks)))
  })

/** Codes are rate limited per email and purpose: let earlier ones age out */
const ageCodes = () =>
  prisma.otp.updateMany({
    where: { email: { startsWith: prefix } },
    data: { createdAt: new Date(Date.now() - 120_000) },
  })

beforeAll(async () => {
  storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sl-core-sign-'))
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

describe('The whole signing flow', () => {
  let leaseId: string

  beforeAll(async () => {
    leaseId = (await draftLease()).id
  })

  it('a draft is invisible to the tenant until it is sent', async () => {
    await api('get', `/leases/${leaseId}`, tenant.token).expect(404)
    const res = await send(leaseId).expect(201)
    expect(res.body).toMatchObject({
      version: 1,
      status: 'SENT',
      awaiting: 'TENANT',
      signatures: [],
    })
    expect(res.body.verificationCode).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/)
    expect(res.body.terms.houseRules).toEqual(['No goats, sheep or fowls'])
    await api('get', `/leases/${leaseId}`, tenant.token).expect(200)
    const mine = await api('get', '/leases/mine', tenant.token).expect(200)
    expect(mine.body.map((l: { id: string }) => l.id)).toContain(leaseId)
  })

  it('editing the draft voids what was sent; sending again makes version 2', async () => {
    const staleCode = await codeFor(tenant.token, leaseId) // asked for on version 1
    await api('patch', `/leases/${leaseId}`, landlord.token)
      .send({ houseRules: ['Quiet hours 10 pm to 6 am'] })
      .expect(200)

    // The tenant can't see the draft again until it is resent: ask as the landlord
    await api('get', `/leases/${leaseId}/agreements`, tenant.token).expect(404)
    const list = await api(
      'get',
      `/leases/${leaseId}/agreements`,
      landlord.token,
    ).expect(200)
    expect(list.body[0]).toMatchObject({
      version: 1,
      status: 'VOID',
      voidReason: expect.stringMatching(/edited/),
    })
    // Voided and not resent: nothing to sign, and the draft is hidden again
    await sign(tenant.token, leaseId, {
      code: staleCode,
      typedName: TENANT_NAME,
    }).expect(404)

    const v2 = await send(leaseId).expect(201)
    expect(v2.body).toMatchObject({ version: 2, status: 'SENT' })
    expect(v2.body.terms.houseRules).toEqual(['Quiet hours 10 pm to 6 am'])

    // The code was for version 1: it can't sign version 2
    const res = await sign(tenant.token, leaseId, {
      code: staleCode,
      typedName: TENANT_NAME,
      address: ADDRESS,
    }).expect(400)
    expect(res.body.error).toMatch(/code/i)
  })

  it('the landlord cannot sign before the tenant', async () => {
    const res = await api(
      'post',
      `/leases/${leaseId}/agreement/code`,
      landlord.token,
    ).expect(409)
    expect(res.body.error).toMatch(/tenant signs first/i)
  })

  it('a wrong name, missing consent or missing address do not burn the code', async () => {
    await ageCodes()
    const code = await codeFor(tenant.token, leaseId)
    const wrongName = await sign(tenant.token, leaseId, {
      code,
      typedName: 'Somebody Else',
      address: ADDRESS,
    }).expect(400)
    expect(wrongName.body.error).toContain(TENANT_NAME)

    await api('post', `/leases/${leaseId}/agreement/sign`, tenant.token)
      .send({ code, typedName: TENANT_NAME, address: ADDRESS })
      .expect(400) // no consent
    const noAddress = await sign(tenant.token, leaseId, {
      code,
      typedName: TENANT_NAME,
    }).expect(400)
    expect(noAddress.body.error).toMatch(/address/i)

    await sign(tenant.token, leaseId, {
      code: code === '111111' ? '222222' : '111111',
      typedName: TENANT_NAME,
      address: ADDRESS,
    }).expect(400)

    // Still good after all that
    const ok = await sign(tenant.token, leaseId, {
      code,
      typedName: '  test   TENANT ', // case and spacing don't matter
      address: ADDRESS,
      idType: 'GH_CARD',
      idNumber: 'GHA-724012345-3',
      witness: { name: 'Kwame Asare', phone: '+233550000817' },
    }).expect(200)
    expect(ok.body).toMatchObject({
      status: 'SENT',
      awaiting: 'LANDLORD',
      signatures: [{ party: 'TENANT', witnessName: 'Kwame Asare' }],
    })
    expect(ok.body.signatures[0].otpSentTo).toMatch(/•••@test\.local$/)
  })

  it('what the tenant declared at signing becomes their profile', async () => {
    const t = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } })
    expect(t).toMatchObject({ address: ADDRESS, idNumber: 'GHA-724012345-3' })
  })

  it('the tenant cannot sign twice or ask for changes after signing', async () => {
    await api('post', `/leases/${leaseId}/agreement/code`, tenant.token).expect(
      409,
    )
    await api(
      'post',
      `/leases/${leaseId}/agreement/request-changes`,
      tenant.token,
    )
      .send({ message: 'Actually, can we change the rent?' })
      .expect(409)
  })

  it('the landlord countersigns: PDF stored with its fingerprint, lease ACTIVE', async () => {
    const res = status(await signAsLandlord(leaseId), 200)
    expect(res.body).toMatchObject({ status: 'SIGNED', awaiting: null })
    expect(res.body.sha256).toMatch(/^[0-9a-f]{64}$/)

    const lease = await api('get', `/leases/${leaseId}`, landlord.token).expect(
      200,
    )
    expect(lease.body.status).toBe('ACTIVE')

    const pdf = await pdfBody(
      api('get', `/leases/${leaseId}/agreement`, tenant.token),
    ).expect(200)
    const bytes = pdf.body as Buffer
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(
      res.body.sha256,
    )

    const text = flat(await pdfText(bytes))
    expect(text).toContain('Agreement v2')
    expect(text).toContain('Quiet hours 10 pm to 6 am')
    expect(text).toContain('Signed electronically on')
    expect(text).toContain('Kwame Asare')
    expect(text).toContain(res.body.verificationCode)
    expect(text).toContain('section 25(5)') // 12 months' advance: the Act 220 acknowledgement
    expect(text).toContain('One thousand five hundred Ghana cedis')
    expect(text).toMatch(/GHA-7240.{5}-3/) // masked on paper
    expect(text).not.toContain('GHA-724012345-3')
  })

  it('serves the stored original every time, not a fresh render', async () => {
    const a = await pdfBody(
      api('get', `/leases/${leaseId}/agreement`, landlord.token),
    ).expect(200)
    // Change the lease underneath: a signed agreement must not move
    await prisma.lease.update({
      where: { id: leaseId },
      data: { houseRules: ['Changed later'] },
    })
    const b = await pdfBody(
      api('get', `/leases/${leaseId}/agreement`, landlord.token),
    ).expect(200)
    expect(Buffer.compare(a.body, b.body)).toBe(0)
  })

  it('refuses to serve a stored file that was altered', async () => {
    const agreement = await prisma.leaseAgreement.findFirstOrThrow({
      where: { leaseId, status: 'SIGNED' },
    })
    const file = path.join(storageDir, agreement.storageKey!)
    const original = await fs.readFile(file)
    await fs.writeFile(file, Buffer.concat([original, Buffer.from('tampered')]))
    await api('get', `/leases/${leaseId}/agreement`, landlord.token).expect(500)
    await fs.writeFile(file, original)
    await api('get', `/leases/${leaseId}/agreement`, landlord.token).expect(200)
  })

  it('anyone can check a copy with the code, and learns nothing else', async () => {
    const [signed] = (
      await api('get', `/leases/${leaseId}/agreements`, landlord.token)
    ).body
    const res = await api(
      'get',
      `/verify/${signed.verificationCode.toLowerCase()}`,
    ).expect(200)
    expect(res.body).toEqual({
      verificationCode: signed.verificationCode,
      version: 2,
      status: 'SIGNED',
      sentAt: expect.any(String),
      signedAt: expect.any(String),
      voidedAt: null,
      sha256: signed.sha256,
    })
    await api('get', '/verify/AAAA-2222').expect(404)
    await api('get', '/verify/not-a-code').expect(400)
  })

  it('nothing is left to sign once it is signed', async () => {
    await api('post', `/leases/${leaseId}/agreement/code`, tenant.token).expect(
      409,
    )
    await send(leaseId).expect(409) // no longer a draft
  })
})

describe('Signing codes have one purpose', () => {
  it("a login code can't sign, and asking for a signing code leaves the login code alone", async () => {
    const leaseId = (await draftLease()).id
    await send(leaseId).expect(201)
    await ageCodes()
    await createOtp(tenant.user.email, '123456') // a pending registration/login code

    await codeFor(tenant.token, leaseId)
    await sign(tenant.token, leaseId, {
      code: '123456',
      typedName: TENANT_NAME,
      address: ADDRESS,
    }).expect(400)

    expect(await verifyOtp(tenant.user.email, '123456')).toBe(true)
  })
})

describe('Who may sign', () => {
  it('a co-manager can see and send the agreement but not sign as the landlord', async () => {
    const { unit, complex } = await createComplexWithUnit(landlord.token)
    const leaseId = (await draftLease({}, unit.id)).id
    const comanager = await createUserAndLogin(prefix, 'staff', 'co')
    await prisma.complexAssignment.create({
      data: { complexId: complex.id, staffId: comanager.user.staff!.id },
    })

    await api(
      'post',
      `/leases/${leaseId}/agreement/send`,
      comanager.token,
    ).expect(201)
    await ageCodes()
    status(await signAsTenant(leaseId), 200)
    const res = await api(
      'post',
      `/leases/${leaseId}/agreement/code`,
      comanager.token,
    ).expect(403)
    expect(res.body.error).toMatch(/named in the agreement/i)
  })

  it('a stranger cannot see it at all', async () => {
    const leaseId = (await draftLease()).id
    await send(leaseId).expect(201)
    const stranger = await createUserAndLogin(prefix, 'tenant', 'x')
    await api(
      'post',
      `/leases/${leaseId}/agreement/code`,
      stranger.token,
    ).expect(404)
    await api('get', '/verify/AAAA-AAAA', stranger.token).expect(404)
  })

  it('the tenant needs an account to be sent an agreement', async () => {
    const added = await api('post', '/tenants', landlord.token)
      .send({
        firstName: 'No',
        lastName: 'Account',
        email: `${prefix}_noacct@test.local`,
      })
      .expect(201)
    const { unit } = await createComplexWithUnit(landlord.token)
    const lease = await api('post', '/leases', landlord.token)
      .send({
        unitId: unit.id,
        tenantId: added.body.tenant.id,
        startedAt: daysFromNow(10),
        endsAt: daysFromNow(375),
        draft: true,
      })
      .expect(201)
    const res = await send(lease.body.id).expect(409)
    expect(res.body.error).toMatch(/invite/i)
  })
})

describe('Asking for changes', () => {
  it('voids the sent version and the tenant can no longer sign it', async () => {
    const leaseId = (await draftLease()).id
    await send(leaseId).expect(201)
    const res = await api(
      'post',
      `/leases/${leaseId}/agreement/request-changes`,
      tenant.token,
    )
      .send({ message: 'Please allow a small dog' })
      .expect(200)
    expect(res.body).toMatchObject({
      status: 'VOID',
      voidReason: 'Changes requested by the tenant: Please allow a small dog',
    })
    await api('post', `/leases/${leaseId}/agreement/code`, tenant.token).expect(
      404,
    )
    await api(
      'post',
      `/leases/${leaseId}/agreement/request-changes`,
      landlord.token,
    )
      .send({ message: 'x x x' })
      .expect(403)
  })
})

describe('Signed on paper', () => {
  it('needs the signed scan, then activates and voids any e-signing', async () => {
    const leaseId = (await draftLease()).id
    await send(leaseId).expect(201)
    const early = await api(
      'post',
      `/leases/${leaseId}/activate`,
      landlord.token,
    ).expect(409)
    expect(early.body.error).toMatch(/upload/i)

    await api('post', `/leases/${leaseId}/documents`, landlord.token)
      .field('kind', 'SIGNED_AGREEMENT')
      .attach('file', PDF, 'signed.pdf')
      .expect(201)
    const res = await api(
      'post',
      `/leases/${leaseId}/activate`,
      landlord.token,
    ).expect(200)
    expect(res.body.status).toBe('ACTIVE')

    const [agreement] = (
      await api('get', `/leases/${leaseId}/agreements`, landlord.token)
    ).body
    expect(agreement).toMatchObject({
      status: 'VOID',
      voidReason: 'Signed on paper instead',
    })
    await api('post', `/leases/${leaseId}/activate`, landlord.token).expect(409)
  })
})

describe('Two drafts for the same unit and dates', () => {
  it('only the first to be fully signed becomes active; the second leaves nothing behind', async () => {
    const { unit } = await createComplexWithUnit(landlord.token)
    const first = (await draftLease({}, unit.id)).id
    const second = (await draftLease({}, unit.id)).id
    await send(first).expect(201)
    await send(second).expect(201)
    await ageCodes()
    status(await signAsTenant(first), 200)
    status(await signAsTenant(second), 200)
    await ageCodes()
    status(await signAsLandlord(first), 200)

    const before = await storedFiles()
    const res = status(await signAsLandlord(second), 409)
    expect(res.body.error).toMatch(/another active lease/i)

    expect(await storedFiles()).toEqual(before)
    const lease = await prisma.lease.findUniqueOrThrow({
      where: { id: second },
      include: { agreements: { include: { signatures: true } } },
    })
    expect(lease.status).toBe('DRAFT')
    expect(lease.agreements[0].status).toBe('SENT')
    expect(lease.agreements[0].signatures.map((s) => s.party)).toEqual([
      'TENANT',
    ])
  })
})

describe('Draft preview', () => {
  it('is marked as a draft and has blank signature lines', async () => {
    const leaseId = (await draftLease({ advanceMonths: 3 })).id
    const res = await pdfBody(
      api('get', `/leases/${leaseId}/agreement`, landlord.token),
    ).expect(200)
    const text = flat(await pdfText(res.body))
    expect(text).toContain('DRAFT · NOT SIGNED')
    expect(text).toContain('Signature and date ____')
    expect(text).not.toContain('Signed electronically')
    expect(text).not.toContain('section 25(5)') // 3 months is within the limit
  })
})

describe('Words and names', () => {
  it.each([
    [0, 'zero'],
    [15, 'fifteen'],
    [105, 'one hundred and five'],
    [1500, 'one thousand five hundred'],
    [1005, 'one thousand and five'],
    [18000, 'eighteen thousand'],
    [
      2_345_678,
      'two million three hundred and forty-five thousand six hundred and seventy-eight',
    ],
  ])('%d -> %s', (n, words) => {
    expect(numberInWords(n)).toBe(words)
  })

  it('writes money with pesewas', () => {
    expect(amountInWords('1500.50')).toBe(
      'One thousand five hundred Ghana cedis and fifty pesewas',
    )
    expect(amountInWords(18000)).toBe('Eighteen thousand Ghana cedis')
  })

  const kofi = {
    firstName: 'Kofi',
    middleName: 'Yaw',
    lastName: 'Boateng',
    address: null,
    idType: null,
    idNumber: null,
    phone: null,
    email: null,
  }
  it.each([
    ['Kofi Yaw Boateng', true],
    ['kofi boateng', true],
    ['  KOFI  YAW  BOATENG ', true],
    ['K. Boateng', false],
    ['Kofi', false],
    ['Ama Mensah', false],
  ])('"%s" signs for Kofi Yaw Boateng: %s', (typed, ok) => {
    expect(typedNameMatches(typed, kofi)).toBe(ok)
  })
})
