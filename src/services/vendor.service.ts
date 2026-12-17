/**
 * Vendors: the plumbers, electricians and cleaners a landlord calls on.
 *
 * Like tenants, a vendor is one shared record per email address, and each
 * landlord keeps their own address book of the vendors they use. A landlord
 * can only assign a vendor from their own book, and sees only the work that
 * vendor did in the landlord's own complexes.
 */
import bcrypt from 'bcryptjs'
import z from 'zod'
import { prisma } from '../configs/prisma'
import envConfig from '../configs/environment'
import { AppError } from '../util/error'
import { generateToken, verifyToken } from '../util/token'
import { sendVendorInviteEmail } from '../util/email'
import {
  AddVendorInput,
  UpdateMyVendorProfileInput,
  VendorInviteTokenSchema,
} from '../schemas/vendor.schema'
import { AcceptInviteInput } from '../schemas/tenant.schema'
import { PaginationSchema } from '../schemas/extras.schema'
import { MaintenanceStatus, Prisma, Vendor } from '../../generated/prisma'
import { PaginatedResponse } from '../types'
import * as authService from './auth.service'

const INVITE_TTL = '7d'

/** Work that isn't finished: a vendor with any of it can't be dropped */
export const OPEN_JOB: MaintenanceStatus[] = [
  MaintenanceStatus.PENDING,
  MaintenanceStatus.SCHEDULED,
  MaintenanceStatus.IN_PROGRESS,
]

/** Vendors a landlord may see and assign: the ones in their address book */
export const staffVendorScope = (staffId: string): Prisma.VendorWhereInput => ({
  deletedAt: null,
  landlords: { some: { staffId } },
})

/** One vendor per email: on their vendor record or their login */
export function findVendorByEmail(email: string) {
  return prisma.vendor.findFirst({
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

export type VendorView = {
  id: string
  firstName: string
  lastName: string
  middleName: string | null
  email: string | null
  phone: string | null
  specialty: string | null
  hasAccount: boolean
}

export const toVendorView = (
  v: Vendor & { user?: { email: string } | null },
): VendorView => ({
  id: v.id,
  firstName: v.firstName,
  lastName: v.lastName,
  middleName: v.middleName,
  email: v.user?.email ?? v.email ?? null,
  phone: v.phone,
  specialty: v.specialty,
  hasAccount: Boolean(v.userId),
})

async function sendInvite(vendor: Vendor, staffId: string) {
  if (!vendor.email) {
    throw new AppError(
      'This vendor has no email address to send an invite to',
      400,
    )
  }
  const staff = await prisma.staff.findUniqueOrThrow({ where: { id: staffId } })
  const token = generateToken(
    'vendor_invite',
    { vendorId: vendor.id, email: vendor.email },
    { expiresIn: INVITE_TTL },
  )
  await sendVendorInviteEmail(
    vendor.email,
    vendor.firstName,
    staff.businessName || `${staff.firstName} ${staff.lastName}`,
    token,
  )
  return token
}

/**
 * Add a vendor to the landlord's book. An email that already belongs to a
 * vendor reuses that vendor: their details are theirs, not this landlord's to
 * overwrite. A new vendor with an email but no account gets an invite.
 */
export async function addVendor(staffId: string, input: AddVendorInput) {
  const existing = input.email ? await findVendorByEmail(input.email) : null

  const vendor =
    existing ??
    (await prisma.vendor.create({
      data: {
        firstName: input.firstName,
        lastName: input.lastName,
        middleName: input.middleName,
        email: input.email,
        phone: input.phone,
        specialty: input.specialty,
      },
    }))

  await prisma.staffVendor.upsert({
    where: { staffId_vendorId: { staffId, vendorId: vendor.id } },
    create: { staffId, vendorId: vendor.id },
    update: {},
  })

  let inviteToken: string | undefined
  if (!existing && !vendor.userId && vendor.email) {
    inviteToken = await sendInvite(vendor, staffId)
  }

  const withUser = await prisma.vendor.findUniqueOrThrow({
    where: { id: vendor.id },
    include: { user: { select: { email: true } } },
  })
  return {
    vendor: toVendorView(withUser),
    created: !existing,
    invited: Boolean(inviteToken),
    // Outside production only, like OTPs, so tests and dev can follow the flow
    ...(!envConfig.isProduction && inviteToken ? { inviteToken } : {}),
  }
}

export async function resendInvite(staffId: string, vendorId: string) {
  const vendor = await prisma.vendor.findFirst({
    where: { id: vendorId, ...staffVendorScope(staffId) },
  })
  if (!vendor) throw new AppError('Vendor not found', 404)
  if (vendor.userId)
    throw new AppError('This vendor already has an account', 409)
  const inviteToken = await sendInvite(vendor, staffId)
  return {
    message: 'Invite sent',
    ...(!envConfig.isProduction ? { inviteToken } : {}),
  }
}

export async function listVendors(
  staffId: string,
  { page, limit, filter }: z.infer<typeof PaginationSchema>,
): Promise<PaginatedResponse<VendorView>> {
  const where: Prisma.VendorWhereInput = {
    AND: [
      staffVendorScope(staffId),
      filter
        ? {
            OR: [
              { firstName: { contains: filter, mode: 'insensitive' } },
              { lastName: { contains: filter, mode: 'insensitive' } },
              { specialty: { contains: filter, mode: 'insensitive' } },
              { email: { contains: filter, mode: 'insensitive' } },
              { phone: { contains: filter } },
            ],
          }
        : {},
    ],
  }
  const [rows, total] = await Promise.all([
    prisma.vendor.findMany({
      where,
      include: { user: { select: { email: true } } },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
      skip: (page - 1) * limit,
      take: Math.min(limit, 100),
    }),
    prisma.vendor.count({ where }),
  ])
  return { data: rows.map(toVendorView), meta: { page, limit, total } }
}

/** Maintenance requests in this landlord's complexes */
const inMyComplexes = (
  staffId: string,
): Prisma.MaintenanceRequestWhereInput => ({
  deletedAt: null,
  unit: { complex: { assignments: { some: { staffId } } } },
})

/** A vendor and the work they've done for this landlord (never for anyone else) */
export async function getVendorForStaff(staffId: string, vendorId: string) {
  const vendor = await prisma.vendor.findFirst({
    where: { id: vendorId, ...staffVendorScope(staffId) },
    include: {
      user: { select: { email: true } },
      maintenanceRequests: {
        where: inMyComplexes(staffId),
        select: {
          id: true,
          description: true,
          status: true,
          scheduledFor: true,
          completedAt: true,
          cost: true,
          costCurrency: true,
          createdAt: true,
          unit: {
            select: {
              id: true,
              label: true,
              complex: { select: { id: true, name: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
      },
    },
  })
  if (!vendor) throw new AppError('Vendor not found', 404)
  return { ...toVendorView(vendor), jobs: vendor.maintenanceRequests }
}

/** Drop a vendor from the book. Their record and past work stay. */
export async function removeVendor(staffId: string, vendorId: string) {
  const link = await prisma.staffVendor.findUnique({
    where: { staffId_vendorId: { staffId, vendorId } },
  })
  if (!link) throw new AppError('Vendor not found', 404)

  const openJobs = await prisma.maintenanceRequest.count({
    where: { vendorId, status: { in: OPEN_JOB }, ...inMyComplexes(staffId) },
  })
  if (openJobs > 0) {
    throw new AppError(
      `This vendor has ${openJobs} unfinished job${openJobs === 1 ? '' : 's'} in your complexes. Reassign or cancel ${openJobs === 1 ? 'it' : 'them'} first.`,
      409,
    )
  }
  await prisma.staffVendor.delete({
    where: { staffId_vendorId: { staffId, vendorId } },
  })
  return { message: 'Vendor removed from your list' }
}

/**
 * The vendor clicks the invite link, which proves they own the email: create
 * their login, or attach the vendor profile to a login they already have.
 */
export async function acceptInvite({ token, password }: AcceptInviteInput) {
  const parsed = VendorInviteTokenSchema.safeParse(
    verifyToken(token, 'vendor_invite'),
  )
  if (!parsed.success) throw new AppError('Invalid or expired token', 400)
  const { vendorId, email } = parsed.data

  const vendor = await prisma.vendor.findFirst({
    where: { id: vendorId, deletedAt: null },
  })
  if (!vendor || vendor.email?.toLowerCase() !== email.toLowerCase()) {
    throw new AppError('Invite is no longer valid', 400)
  }
  if (vendor.userId) throw new AppError('Invite has already been accepted', 409)

  const user = await prisma.user.findFirst({
    where: { email: { equals: email, mode: 'insensitive' } },
    include: { vendor: true },
  })
  if (user?.vendor) {
    throw new AppError('This account already has a vendor profile', 409)
  }

  try {
    if (user) {
      // An existing login (say they also rent somewhere): attach, keep their password
      await prisma.vendor.update({
        where: { id: vendor.id },
        data: { userId: user.id },
      })
    } else {
      await prisma.user.create({
        data: {
          email,
          password: await bcrypt.hash(password, 10),
          vendor: { connect: { id: vendor.id } },
        },
      })
    }
  } catch (error) {
    // A double click on the link: the unique userId lets one request win
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      throw new AppError('Invite has already been accepted', 409)
    }
    throw error
  }
  return authService.loginWithEmail(user?.email ?? email, 'vendor', 'invite')
}

/** The vendor's own details: only they change these, not any one landlord */
export async function updateMyProfile(
  vendorId: string,
  input: UpdateMyVendorProfileInput,
) {
  const vendor = await prisma.vendor.update({
    where: { id: vendorId },
    data: input,
    include: { user: { select: { email: true } } },
  })
  return toVendorView(vendor)
}
