import { z } from 'zod'
import { audit } from './audit.service'
import { prisma } from '../configs/prisma'
import { AppError } from '../util/error'
import {
  CreateLeaseSchema,
  RenewLeaseSchema,
  UpdateLeaseInput,
} from '../schemas/lease.schema'
import {
  AgreementStatus,
  Complex,
  LeaseStatus,
  Prisma,
  RentFrequency,
  Unit,
} from '../../generated/prisma'
import { MONTHS_PER_PERIOD } from '../util/rent-schedule'
import { staffTenantScope } from './tenant.service'
import { rentSummaries } from './rent.service'
import { complexesPaidOnline } from './payout.service'
import { LocalUser } from '../types'

/**
 * Landlord and tenant as the other one sees them on a lease: who they are and
 * how to reach them. Never ID numbers or bank details: those are for their own
 * profile, and the signed agreement reads them separately.
 */
const leaseParties = {
  tenant: {
    omit: { idNumber: true },
    include: { user: { omit: { password: true } } },
  },
  staff: {
    omit: {
      idNumber: true,
      proofOfOwnership: true,
      bankName: true,
      bankAccount: true,
      mobileMoneyNumber: true,
      logoKey: true,
    },
    include: { user: { omit: { password: true } } },
  },
} satisfies Prisma.LeaseInclude

/**
 * What a tenant may see: every lease except a draft that hasn't been sent to
 * them yet. status is nullable (old rows), and `not` alone would drop nulls.
 */
export const tenantVisible: Prisma.LeaseWhereInput = {
  OR: [
    { status: null },
    { status: { not: LeaseStatus.DRAFT } },
    { agreements: { some: { status: AgreementStatus.SENT } } },
  ],
}

const LEASE_TERM_KEYS = [
  'depositAmount',
  'depositRefundDays',
  'lateFeeAmount',
  'lateFeeCap',
  'maxOccupants',
  'utilities',
  'houseRules',
  'specialTerms',
  'renewal',
  'earlyTermination',
  'inspectionNoticeHours',
] as const

/**
 * The terms a new lease starts with: whatever the landlord typed, and for the
 * rest, the complex's defaults and the unit's facts. Copied, not linked: if
 * the complex's defaults change later, leases already made keep their terms.
 */
export function termsFromDefaults(
  input: Partial<CreateLeaseInputTerms>,
  complex: Complex,
  unit: Unit,
  rent: { amount: Prisma.Decimal; frequency: RentFrequency },
) {
  // Deposit default is "N months of rent": convert the period rent to a month first
  const monthly = rent.amount.div(MONTHS_PER_PERIOD[rent.frequency])
  const depositAmount =
    input.depositAmount ??
    (complex.defaultDepositMonths != null
      ? monthly.mul(complex.defaultDepositMonths).toDecimalPlaces(2)
      : undefined)

  return {
    depositAmount,
    depositRefundDays:
      input.depositRefundDays ?? complex.defaultDepositRefundDays ?? undefined,
    lateFeeAmount:
      input.lateFeeAmount ?? complex.defaultLateFeeAmount ?? undefined,
    lateFeeCap: input.lateFeeCap ?? complex.defaultLateFeeCap ?? undefined,
    maxOccupants: input.maxOccupants ?? unit.maxOccupants ?? undefined,
    utilities:
      input.utilities ??
      (complex.defaultUtilities as Prisma.InputJsonValue | null) ??
      undefined,
    houseRules: input.houseRules ?? complex.defaultHouseRules,
    specialTerms: input.specialTerms,
    renewal: input.renewal,
    earlyTermination: input.earlyTermination,
    inspectionNoticeHours:
      input.inspectionNoticeHours ??
      complex.defaultInspectionNoticeHours ??
      undefined,
  }
}

type CreateLeaseInputTerms = Pick<
  z.infer<typeof CreateLeaseSchema>,
  (typeof LEASE_TERM_KEYS)[number]
>

/** Voids whatever agreement is out for signature, inside the caller's transaction */
export function voidSentAgreements(
  tx: Prisma.TransactionClient,
  leaseId: string,
  reason: string,
) {
  return tx.leaseAgreement.updateMany({
    where: { leaseId, status: AgreementStatus.SENT },
    data: {
      status: AgreementStatus.VOID,
      voidedAt: new Date(),
      voidReason: reason,
    },
  })
}

/** Staff managing the lease's complex, or the lease's own tenant. */
export function leaseAccessScope(user: LocalUser): Prisma.LeaseWhereInput {
  const or: Prisma.LeaseWhereInput[] = []
  if (user.staff) {
    or.push({
      unit: { complex: { assignments: { some: { staffId: user.staff.id } } } },
    })
  }
  // Drafts are the landlord's work in progress: the tenant sees a lease once it's sent
  if (user.tenant) or.push({ tenantId: user.tenant.id, ...tenantVisible })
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
      ...leaseParties,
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
  const { unitId, tenantId, startedAt, endsAt, draft } = input

  // Verify the unit exists and the staff member is assigned to its complex
  const unit = await prisma.unit.findFirst({
    where: {
      id: unitId,
      deletedAt: null,
      complex: {
        assignments: {
          some: { staffId },
        },
      },
    },
    include: { complex: true },
  })

  if (!unit) {
    throw new AppError(
      'Unit not found or you do not have permission for this complex',
      404,
    )
  }

  const rentAmount =
    input.rentAmount != null
      ? new Prisma.Decimal(input.rentAmount)
      : unit.rentAmount
  if (rentAmount == null) {
    throw new AppError('Give a rent amount: this unit has no rent set', 400)
  }
  const rentFrequency = input.rentFrequency ?? RentFrequency.MONTHLY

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

  const { complex, ...unitOnly } = unit
  const lease = await prisma.lease.create({
    data: {
      unitId,
      tenantId,
      staffId,
      startedAt,
      endsAt,
      rentAmount,
      rentCurrency: unit.rentCurrency ?? 'GHS',
      rentFrequency,
      advanceMonths: input.advanceMonths,
      noticePeriod: input.noticePeriod ?? complex.defaultNoticeDays ?? 30,
      ...termsFromDefaults(input, complex, unitOnly, {
        amount: rentAmount,
        frequency: rentFrequency,
      }),
      status: draft ? LeaseStatus.DRAFT : LeaseStatus.ACTIVE,
    },
    include: {
      unit: true,
      ...leaseParties,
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
  const { newEndsAt, advanceMonths, houseRules } = input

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
        advanceMonths,
        // The renewal keeps the agreed terms unless the landlord changes them
        ...termsOf(existingLease),
        houseRules: houseRules ?? existingLease.houseRules,
      },
      include: {
        unit: true,
        ...leaseParties,
      },
    }),
    prisma.lease.update({
      where: { id: leaseId },
      data: { status: 'RENEWED' },
    }),
  ])

  return newLease
}

/** A lease's agreement terms, ready to write into another lease */
function termsOf(lease: Prisma.LeaseGetPayload<object>) {
  const terms: Record<string, unknown> = {}
  for (const key of LEASE_TERM_KEYS) {
    const value = lease[key]
    if (value !== null) terms[key] = value
  }
  return terms as Partial<Prisma.LeaseUncheckedCreateInput>
}

/**
 * Edits a DRAFT lease. An active lease's terms are what both sides agreed:
 * changing them in place would make the agreement say something nobody signed,
 * so this refuses anything but a draft.
 */
export async function updateDraftLease(
  leaseId: string,
  staffId: string,
  input: UpdateLeaseInput,
) {
  const lease = await prisma.lease.findFirst({
    where: {
      id: leaseId,
      deletedAt: null,
      unit: { complex: { assignments: { some: { staffId } } } },
    },
  })
  if (!lease) throw new AppError('Lease not found', 404)
  if (lease.status !== LeaseStatus.DRAFT) {
    throw new AppError('Only a draft lease can be edited', 409)
  }

  const startedAt = input.startedAt ?? lease.startedAt
  const endsAt = input.endsAt ?? lease.endsAt
  if (endsAt <= startedAt) {
    throw new AppError('End date must be after start date', 400)
  }
  const lateFee = input.lateFeeAmount ?? lease.lateFeeAmount?.toNumber()
  const lateFeeCap = input.lateFeeCap ?? lease.lateFeeCap?.toNumber()
  if (lateFee != null && lateFeeCap != null && lateFeeCap < lateFee) {
    throw new AppError('Late fee cap cannot be below the late fee', 400)
  }

  // The terms out for signature are no longer the terms on the table
  return prisma.$transaction(async (tx) => {
    await voidSentAgreements(
      tx,
      leaseId,
      'The lease was edited after it was sent',
    )
    return tx.lease.update({ where: { id: leaseId }, data: input })
  })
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
      tenant: leaseParties.tenant,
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
  if (leaseToTerminate.status === LeaseStatus.DRAFT) {
    throw new AppError(
      'A draft lease has not started, so it cannot be terminated',
      409,
    )
  }

  const terminatedLease = await prisma.$transaction(async (tx) => {
    const lease = await tx.lease.update({
      where: { id: leaseId },
      data: {
        status: 'TERMINATED',
        terminatedAt: new Date(),
      },
    })
    await audit(
      'lease.terminated',
      { target: { type: 'lease', id: leaseId } },
      tx,
    )
    return lease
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
  lease: { status: LeaseStatus | null; startedAt: Date; endsAt: Date },
  now: Date,
) {
  const status = lease.status ?? LeaseStatus.ACTIVE
  if (status === LeaseStatus.ACTIVE && lease.startedAt <= now) return 0 // where I live
  // Renewed early: still where I live, until its last day
  if (status === LeaseStatus.RENEWED && lease.endsAt > now) return 0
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
      ...tenantVisible,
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

  const [rent, paidOnline] = await Promise.all([
    rentSummaries(leases, now),
    complexesPaidOnline(leases.map((l) => l.unit.complex.id)),
  ])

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
      canPayOnline: paidOnline.has(lease.unit.complex.id),
    }))
}
