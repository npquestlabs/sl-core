import { z } from 'zod'
import { prisma } from '../configs/prisma'
import { PaginationSchema } from '../schemas/extras.schema'
import {
  CompleteMaintenanceInput,
  CreateMaintenanceRequestInput,
  UpdateMaintenanceRequestInput,
  VendorResponseInput,
} from '../schemas/maintenance.schema'
import { AppError } from '../util/error'
import { MaintenanceStatus, Prisma } from '../../generated/prisma'
import { staffVendorScope } from './vendor.service'
import { complexStaff, notify, userRecipient } from './notification.service'
import * as msg from '../notifications/messages'

/** Photo ids for lists: fetch each from GET /maintenance/{id}/photos/{photoId} */
const photoSummary = {
  where: { deletedAt: null },
  select: { id: true, width: true, height: true },
  orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
} satisfies Prisma.MaintenanceRequest$photosArgs

/** What the notices need: where, what, and who reported it */
const noticeSelect = {
  id: true,
  description: true,
  scheduledFor: true,
  unit: {
    select: {
      label: true,
      complexId: true,
      complex: { select: { name: true } },
    },
  },
  creator: {
    select: {
      id: true,
      email: true,
      tenant: { select: { firstName: true, lastName: true } },
      staff: { select: { firstName: true, lastName: true } },
    },
  },
} satisfies Prisma.MaintenanceRequestSelect

type NoticeView = Prisma.MaintenanceRequestGetPayload<{
  select: typeof noticeSelect
}>

const reporterName = (c: NoticeView['creator']) => {
  const p = c.tenant ?? c.staff
  return p ? `${p.firstName} ${p.lastName}` : c.email
}

/** The reporter hears how it's going, unless they're the one who changed it */
const toReporter = (r: NoticeView, actingUserId?: string | null) =>
  r.creator.id === actingUserId ? [] : [userRecipient(r.creator)]

export const createMaintenanceRequest = async (
  userId: string,
  unitId: string,
  data: CreateMaintenanceRequestInput,
) => {
  return prisma.$transaction(async (tx) => {
    const request = await tx.maintenanceRequest.create({
      data: {
        creatorId: userId,
        ...data,
        unitId,
      },
    })
    const view = await tx.maintenanceRequest.findUniqueOrThrow({
      where: { id: request.id },
      select: noticeSelect,
    })
    const managers = (await complexStaff(tx, view.unit.complexId)).filter(
      (m) => m.userId !== userId, // a landlord filing it themselves needn't be told
    )
    await notify(
      tx,
      msg.maintenanceRequested(view, reporterName(view.creator)),
      managers,
    )
    return request
  })
}

export const listMaintenanceRequestsOfStaff = async (
  staffId: string,
  pagination: z.infer<typeof PaginationSchema>,
) => {
  const { limit, page, order } = pagination

  const query_args: Prisma.MaintenanceRequestFindManyArgs = {
    where: {
      deletedAt: null,
      unit: {
        complex: {
          assignments: {
            some: {
              staffId,
            },
          },
        },
      },
    },
    include: {
      unit: { include: { complex: true } },
      vendor: { include: { user: { omit: { password: true } } } },
      photos: photoSummary,
    },
    orderBy: {
      ...(order || { createdAt: 'desc' }),
    },
    take: limit,
    skip: (page - 1) * limit,
  }

  const result = await prisma.maintenanceRequest.findMany(query_args)
  const total = await prisma.maintenanceRequest.count({
    where: query_args.where,
  })

  if (!result) {
    return null
  }

  return { data: result, meta: { page, limit, total } }
}

export const listMaintenanceRequestsOfUnit = async (
  unitId: string,
  pagination: z.infer<typeof PaginationSchema>,
) => {
  const { limit, page, order } = pagination

  const query_args: Prisma.MaintenanceRequestFindManyArgs = {
    where: {
      deletedAt: null,
      unitId,
    },
    include: {
      unit: { include: { complex: true } },
      vendor: { include: { user: { omit: { password: true } } } },
      photos: photoSummary,
    },
    orderBy: {
      ...(order || { createdAt: 'desc' }),
    },
    take: limit,
    skip: (page - 1) * limit,
  }

  const result = await prisma.maintenanceRequest.findMany(query_args)
  const total = await prisma.maintenanceRequest.count({
    where: query_args.where,
  })

  if (!result) {
    return null
  }

  return { data: result, meta: { page, limit, total } }
}

export const listMaintenanceRequestsOfComplex = async (
  complexId: string,
  pagination: z.infer<typeof PaginationSchema>,
) => {
  const { limit, page, order } = pagination

  const query_args: Prisma.MaintenanceRequestFindManyArgs = {
    where: {
      deletedAt: null,
      unit: {
        complexId,
      },
    },
    include: {
      unit: { include: { complex: true } },
      vendor: { include: { user: { omit: { password: true } } } },
      photos: photoSummary,
    },
    orderBy: {
      ...(order || { createdAt: 'desc' }),
    },
    take: limit,
    skip: (page - 1) * limit,
  }

  const result = await prisma.maintenanceRequest.findMany(query_args)
  const total = await prisma.maintenanceRequest.count({
    where: query_args.where,
  })

  if (!result) {
    return null
  }

  return { data: result, meta: { page, limit, total } }
}

/** Requests in complexes this landlord manages: the only ones they may touch */
const managedBy = (staffId: string): Prisma.MaintenanceRequestWhereInput => ({
  deletedAt: null,
  unit: { complex: { assignments: { some: { staffId } } } },
})

/** Work still to do. Finished or cancelled jobs can't be reassigned or rescheduled. */
const OPEN: MaintenanceStatus[] = [
  MaintenanceStatus.PENDING,
  MaintenanceStatus.SCHEDULED,
  MaintenanceStatus.IN_PROGRESS,
]

const withVendor = {
  unit: true,
  vendor: { include: { user: { omit: { password: true } } } },
  photos: photoSummary,
} satisfies Prisma.MaintenanceRequestInclude

/** A landlord editing a request in one of their own complexes */
export const updateMaintenanceRequest = async (
  staffId: string,
  requestId: string,
  input: UpdateMaintenanceRequestInput,
) => {
  const { count } = await prisma.maintenanceRequest.updateMany({
    where: { id: requestId, ...managedBy(staffId) },
    data: input,
  })
  // Someone else's request looks exactly like one that doesn't exist
  if (count === 0) throw new AppError('Maintenance request not found', 404)
  return prisma.maintenanceRequest.findUniqueOrThrow({
    where: { id: requestId },
    include: withVendor,
  })
}

/**
 * Give an open request to a vendor from the landlord's own address book.
 * Reassigning starts over: the previous vendor's quote and date are cleared.
 */
export async function assignVendor(
  staffId: string,
  requestId: string,
  vendorId: string,
) {
  const request = await prisma.maintenanceRequest.findFirst({
    where: { id: requestId, ...managedBy(staffId) },
  })
  if (!request) throw new AppError('Maintenance request not found', 404)

  const vendor = await prisma.vendor.findFirst({
    where: { id: vendorId, ...staffVendorScope(staffId) },
    include: { user: { select: { id: true, email: true } } },
  })
  if (!vendor) throw new AppError('Vendor not found in your list', 404)
  if (request.vendorId === vendorId) {
    return prisma.maintenanceRequest.findUniqueOrThrow({
      where: { id: requestId },
      include: withVendor,
    })
  }

  return prisma.$transaction(async (tx) => {
    // Only while it's still open, even if it was closed a moment ago
    const { count } = await tx.maintenanceRequest.updateMany({
      where: { id: requestId, status: { in: OPEN } },
      data: {
        vendorId,
        status: MaintenanceStatus.PENDING,
        vendorResponse: null,
        scheduledFor: null,
        cost: null,
      },
    })
    if (count === 0) {
      throw new AppError('This request is already completed or cancelled', 409)
    }
    const updated = await tx.maintenanceRequest.findUniqueOrThrow({
      where: { id: requestId },
      include: withVendor,
    })
    const view = await tx.maintenanceRequest.findUniqueOrThrow({
      where: { id: requestId },
      select: noticeSelect,
    })
    await notify(tx, msg.maintenanceAssigned(view, updated.updatedAt!), [
      {
        userId: vendor.user?.id ?? null,
        email: vendor.user?.email ?? vendor.email,
      },
    ])
    return updated
  })
}

export async function unassignVendor(staffId: string, requestId: string) {
  const request = await prisma.maintenanceRequest.findFirst({
    where: { id: requestId, ...managedBy(staffId) },
  })
  if (!request) throw new AppError('Maintenance request not found', 404)
  const { count } = await prisma.maintenanceRequest.updateMany({
    where: { id: requestId, status: { in: OPEN } },
    data: {
      vendorId: null,
      status: MaintenanceStatus.PENDING,
      vendorResponse: null,
      scheduledFor: null,
      cost: null,
    },
  })
  if (count === 0) {
    throw new AppError('This request is already completed or cancelled', 409)
  }
  return prisma.maintenanceRequest.findUniqueOrThrow({
    where: { id: requestId },
    include: withVendor,
  })
}

/**
 * A vendor's jobs. They see what they need to do the work (the place, the
 * problem, who manages it) and nothing else: no tenant details, no leases.
 */
export async function listAssignedToVendor(
  vendorId: string,
  { page, limit }: { page: number; limit: number },
) {
  const where: Prisma.MaintenanceRequestWhereInput = {
    vendorId,
    deletedAt: null,
  }
  const [data, total] = await Promise.all([
    prisma.maintenanceRequest.findMany({
      where,
      select: {
        id: true,
        description: true,
        photos: photoSummary,
        status: true,
        vendorResponse: true,
        scheduledFor: true,
        completedAt: true,
        cost: true,
        costCurrency: true,
        createdAt: true,
        unit: {
          select: {
            label: true,
            complex: {
              select: {
                name: true,
                address: true,
                cityName: true,
                // Who to call about access: the complex's managers
                assignments: {
                  select: {
                    role: true,
                    staff: {
                      select: { firstName: true, lastName: true, phone: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * limit,
      take: Math.min(limit, 100),
    }),
    prisma.maintenanceRequest.count({ where }),
  ])
  return {
    data: data.map(({ unit, ...job }) => ({
      ...job,
      unit: { label: unit.label },
      complex: {
        name: unit.complex.name,
        address: unit.complex.address,
        cityName: unit.complex.cityName,
      },
      contacts: unit.complex.assignments.map((a) => ({
        role: a.role,
        ...a.staff,
      })),
    })),
    meta: { page, limit, total },
  }
}

/**
 * The vendor moves their job along, only from a state where that makes sense.
 * The update is conditional on the state it expects, so two racing requests
 * (or a landlord cancelling at the same moment) can't both win. The notice
 * is written in the same transaction: both happen or neither does.
 */
async function vendorStep(
  requestId: string,
  vendorId: string,
  step: {
    from: MaintenanceStatus[]
    data: Prisma.MaintenanceRequestUpdateManyMutationInput
    wrongState: string
    notice: (
      db: Prisma.TransactionClient,
      view: NoticeView,
      vendorUserId: string | null,
    ) => Promise<unknown>
  },
) {
  const request = await prisma.maintenanceRequest.findFirst({
    where: { id: requestId, vendorId, deletedAt: null },
  })
  // Not theirs looks the same as not there: no probing other jobs by id
  if (!request) throw new AppError('Maintenance request not found', 404)

  return prisma.$transaction(async (tx) => {
    const { count } = await tx.maintenanceRequest.updateMany({
      where: { id: requestId, vendorId, status: { in: step.from } },
      data: step.data,
    })
    if (count === 0) throw new AppError(step.wrongState, 409)
    const updated = await tx.maintenanceRequest.findUniqueOrThrow({
      where: { id: requestId },
      include: withVendor,
    })
    const view = await tx.maintenanceRequest.findUniqueOrThrow({
      where: { id: requestId },
      select: noticeSelect,
    })
    await step.notice(tx, view, updated.vendor?.userId ?? null)
    return updated
  })
}

export const submitVendorResponse = (
  requestId: string,
  vendorId: string,
  input: VendorResponseInput,
) =>
  vendorStep(requestId, vendorId, {
    from: [MaintenanceStatus.PENDING, MaintenanceStatus.SCHEDULED],
    data: {
      vendorResponse: input.vendorResponse,
      scheduledFor: input.scheduledFor,
      cost: input.cost,
      costCurrency: 'GHS',
      status: MaintenanceStatus.SCHEDULED,
    },
    wrongState:
      'This job can no longer be scheduled: it is in progress, done or cancelled',
    notice: (tx, view, vendorUserId) =>
      notify(
        tx,
        msg.maintenanceScheduled(view, view.scheduledFor),
        toReporter(view, vendorUserId),
      ),
  })

export const completeMaintenanceRequest = (
  requestId: string,
  vendorId: string,
  input: CompleteMaintenanceInput,
) =>
  vendorStep(requestId, vendorId, {
    from: [MaintenanceStatus.SCHEDULED, MaintenanceStatus.IN_PROGRESS],
    data: {
      completedAt: input.completedAt,
      cost: input.cost,
      status: MaintenanceStatus.COMPLETED,
      paymentStatus: input.receiptUrl ? 'PAID' : 'PENDING',
    },
    wrongState: 'Only a scheduled job can be marked as done',
    // The reporter, and the landlord who will be settling the vendor's bill
    notice: async (tx, view, vendorUserId) =>
      notify(tx, msg.maintenanceCompleted(view), [
        ...toReporter(view, vendorUserId),
        ...(await complexStaff(tx, view.unit.complexId)),
      ]),
  })

export async function countMaintenances(
  where: Prisma.MaintenanceRequestWhereInput = {},
) {
  return prisma.maintenanceRequest.count({
    where,
  })
}
