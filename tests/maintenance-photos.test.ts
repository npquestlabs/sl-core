import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import request from 'supertest'
import sharp from 'sharp'
import { faker } from '@faker-js/faker'
import { app } from '../src/configs/server'
import { prisma } from '../src/configs/prisma'
import {
  LocalDiskStorage,
  getStorage,
  setStorage,
} from '../src/services/storage.service'
import {
  addTenantContact,
  auth,
  cleanupByPrefix,
  createComplexWithUnit,
  createUserAndLogin,
} from './helpers'

const prefix = `photos_testrun_${faker.string.alphanumeric(6).toLowerCase()}`
type Session = Awaited<ReturnType<typeof createUserAndLogin>>
let landlord: Session,
  otherLandlord: Session,
  tenant: Session,
  otherTenant: Session
let vendor: Session, otherVendor: Session
let unitId: string
let storageDir: string

const as = (s: Session) => auth(s.token)

// ---- Real images, made here ------------------------------------------------
const solid = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#7a9' } })

/** A phone-style photo: GPS position of where it was taken, camera details */
const phonePhoto = () =>
  solid(800, 600)
    .jpeg()
    .withExif({
      IFD0: { Make: 'PhoneCo', Model: 'Pocket 12' },
      IFD3: {
        GPSLatitudeRef: 'N',
        GPSLatitude: '5/1 33/1 1234/100',
        GPSLongitudeRef: 'W',
        GPSLongitude: '0/1 11/1 4321/100',
      },
    })
    .toBuffer()

async function newRequest(by = tenant) {
  const res = await request(app)
    .post(`/api/v1/maintenance/units/${unitId}`)
    .set(as(by))
    .send({
      description: 'Water is coming through the bathroom ceiling',
      photoUrl: 'https://tracker.example/pixel.gif',
    })
    .expect(201)
  return res.body.id as string
}
const upload = (id: string, by: Session, image: Buffer, name = 'photo.jpg') =>
  request(app)
    .post(`/api/v1/maintenance/${id}/photos`)
    .set(as(by))
    .attach('file', image, name)
const fetchPhoto = (id: string, photoId: string, by: Session, size = '') =>
  request(app)
    .get(
      `/api/v1/maintenance/${id}/photos/${photoId}${size ? `?size=${size}` : ''}`,
    )
    .set(as(by))
    .buffer(true)
    .parse((res, cb) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => cb(null, Buffer.concat(chunks)))
    })

beforeAll(async () => {
  storageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sl-core-photos-'))
  setStorage(new LocalDiskStorage(storageDir))

  landlord = await createUserAndLogin(prefix, 'staff')
  otherLandlord = await createUserAndLogin(prefix, 'staff', '2')
  tenant = await createUserAndLogin(prefix, 'tenant')
  otherTenant = await createUserAndLogin(prefix, 'tenant', '2')
  vendor = await createUserAndLogin(prefix, 'vendor')
  otherVendor = await createUserAndLogin(prefix, 'vendor', '2')
  await addTenantContact(landlord.token, tenant)
  unitId = (await createComplexWithUnit(landlord.token)).unit.id
  await createComplexWithUnit(otherLandlord.token)
  await prisma.lease.create({
    data: {
      unitId,
      tenantId: tenant.user.tenant!.id,
      staffId: landlord.user.staff!.id,
      rentAmount: 1000,
      status: 'ACTIVE',
      startedAt: new Date(Date.now() - 86_400_000),
      endsAt: new Date(Date.now() + 300 * 86_400_000),
    },
  })
  await request(app)
    .post('/api/v1/vendors')
    .set(as(landlord))
    .send({ firstName: 'a', lastName: 'b', email: vendor.user.email })
    .expect(200)
})

afterAll(async () => {
  setStorage(undefined)
  await fs.rm(storageDir, { recursive: true, force: true })
  await cleanupByPrefix(prefix)
})

// ---------------------------------------------------------------------------

describe('What gets stored', () => {
  let id: string
  beforeAll(async () => {
    id = await newRequest()
  })

  it("removes the photo's location and camera details", async () => {
    const original = await phonePhoto()
    expect((await sharp(original).metadata()).exif).toBeDefined() // the test is real

    const res = await upload(id, tenant, original).expect(201)
    const stored = (await fetchPhoto(id, res.body.id, tenant).expect(200))
      .body as Buffer
    const meta = await sharp(stored).metadata()
    expect(meta.format).toBe('jpeg')
    expect(meta.exif).toBeUndefined()
    expect(stored.includes(Buffer.from('PhoneCo'))).toBe(false)
    expect(stored.includes(Buffer.from('GPS'))).toBe(false)
  })

  it('turns a sideways phone photo the right way up', async () => {
    // Stored as 300x100, with a flag saying "rotate 90 degrees when shown"
    const sideways = await solid(300, 100)
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer()
    const res = await upload(id, tenant, sideways).expect(201)
    expect(res.body).toMatchObject({ width: 100, height: 300 })
  })

  it('shrinks big photos and makes a small preview', async () => {
    const big = await solid(4000, 3000).jpeg().toBuffer()
    const res = await upload(id, tenant, big).expect(201)
    expect(res.body).toMatchObject({ width: 1600, height: 1200 })

    const thumb = (
      await fetchPhoto(id, res.body.id, tenant, 'thumb').expect(200)
    ).body as Buffer
    const meta = await sharp(thumb).metadata()
    expect(Math.max(meta.width!, meta.height!)).toBe(400)
  })

  it('takes PNG and WebP too, and stores them as JPEG', async () => {
    const transparentPng = await sharp({
      create: {
        width: 50,
        height: 50,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .png()
      .toBuffer()
    const webp = await solid(60, 40).webp().toBuffer()
    const other = await newRequest()
    for (const image of [transparentPng, webp]) {
      const res = await upload(other, tenant, image, 'x.png').expect(201)
      const stored = (await fetchPhoto(other, res.body.id, tenant).expect(200))
        .body as Buffer
      expect((await sharp(stored).metadata()).format).toBe('jpeg')
    }
  })

  it('drops whatever was hidden after the image data', async () => {
    const polyglot = Buffer.concat([
      await solid(40, 40).jpeg().toBuffer(),
      Buffer.from('<script>alert(document.cookie)</script>'),
    ])
    const other = await newRequest()
    const res = await upload(other, tenant, polyglot).expect(201)
    const stored = (await fetchPhoto(other, res.body.id, tenant).expect(200))
      .body as Buffer
    expect(stored.includes(Buffer.from('<script>'))).toBe(false)
  })

  it('serves it as an image that can run nothing', async () => {
    const [photo] = (
      await request(app).get(`/api/v1/maintenance/${id}/photos`).set(as(tenant))
    ).body
    const res = await fetchPhoto(id, photo.id, tenant).expect(200)
    expect(res.headers['content-type']).toBe('image/jpeg')
    expect(res.headers['x-content-type-options']).toBe('nosniff')
    expect(res.headers['content-security-policy']).toContain('sandbox')
    expect(res.headers['cache-control']).toMatch(/^private/)
  })

  it('ignores a pasted photo link', async () => {
    const r = await prisma.maintenanceRequest.findUniqueOrThrow({
      where: { id },
    })
    expect(r.photoUrl).toBeNull()
  })
})

describe('What gets refused', () => {
  let id: string
  beforeAll(async () => {
    id = await newRequest()
  })

  it('refuses files that are not photos, whatever they are called', async () => {
    const res = await upload(
      id,
      tenant,
      Buffer.from('MZ fake program'),
      'cat.jpg',
    ).expect(415)
    expect(res.body.error).toMatch(/not a photo/)
    const pdf = Buffer.from('%PDF-1.7\n%%EOF')
    await upload(id, tenant, pdf, 'scan.pdf').expect(415)
  })

  it('refuses a damaged photo', async () => {
    const whole = await solid(400, 300).jpeg().toBuffer()
    await upload(id, tenant, whole.subarray(0, whole.length / 2)).expect(415)
  })

  it('refuses a small file that would decode to an enormous image', async () => {
    const bomb = await solid(8000, 7000).png({ compressionLevel: 9 }).toBuffer()
    expect(bomb.length).toBeLessThan(2 * 1024 * 1024) // small on the wire...
    const res = await upload(id, tenant, bomb, 'bomb.png').expect(413) // ...56 MP decoded
    expect(res.body.error).toMatch(/too many pixels/)
  })

  it('refuses files over 10 MB before reading them', async () => {
    await upload(id, tenant, Buffer.alloc(11 * 1024 * 1024, 1)).expect(413)
  })

  it('stops at 6 photos', async () => {
    const small = await solid(20, 20).jpeg().toBuffer()
    for (let i = 0; i < 6; i++) await upload(id, tenant, small).expect(201)
    const res = await upload(id, tenant, small).expect(409)
    expect(res.body.error).toMatch(/at most 6/)
  })

  it('stores nothing for a refused upload', async () => {
    const fresh = await newRequest()
    const files = async () =>
      (await fs.readdir(storageDir, { recursive: true })).filter((f) =>
        String(f).includes(fresh),
      )
    await upload(fresh, tenant, Buffer.from('nope')).expect(415)
    expect(
      await prisma.maintenancePhoto.count({ where: { requestId: fresh } }),
    ).toBe(0)
    expect(await files()).toEqual([])
  })
})

describe('Who sees them', () => {
  let id: string
  let photoId: string
  beforeAll(async () => {
    id = await newRequest()
    photoId = (await upload(id, tenant, await phonePhoto()).expect(201)).body.id
  })

  it('the reporter and the landlord, but no one else', async () => {
    await fetchPhoto(id, photoId, tenant).expect(200)
    await fetchPhoto(id, photoId, landlord).expect(200)
    for (const outsider of [otherTenant, otherLandlord, vendor, otherVendor]) {
      await fetchPhoto(id, photoId, outsider).expect(404)
      await request(app)
        .get(`/api/v1/maintenance/${id}/photos`)
        .set(as(outsider))
        .expect(404)
      await upload(id, outsider, await solid(10, 10).jpeg().toBuffer()).expect(
        404,
      )
    }
  })

  it('the vendor while the job is theirs, and not after', async () => {
    await request(app)
      .post(`/api/v1/maintenance/${id}/assign`)
      .set(as(landlord))
      .send({ vendorId: vendor.user.vendor!.id })
      .expect(200)
    await fetchPhoto(id, photoId, vendor).expect(200)
    // The vendor adds a photo of the finished repair
    await upload(id, vendor, await solid(30, 30).jpeg().toBuffer()).expect(201)

    await request(app)
      .delete(`/api/v1/maintenance/${id}/assign`)
      .set(as(landlord))
      .expect(200)
    await fetchPhoto(id, photoId, vendor).expect(404)
  })

  it('shows up in the request lists as ids', async () => {
    const res = await request(app)
      .get(`/api/v1/maintenance/units/${unitId}`)
      .set(as(tenant))
      .expect(200)
    const row = res.body.data.find((r: { id: string }) => r.id === id)
    expect(row.photos.map((p: { id: string }) => p.id)).toContain(photoId)
  })
})

describe('Removing a photo', () => {
  it('the uploader or the landlord can, and the image is erased', async () => {
    const id = await newRequest()
    await request(app)
      .post(`/api/v1/maintenance/${id}/assign`)
      .set(as(landlord))
      .send({ vendorId: vendor.user.vendor!.id })
      .expect(200)
    const tenantsPhoto = (
      await upload(id, tenant, await phonePhoto()).expect(201)
    ).body.id
    const vendorsPhoto = (
      await upload(id, vendor, await solid(30, 30).jpeg().toBuffer()).expect(
        201,
      )
    ).body.id

    // Not someone else's
    await request(app)
      .delete(`/api/v1/maintenance/${id}/photos/${vendorsPhoto}`)
      .set(as(tenant))
      .expect(403)

    const row = await prisma.maintenancePhoto.findUniqueOrThrow({
      where: { id: tenantsPhoto },
    })
    await request(app)
      .delete(`/api/v1/maintenance/${id}/photos/${tenantsPhoto}`)
      .set(as(tenant))
      .expect(204)
    await fetchPhoto(id, tenantsPhoto, tenant).expect(404)
    await expect(getStorage().get(row.storageKey)).rejects.toBeDefined()
    await expect(getStorage().get(row.thumbKey)).rejects.toBeDefined()

    await request(app)
      .delete(`/api/v1/maintenance/${id}/photos/${vendorsPhoto}`)
      .set(as(landlord))
      .expect(204)
  })

  it("can't add photos to a cancelled request", async () => {
    const id = await newRequest()
    await request(app)
      .put(`/api/v1/maintenance/${id}`)
      .set(as(landlord))
      .send({ status: 'CANCELED' })
      .expect(200)
    await upload(id, tenant, await solid(10, 10).jpeg().toBuffer()).expect(409)
  })
})
