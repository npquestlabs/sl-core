import bcrypt from 'bcryptjs'
import z from 'zod'
import { prisma } from '../configs/prisma'
import envConfig from '../configs/environment'
import { AppError } from '../util/error'
import { generateToken, verifyToken } from '../util/token'
import { sendTenantInviteEmail } from '../util/email'
import {
  AcceptInviteInput,
  AddTenantInput,
  InviteTokenSchema,
  UpdateMyTenantProfileInput,
} from '../schemas/tenant.schema'
import { maskIdNumber } from '../schemas/terms.schema'
import { PaginationSchema } from '../schemas/extras.schema'
import { IdType, Prisma, Tenant } from '../../generated/prisma'
import { PaginatedResponse } from '../types'
import * as authService from './auth.service'

const INVITE_TTL = '7d'

/** Tenants a staff member may see: in their address book, or leasing in a complex they manage. */
export const staffTenantScope = (staffId: string): Prisma.TenantWhereInput => ({
  deletedAt: null,
  OR: [
    { landlords: { some: { staffId } } },
    { leases: { some: { unit: { complex: { assignments: { some: { staffId } } } } } } },
  ],
})

/** A tenant is one person, identified by email: on their tenant record or their login. */
export function findTenantByEmail(email: string) {
  return prisma.tenant.findFirst({
    where: {
      deletedAt: null,
      OR: [
        { email: { equals: email, mode: 'insensitive' } },
        { user: { email: { equals: email, mode: 'insensitive' } } },
      ],
    },
    orderBy: { createdAt: 'asc' },
  })
}

export type TenantView = {
  id: string
  firstName: string
  lastName: string
  middleName: string | null
  email: string | null
  phone: string | null
  address: string | null
  idType: IdType | null
  /** Masked for landlords: enough to recognise it, not enough to reuse it */
  idNumber: string | null
  hasAccount: boolean
}

export const toTenantView = (
  t: Tenant & { user?: { email: string } | null },
): TenantView => ({
  id: t.id,
  firstName: t.firstName,
  lastName: t.lastName,
  middleName: t.middleName,
  email: t.email ?? t.user?.email ?? null,
  phone: t.phone,
  address: t.address,
  idType: t.idType,
  idNumber: maskIdNumber(t.idNumber),
  hasAccount: Boolean(t.userId),
})

async function sendInvite(tenant: Tenant, staffId: string) {
  if (!tenant.email) {
    throw new AppError('Tenant has no email address to send an invite to', 400)
  }
  const staff = await prisma.staff.findUniqueOrThrow({ where: { id: staffId } })
  const token = generateToken(
    'tenant_invite',
    { tenantId: tenant.id, email: tenant.email },
    { expiresIn: INVITE_TTL },
  )
  await sendTenantInviteEmail(
    tenant.email,
    tenant,
    `${staff.firstName} ${staff.lastName}`,
    token,
  )
  return token
}

/**
 * Landlord adds a tenant to their address book. If the email already belongs to
 * a tenant, that same person is reused (so they see all their leases in one account).
 * New tenants without an account get an invite email.
 */
export async function addTenant(staffId: string, input: AddTenantInput) {
  const existing = input.email ? await findTenantByEmail(input.email) : null

  const tenant =
    existing ??
    (await prisma.tenant.create({
      data: {
        firstName: input.firstName,
        lastName: input.lastName,
        middleName: input.middleName,
        email: input.email,
        phone: input.phone,
        address: input.address,
        idType: input.idType,
        idNumber: input.idNumber,
      },
    }))

  await prisma.staffTenant.upsert({
    where: { staffId_tenantId: { staffId, tenantId: tenant.id } },
    create: { staffId, tenantId: tenant.id },
    update: {},
  })

  let inviteToken: string | undefined
  if (!existing && !tenant.userId && tenant.email) {
    inviteToken = await sendInvite(tenant, staffId)
  }

  const withUser = await prisma.tenant.findUniqueOrThrow({
    where: { id: tenant.id },
    include: { user: { select: { email: true } } },
  })

  return {
    tenant: toTenantView(withUser),
    created: !existing,
    invited: Boolean(inviteToken),
    // Exposed outside production only, like OTPs, so tests/dev can follow the flow
    ...(!envConfig.isProduction && inviteToken ? { inviteToken } : {}),
  }
}

export async function resendInvite(staffId: string, tenantId: string) {
  const tenant = await prisma.tenant.findFirst({
    where: { id: tenantId, ...staffTenantScope(staffId) },
  })
  if (!tenant) throw new AppError('Tenant not found', 404)
  if (tenant.userId) throw new AppError('Tenant already has an account', 409)

  const inviteToken = await sendInvite(tenant, staffId)
  return {
    message: 'Invite sent',
    ...(!envConfig.isProduction ? { inviteToken } : {}),
  }
}

export async function listTenants(
  staffId: string,
  { page, limit, filter }: z.infer<typeof PaginationSchema>,
): Promise<PaginatedResponse<TenantView>> {
  const where: Prisma.TenantWhereInput = {
    AND: [
      staffTenantScope(staffId),
      filter
        ? {
            OR: [
              { firstName: { contains: filter, mode: 'insensitive' } },
              { lastName: { contains: filter, mode: 'insensitive' } },
              { email: { contains: filter, mode: 'insensitive' } },
              { phone: { contains: filter } },
            ],
          }
        : {},
    ],
  }
  const [rows, total] = await Promise.all([
    prisma.tenant.findMany({
      where,
      include: { user: { select: { email: true } } },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.tenant.count({ where }),
  ])
  return { data: rows.map(toTenantView), meta: { page, limit, total } }
}

export async function getTenantForStaff(staffId: string, tenantId: string) {
  const tenant = await prisma.tenant.findFirst({
    where: { id: tenantId, ...staffTenantScope(staffId) },
    include: {
      user: { select: { email: true } },
      // Only leases in this landlord's complexes: never another landlord's
      leases: {
        where: {
          deletedAt: null,
          unit: { complex: { assignments: { some: { staffId } } } },
        },
        include: { unit: { select: { id: true, label: true, complexId: true } } },
        orderBy: { startedAt: 'desc' },
      },
    },
  })
  if (!tenant) throw new AppError('Tenant not found', 404)
  return { ...toTenantView(tenant), leases: tenant.leases }
}

/**
 * Tenant clicks the invite link. The link was sent to their email, so it proves
 * they own it: create their login (or attach the profile to their existing login).
 */
export async function acceptInvite({ token, password }: AcceptInviteInput) {
  const parsed = InviteTokenSchema.safeParse(verifyToken(token, 'tenant_invite'))
  if (!parsed.success) throw new AppError('Invalid or expired token', 400)
  const { tenantId, email } = parsed.data

  const tenant = await prisma.tenant.findFirst({ where: { id: tenantId, deletedAt: null } })
  if (!tenant || tenant.email?.toLowerCase() !== email.toLowerCase()) {
    throw new AppError('Invite is no longer valid', 400)
  }
  if (tenant.userId) {
    throw new AppError('Invite has already been accepted', 409)
  }

  const user = await prisma.user.findFirst({
    where: { email: { equals: email, mode: 'insensitive' } },
    include: { tenant: true },
  })

  if (user?.tenant) {
    throw new AppError('This account already has a tenant profile', 409)
  }

  try {
    if (user) {
      // Existing login (e.g. they are also a landlord): attach, keep their password
      await prisma.tenant.update({ where: { id: tenant.id }, data: { userId: user.id } })
    } else {
      await prisma.user.create({
        data: {
          email,
          password: await bcrypt.hash(password, 10),
          tenant: { connect: { id: tenant.id } },
        },
      })
    }
  } catch (error) {
    // Double-click on the link: the unique userId lets only one request win
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new AppError('Invite has already been accepted', 409)
    }
    throw error
  }

  return authService.loginWithEmail(user?.email ?? email, 'tenant', 'invite')
}

/**
 * The tenant's own details. Only the tenant edits these: the record is shared
 * by every landlord they rent from, so no one landlord may overwrite it.
 * The tenant sees their own ID number in full.
 */
export async function updateMyProfile(
  tenantId: string,
  data: UpdateMyTenantProfileInput,
) {
  const tenant = await prisma.tenant.update({
    where: { id: tenantId },
    data,
    include: { user: { select: { email: true } } },
  })
  return { ...toTenantView(tenant), idNumber: tenant.idNumber }
}
