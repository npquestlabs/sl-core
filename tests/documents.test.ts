import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { createHash } from 'crypto'
import request from 'supertest'
import { faker } from '@faker-js/faker'
import { app } from '../src/configs/server'
import { prisma } from '../src/configs/prisma'
import {
  FileStorage,
  LocalDiskStorage,
  setStorage,
} from '../src/services/storage.service'
import {
  auth,
  cleanupByPrefix,
  createComplexWithUnit,
  createUserAndLogin,
  daysFromNow,
  addTenantContact,
} from './helpers'
import { pdfPageCount, pdfText } from './pdf-text'
import { cleanFileName } from '../src/services/lease-document.service'

const prefix = `docs_testrun_${faker.string.alphanumeric(6).toLowerCase()}`
let storageDir: string

let landlord: Awaited<ReturnType<typeof createUserAndLogin>>
let otherLandlord: Awaited<ReturnType<typeof createUserAndLogin>>
let tenant: Awaited<ReturnType<typeof createUserAndLogin>>
let otherTenant: Awaited<ReturnType<typeof createUserAndLogin>>
let leaseId: string

// Smallest files that pass the content check
const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n',
)
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('rest-of-a-png'),
])

const createLease = async (tenantId: string, from = -10, to = 355) => {
  const { unit } = await createComplexWithUnit(landlord.token)
  const res = await request(app)
    .post('/api/v1/leases')
    .set(auth(landlord.token))
    .send({
      unitId: unit.id,
      tenantId,
      startedAt: daysFromNow(from),
      endsAt: daysFromNow(to),
      advanceMonths: 0,
      noticePeriod: 30,
    })
  expect(res.status).toBe(201)
  return res.body
}

const upload = (
  token: string,
  file: Buffer,
  name = 'contract.pdf',
  kind = 'SIGNED_AGREEMENT',
  id = leaseId,
) =>
  request(app)
    .post(`/api/v1/leases/${id}/documents`)
    .set(auth(token))
    .field('kind', kind)
    .attach('file', file, name)

const storedFiles = async () => {
  const walk = async (dir: string): Promise<string[]> => {
    const entries = await fs
      .readdir(dir, { withFileTypes: true })
      .catch(() => [])
    const nested = await Promise.all(
      entries.map((e) =>
        e.isDirectory()
          ? walk(path.join(dir, e.name))
          : [path.join(dir, e.name)],
      ),
    )
    return nested.flat()
  }
  return walk(storageDir)
}

beforeAll(async () => {
  storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sl-core-docs-'))
  setStorage(new LocalDiskStorage(storageDir))

  landlord = await createUserAndLogin(prefix, 'staff')
  otherLandlord = await createUserAndLogin(prefix, 'staff', '2')
  tenant = await createUserAndLogin(prefix, 'tenant')
  otherTenant = await createUserAndLogin(prefix, 'tenant', '2')
  await addTenantContact(landlord.token, tenant)
  leaseId = (await createLease(tenant.user.tenant!.id)).id
})

afterAll(async () => {
  setStorage(undefined)
  await fs.rm(storageDir, { recursive: true, force: true })
  await cleanupByPrefix(prefix)
  await prisma.$disconnect()
})

describe('Lease documents: upload and download', () => {
  it('stores a PDF privately and gives back the exact bytes to the landlord and tenant', async () => {
    const res = await upload(landlord.token, PDF).expect(201)
    expect(res.body).toMatchObject({
      leaseId,
      kind: 'SIGNED_AGREEMENT',
      fileName: 'contract.pdf',
      contentType: 'application/pdf',
      sizeBytes: PDF.length,
      sha256: createHash('sha256').update(PDF).digest('hex'),
      uploadedBy: { id: landlord.user.id, role: 'Staff' },
    })
    expect(res.body.storageKey).toBeUndefined() // never exposed

    for (const token of [landlord.token, tenant.token]) {
      const file = await request(app)
        .get(`/api/v1/leases/${leaseId}/documents/${res.body.id}/file`)
        .set(auth(token))
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = []
          r.on('data', (c: Buffer) => chunks.push(c))
          r.on('end', () => cb(null, Buffer.concat(chunks)))
        })
        .expect(200)
      expect(Buffer.compare(file.body, PDF)).toBe(0)
      expect(file.headers['content-type']).toBe('application/pdf')
      expect(file.headers['content-disposition']).toMatch(
        /^attachment; filename="contract.pdf"/,
      )
      expect(file.headers['cache-control']).toBe('private, no-store')
    }
  })

  it('judges the type by content, not by name or declared type', async () => {
    // A PNG called .jpg
    const res = await upload(
      tenant.token,
      PNG,
      'photo.jpg',
      'ID_DOCUMENT',
    ).expect(201)
    expect(res.body).toMatchObject({
      contentType: 'image/png',
      fileName: 'photo.png',
      uploadedBy: { role: 'Tenant' },
    })
    // Text pretending to be a PDF
    const before = (await storedFiles()).length
    await upload(
      landlord.token,
      Buffer.from('hello, not a pdf'),
      'contract.pdf',
    ).expect(415)
    expect((await storedFiles()).length).toBe(before) // nothing stored
  })

  it('strips folders from file names', async () => {
    const res = await upload(
      landlord.token,
      PDF,
      '../../etc/passwd.pdf',
      'OTHER',
    ).expect(201)
    expect(res.body.fileName).toBe('passwd.pdf')
  })

  it('cleans file names so they cannot break download headers', () => {
    expect(cleanFileName('pass"wd.pdf', 'pdf')).toBe('pass_wd.pdf')
    expect(cleanFileName('a\r\nSet-Cookie: x.pdf', 'pdf')).toBe(
      'a__Set-Cookie_ x.pdf',
    )
    expect(cleanFileName('C:\\Users\\me\\scan.JPG', 'png')).toBe('scan.png') // extension from content
    expect(cleanFileName('...', 'pdf')).toBe('document.pdf')
    expect(cleanFileName('', 'pdf')).toBe('document.pdf')
  })

  it('rejects files over 10 MB, missing files and bad fields', async () => {
    const big = Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)])
    await upload(landlord.token, big).expect(413)
    await request(app)
      .post(`/api/v1/leases/${leaseId}/documents`)
      .set(auth(landlord.token))
      .field('kind', 'SIGNED_AGREEMENT')
      .expect(400)
    await upload(landlord.token, PDF, 'x.pdf', 'NOT_A_KIND').expect(400)
  })

  it('keeps other people out: other landlords, other tenants, strangers', async () => {
    const [doc] = (
      await request(app)
        .get(`/api/v1/leases/${leaseId}/documents`)
        .set(auth(landlord.token))
        .expect(200)
    ).body
    for (const token of [otherLandlord.token, otherTenant.token]) {
      await request(app)
        .get(`/api/v1/leases/${leaseId}/documents`)
        .set(auth(token))
        .expect(404)
      await request(app)
        .get(`/api/v1/leases/${leaseId}/documents/${doc.id}/file`)
        .set(auth(token))
        .expect(404)
      await upload(token, PDF).expect(404)
    }
    await request(app).get(`/api/v1/leases/${leaseId}/documents`).expect(401)
  })

  it('lets the tenant remove only their own uploads, and the landlord any', async () => {
    const mine = (
      await upload(tenant.token, PDF, 'mine.pdf', 'OTHER').expect(201)
    ).body
    const theirs = (
      await upload(landlord.token, PDF, 'theirs.pdf', 'OTHER').expect(201)
    ).body
    const url = (id: string) => `/api/v1/leases/${leaseId}/documents/${id}`

    await request(app)
      .delete(url(theirs.id))
      .set(auth(tenant.token))
      .expect(403)
    await request(app).delete(url(mine.id)).set(auth(tenant.token)).expect(204)
    await request(app)
      .delete(url(theirs.id))
      .set(auth(landlord.token))
      .expect(204)

    const list = await request(app)
      .get(`/api/v1/leases/${leaseId}/documents`)
      .set(auth(tenant.token))
    const ids = list.body.map((d: { id: string }) => d.id)
    expect(ids).not.toContain(mine.id)
    expect(ids).not.toContain(theirs.id)
    await request(app)
      .get(`${url(mine.id)}/file`)
      .set(auth(tenant.token))
      .expect(404)

    // Kept on record: the row and the bytes are still there
    const row = await prisma.leaseDocument.findUniqueOrThrow({
      where: { id: mine.id },
    })
    expect(row.deletedAt).not.toBeNull()
    await expect(
      new LocalDiskStorage(storageDir).get(row.storageKey),
    ).resolves.toEqual(PDF)
  })

  it('does not create a record when storage fails, and says so', async () => {
    const failing: FileStorage = {
      name: 'failing',
      put: async () => {
        throw Object.assign(new Error('storage down'), { statusCode: 502 })
      },
      get: async () => Buffer.alloc(0),
      remove: async () => undefined,
    }
    const before = await prisma.leaseDocument.count({ where: { leaseId } })
    setStorage(failing)
    try {
      const res = await upload(landlord.token, PDF)
      expect(res.status).toBeGreaterThanOrEqual(500)
    } finally {
      setStorage(new LocalDiskStorage(storageDir))
    }
    expect(await prisma.leaseDocument.count({ where: { leaseId } })).toBe(
      before,
    )
  })

  it('answers 503 when no storage is configured', async () => {
    setStorage(null)
    try {
      await upload(landlord.token, PDF).expect(503)
    } finally {
      setStorage(new LocalDiskStorage(storageDir))
    }
  })
})

// ---- generated PDFs ----------------------------------------------------------

const getPdf = async (url: string, token: string, status = 200) => {
  const res = await request(app)
    .get(url)
    .set(auth(token))
    .buffer(true)
    .parse((r, cb) => {
      const chunks: Buffer[] = []
      r.on('data', (c: Buffer) => chunks.push(c))
      r.on('end', () => cb(null, Buffer.concat(chunks)))
    })
    .expect(status)
  return res
}

describe('Tenancy agreement and rent card', () => {
  it('generates an agreement with the parties, premises and rent', async () => {
    const res = await getPdf(
      `/api/v1/leases/${leaseId}/agreement`,
      tenant.token,
    )
    expect(res.headers['content-type']).toBe('application/pdf')
    expect(res.headers['content-disposition']).toMatch(
      /^inline; filename="tenancy-agreement-/,
    )
    expect(res.body.subarray(0, 5).toString()).toBe('%PDF-')
    const text = await pdfText(res.body)
    // Every page is a numbered page of the document: no stray blank pages
    const pages = pdfPageCount(res.body)
    expect(pages).toBeGreaterThanOrEqual(1)
    expect(pages).toBeLessThanOrEqual(3)
    expect(text).toContain(`Page ${pages} of ${pages}`)
    expect(text).toContain('Tenancy Agreement')
    expect(text).toContain('Test staff') // landlord
    expect(text).toContain('Test tenant') // tenant
    expect(text.replace(/\s+/g, ' ')).toContain(
      'One thousand five hundred Ghana cedis (GHS 1,500.00) per month',
    )
    expect(text).toContain('Unit A1 (apartment), Test Court')
    expect(text).not.toMatch(/Date Signed: \d/) // nothing pre-signed
  })

  it('works for a tenant who has no account yet, using their profile', async () => {
    const added = await request(app)
      .post('/api/v1/tenants')
      .set(auth(landlord.token))
      .send({
        firstName: 'Kofi',
        lastName: 'Boateng',
        email: `${prefix}_kofi@test.local`,
      })
      .expect(201)
    const lease = await createLease(added.body.tenant.id)
    const text = await pdfText(
      (await getPdf(`/api/v1/leases/${lease.id}/agreement`, landlord.token))
        .body,
    )
    expect(text).toContain('Kofi Boateng')
    expect(text).toContain(`${prefix}_kofi@test.local`)
  })

  it('shows early termination on the agreement', async () => {
    const lease = await createLease(tenant.user.tenant!.id)
    await request(app)
      .put(`/api/v1/leases/${lease.id}/terminate`)
      .set(auth(landlord.token))
      .expect(200)
    const text = await pdfText(
      (await getPdf(`/api/v1/leases/${lease.id}/agreement`, tenant.token)).body,
    )
    expect(text).toContain('Terminated early on')
  })

  it('lists rent payments on the rent card, with totals', async () => {
    const lease = await createLease(tenant.user.tenant!.id, -40, 325)
    for (const ref of ['RC-1', 'RC-2']) {
      await request(app)
        .post('/api/v1/payments')
        .set(auth(landlord.token))
        .send({
          leaseId: lease.id,
          amount: 1500,
          method: 'CASH',
          transactionRef: `${prefix}-${ref}`,
        })
        .expect(201)
    }
    const text = await pdfText(
      (await getPdf(`/api/v1/leases/${lease.id}/rent-card`, tenant.token)).body,
    )
    expect(text).toContain('Rent card · Test tenant')
    const compact = text.replace(/\s/g, '') // long references wrap in their column
    expect(compact).toContain(`${prefix}-RC-1`)
    expect(compact).toContain(`${prefix}-RC-2`)
    expect(text).toContain('Cash')
    expect(text).toContain('GHS 3,000') // paid so far
    expect(text).toContain('3,000.00') // ledger total
  })

  it('keeps other people out', async () => {
    for (const token of [otherLandlord.token, otherTenant.token]) {
      await request(app)
        .get(`/api/v1/leases/${leaseId}/agreement`)
        .set(auth(token))
        .expect(404)
      await request(app)
        .get(`/api/v1/leases/${leaseId}/rent-card`)
        .set(auth(token))
        .expect(404)
    }
  })
})

describe('Payment receipts', () => {
  const payment = (data: Record<string, unknown>) =>
    prisma.payment.create({
      data: {
        leaseId,
        amount: 1500,
        type: 'RENT',
        dueDate: new Date(),
        paidAt: new Date(),
        ...data,
      },
    })

  it('issues a receipt for a completed payment', async () => {
    const p = await payment({ paymentStatus: 'COMPLETED', method: 'CASH' })
    const res = await getPdf(`/api/v1/payments/${p.id}/receipt`, tenant.token)
    expect(res.headers['content-disposition']).toMatch(
      /^inline; filename="receipt-/,
    )
    expect(pdfPageCount(res.body)).toBe(1)
    const text = await pdfText(res.body)
    expect(text).toMatch(/receipt/i)
    expect(text).toContain('Received from')
    expect(text).toContain('PAID')
    expect(text).toContain('1,500.00')
    expect(text).toContain('One thousand five hundred Ghana cedis only')
    expect(text).not.toContain('Processing fee')
  })

  it('shows the processing fee and total for an online payment', async () => {
    const p = await payment({
      paymentStatus: 'COMPLETED',
      method: 'MOBILE_MONEY',
      tenantFee: 29.84,
      transactionRef: `${prefix}-online`,
    })
    const text = await pdfText(
      (await getPdf(`/api/v1/payments/${p.id}/receipt`, landlord.token)).body,
    )
    expect(text).toContain('29.84')
    expect(text).toContain('GHS 1,529.84')
    expect(text).toContain(`${prefix}-online`)
  })

  it('refuses a receipt for money not received', async () => {
    for (const paymentStatus of ['PENDING', 'FAILED'] as const) {
      const p = await payment({ paymentStatus })
      await request(app)
        .get(`/api/v1/payments/${p.id}/receipt`)
        .set(auth(tenant.token))
        .expect(409)
    }
  })

  it('keeps other people out', async () => {
    const p = await payment({ paymentStatus: 'COMPLETED', method: 'CASH' })
    for (const token of [otherLandlord.token, otherTenant.token]) {
      await request(app)
        .get(`/api/v1/payments/${p.id}/receipt`)
        .set(auth(token))
        .expect(404)
    }
  })
})
