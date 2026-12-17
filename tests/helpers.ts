import request from 'supertest'
import bcrypt from 'bcryptjs'
import { app } from '../src/configs/server'
import { prisma } from '../src/configs/prisma'

export const TEST_PASSWORD = 'Passw0rd!Test'

type Role = 'staff' | 'tenant' | 'vendor'

/**
 * Creates a user with one role directly in the DB (fast, no OTP/email round trip)
 * and logs them in through the real API.
 */
export async function createUserAndLogin(prefix: string, role: Role, tag = '') {
  const email = `${prefix}_${role}${tag}@test.local`
  const profile = { firstName: 'Test', lastName: `${role}${tag}` }
  const user = await prisma.user.create({
    data: {
      email,
      password: await bcrypt.hash(TEST_PASSWORD, 10),
      [role]: { create: profile },
    },
    include: { staff: true, tenant: true, vendor: true },
  })
  const res = await request(app)
    .post('/api/v1/auth/login')
    .send({ email, password: TEST_PASSWORD })
  if (res.status !== 200) throw new Error(`login failed: ${res.text}`)
  return { user, token: res.body.tokens.access as string }
}

/** Removes everything created by users whose email starts with prefix. */
export async function cleanupByPrefix(prefix: string) {
  const users = await prisma.user.findMany({
    where: { email: { startsWith: prefix } },
    select: { id: true, staff: { select: { id: true } } },
  })
  const userIds = users.map((u) => u.id)
  const staffIds = users.flatMap((u) => (u.staff ? [u.staff.id] : []))
  const complexIds = (
    await prisma.complexAssignment.findMany({
      where: { staffId: { in: staffIds } },
      select: { complexId: true },
    })
  ).map((a) => a.complexId)

  const unitWhere = { unit: { complexId: { in: complexIds } } }
  await prisma.payment.deleteMany({ where: { lease: unitWhere } })
  await prisma.maintenanceRequest.deleteMany({
    where: { OR: [{ creatorId: { in: userIds } }, unitWhere] },
  })
  await prisma.lease.updateMany({ where: unitWhere, data: { parentLeaseId: null } })
  await prisma.lease.deleteMany({ where: unitWhere })
  await prisma.unit.deleteMany({ where: { complexId: { in: complexIds } } })
  await prisma.complexAssignment.deleteMany({ where: { complexId: { in: complexIds } } })
  await prisma.complex.deleteMany({ where: { id: { in: complexIds } } })
  await prisma.payoutAccount.deleteMany({ where: { staffId: { in: staffIds } } })
  await prisma.staff.deleteMany({ where: { userId: { in: userIds } } })
  await prisma.tenant.deleteMany({
    where: {
      OR: [{ userId: { in: userIds } }, { email: { startsWith: prefix } }],
    },
  })
  await prisma.vendor.deleteMany({
    where: {
      OR: [{ userId: { in: userIds } }, { email: { startsWith: prefix } }],
    },
  })
  // Email-only notices (people without accounts); the rest go with their user
  await prisma.notification.deleteMany({ where: { email: { startsWith: prefix } } })
  await prisma.user.deleteMany({ where: { id: { in: userIds } } })
  await prisma.otp.deleteMany({ where: { email: { startsWith: prefix, mode: 'insensitive' } } })
}

export const auth = (token: string) => ({ Authorization: `Bearer ${token}` })

/** Landlord adds an existing tenant user to their address book (required before leasing). */
export async function addTenantContact(
  staffToken: string,
  tenant: { user: { email: string } },
) {
  const res = await request(app)
    .post('/api/v1/tenants')
    .set(auth(staffToken))
    .send({ firstName: 'Test', lastName: 'Tenant', email: tenant.user.email })
  if (res.status !== 200 && res.status !== 201) {
    throw new Error(`add tenant: ${res.status} ${res.text}`)
  }
  return res.body
}

export async function createComplexWithUnit(
  token: string,
  unit: Record<string, unknown> = {},
) {
  const complex = await request(app)
    .post('/api/v1/complexes')
    .set(auth(token))
    .send({ name: 'Test Court', cityName: 'Accra', countryCode: 'GHA' })
  if (complex.status !== 201) throw new Error(`complex: ${complex.text}`)
  const created = await request(app)
    .post(`/api/v1/complexes/${complex.body.id}/units`)
    .set(auth(token))
    .send({ type: 'APARTMENT', label: 'A1', rentAmount: 1500, rentCurrency: 'GHS', ...unit })
  if (created.status !== 201) throw new Error(`unit: ${created.text}`)
  return { complex: complex.body, unit: created.body }
}

const DAY = 86_400_000
export const daysFromNow = (n: number) => new Date(Date.now() + n * DAY).toISOString()
