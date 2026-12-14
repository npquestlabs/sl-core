import { z } from 'zod'
import { prisma } from '../configs/prisma'
import { AppError } from '../util/error'
import { CreateLeaseSchema, RenewLeaseSchema } from '../schemas/lease.schema'
import { LeaseStatus, Prisma } from '../../generated/prisma'
import { staffTenantScope } from './tenant.service'
import { rentSummaries } from './rent.service'
import { LocalUser } from '../types'

/** Staff managing the lease's complex, or the lease's own tenant. */
export function leaseAccessScope(user: LocalUser): Prisma.LeaseWhereInput {
  const or: Prisma.LeaseWhereInput[] = []
  if (user.staff) {
    or.push({
      unit: { complex: { assignments: { some: { staffId: user.staff.id } } } },
    })
  }
  if (user.tenant) or.push({ tenantId: user.tenant.id })
  // No staff or tenant profile: match nothing
  return or.length ? { OR: or } : { id: { in: [] } }
}

/**
 * Retrieves full lease details, including related unit, complex, tenant, and staff information.
 * This is a foundational function for operations that need comprehensive lease data.
 */
export const getLeaseDetails = async (
  leaseId: string,
  access: Prisma.LeaseWhereInput = {},
) => {
  const lease = await prisma.lease.findFirst({
    where: { id: leaseId, deletedAt: null, ...access },
    include: {
      unit: {
        include: {
          complex: true,
        },
      },
      tenant: {
        include: {
          user: { omit: { password: true } },
        },
      },
      staff: {
        // Updated from 'staff'
        include: {
          user: { omit: { password: true } },
        },
      },
    },
  })

  if (!lease) {
    throw new AppError('Lease not found or access denied', 404)
  }

  return lease
}

/**
 * Creates a new lease agreement.
 * Ensures the staff member has permission to create a lease for the specified unit,
 * and that the unit is not already leased for an overlapping period.
 */
export const createLease = async (
  staffId: string,
  input: z.infer<typeof CreateLeaseSchema>,
) => {
  const { unitId, tenantId, startedAt, endsAt } = input

  // Verify the unit exists and the staff member is assigned to its complex
  const unit = await prisma.unit.findFirst({
    where: {
      id: unitId,
      complex: {
        assignments: {
          some: { staffId },
        },
      },
    },
  })

  if (!unit) {
    throw new AppError(
      'Unit not found or you do not have permission for this complex',
      404,
    )
  }

  if (unit.rentAmount == null || unit.rentCurrency == null) {
    throw new AppError(
      `Unit ${unitId} is missing required rent information.`,
      400,
    )
  }

  // The tenant must be in this landlord's address book (or already lease from them)
  const tenant = await prisma.tenant.findFirst({
    where: { id: tenantId, ...staffTenantScope(staffId) },
  })
  if (!tenant) {
    throw new AppError('Tenant not found', 404)
  }

  // Check for any overlapping leases on the same unit
  const overlappingLease = await prisma.lease.findFirst({
    where: {
      unitId: unitId,
      status: { in: ['ACTIVE', 'PENDING'] },
      OR: [{ startedAt: { lte: endsAt }, endsAt: { gte: startedAt } }],
      deletedAt: null,
    },
  })

  if (overlappingLease) {
    throw new AppError('Unit is already leased for an overlapping period.', 409)
  }

  // Create the lease record
  const lease = await prisma.lease.create({
    data: {
      ...input,
      staffId,
      rentAmount: unit.rentAmount,
      rentCurrency: unit.rentCurrency,
      status: 'ACTIVE',
    },
    include: {
      unit: true,
      tenant: { include: { user: { omit: { password: true } } } },
      staff: { include: { user: { omit: { password: true } } } },
    },
  })

  // Advanced features like PDF generation can be added back here later.
  return lease
}

/**
 * Renews an existing lease.
 * It creates a new lease linked to the old one and updates the old lease's status to RENEWED.
 */
export const renewLease = async (
  leaseId: string,
  staffId: string,
  input: z.infer<typeof RenewLeaseSchema>,
) => {
  const { newEndsAt, ...restOfInput } = input

  // Find the lease and verify the staff member has permission to modify it
  const existingLease = await prisma.lease.findFirst({
    where: {
      id: leaseId,
      unit: {
        complex: {
          assignments: {
            some: { staffId },
          },
        },
      },
    },
  })

  if (!existingLease) {
    throw new AppError(
      'Lease not found or you do not have permission to modify it',
      404,
    )
  }

  if (existingLease.status !== 'ACTIVE' && existingLease.status !== 'EXPIRED') {
    throw new AppError(
      `Cannot renew a lease with status: ${existingLease.status}`,
      400,
    )
  }

  if (newEndsAt <= existingLease.endsAt) {
    throw new AppError(
      'New end date must be after the current lease end date',
      400,
    )
  }

  // Set the new start date to the day after the old lease ends
  const newStartedAt = new Date(existingLease.endsAt)
  newStartedAt.setDate(newStartedAt.getDate() + 1)

  // Use a transaction to ensure both creation and update succeed or fail together
  const [newLease] = await prisma.$transaction([
    prisma.lease.create({
      data: {
        ...restOfInput,
        startedAt: newStartedAt,
        endsAt: newEndsAt,
        parentLeaseId: leaseId,
        status: LeaseStatus.ACTIVE,
        unitId: existingLease.unitId,
        tenantId: existingLease.tenantId,
        staffId: existingLease.staffId,
        rentAmount: existingLease.rentAmount, // Or allow new amount in input
        rentCurrency: existingLease.rentCurrency,
        rentFrequency: existingLease.rentFrequency,
        noticePeriod: existingLease.noticePeriod,
      },
      include: {
        unit: true,
        tenant: { include: { user: { omit: { password: true } } } },
        staff: { include: { user: { omit: { password: true } } } },
      },
    }),
    prisma.lease.update({
      where: { id: leaseId },
      data: { status: 'RENEWED' },
    }),
  ])

  return newLease
}

/**
 * Lists all leases associated with complexes managed by a specific staff member.
 */
export const listLeasesForStaff = async (staffId: string) => {
  const leases = await prisma.lease.findMany({
    where: {
      deletedAt: null,
      unit: {
        complex: {
          assignments: {
            some: { staffId },
          },
        },
      },
    },
    include: {
      unit: { include: { complex: true } },
      tenant: { include: { user: { omit: { password: true } } } },
    },
    orderBy: {
      createdAt: 'desc',
    },
  })

  return leases
}

/**
 * Ends a lease early. The lease is kept (it's a record, and may still have
 * arrears): termination is a status and a date, not a delete.
 */
export const terminateLease = async (leaseId: string, staffId: string) => {
  // Use findFirst with a nested condition to check for permissions before updating
  const leaseToTerminate = await prisma.lease.findFirst({
    where: {
      id: leaseId,
      unit: {
        complex: {
          assignments: {
            some: { staffId },
          },
        },
      },
    },
  })

  if (!leaseToTerminate) {
    throw new AppError(
      'Lease not found or you do not have permission to modify it',
      404,
    )
  }

  if (leaseToTerminate.status === 'TERMINATED') {
    throw new AppError('Lease has already been terminated.', 400)
  }

  const terminatedLease = await prisma.lease.update({
    where: { id: leaseId },
    data: {
      status: 'TERMINATED',
      terminatedAt: new Date(),
    },
  })

  return terminatedLease
}

/**
 * A generic function to count leases based on a dynamic where clause.
 */
export async function countLeases(where: Prisma.LeaseWhereInput = {}) {
  return prisma.lease.count({
    where,
  })
}

/** Where a lease sits on a tenant's home screen: now, next, or history. */
function tenantLeaseRank(
  lease: { status: LeaseStatus | null; startedAt: Date },
  now: Date,
) {
  const status = lease.status ?? LeaseStatus.ACTIVE
  if (status === LeaseStatus.ACTIVE && lease.startedAt <= now) return 0 // where I live
  if (status === LeaseStatus.ACTIVE || status === LeaseStatus.PENDING) return 1 // upcoming
  return 2 // renewed, expired, terminated
}

/**
 * A tenant's own leases, across every landlord, with what they need on a home
 * screen: where, who to call, and what they owe next. Not paginated: one
 * person's leases are a short list.
 */
export async function listLeasesForTenant(
  tenantId: string,
  filter: { status?: LeaseStatus } = {},
  now = new Date(),
) {
  const leases = await prisma.lease.findMany({
    where: {
      tenantId,
      deletedAt: null,
      ...(filter.status ? { status: filter.status } : {}),
    },
    orderBy: { startedAt: 'desc' },
    omit: { staffId: true, deletedAt: true },
    include: {
      unit: {
        select: {
          id: true,
          label: true,
          type: true,
          complex: {
            select: { id: true, name: true, address: true, cityName: true },
          },
        },
      },
      // Only what a tenant needs to reach their landlord; nothing else about them
      staff: {
        select: {
          firstName: true,
          lastName: true,
          phone: true,
          user: { select: { email: true } },
        },
      },
    },
  })

  const rent = await rentSummaries(leases, now)

  // Stable sort: within a group, the newest-first order from the query holds
  return leases
    .sort((a, b) => tenantLeaseRank(a, now) - tenantLeaseRank(b, now))
    .map(({ staff, ...lease }) => ({
      ...lease,
      landlord: {
        firstName: staff.firstName,
        lastName: staff.lastName,
        phone: staff.phone,
        email: staff.user.email,
      },
      rent: rent.get(lease.id)!,
    }))
}
