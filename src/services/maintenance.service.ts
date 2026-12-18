import { z } from 'zod'
import { prisma } from '../configs/prisma'
import { PaginationSchema } from '../schemas/extras.schema'
import {
  CompleteMaintenanceInput,
  CreateMaintenanceRequestInput,
  ListMaintenanceQuery,
  UpdateMaintenanceRequestInput,
  VendorResponseInput,
} from '../schemas/maintenance.schema'
import { AppError } from '../util/error'
import { MaintenanceStatus, Prisma } from '../../generated/prisma'
import { staffVendorScope, toVendorView } from './vendor.service'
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

/** A page of requests, newest first unless asked otherwise */
async function listRequests(
  where: Prisma.MaintenanceRequestWhereInput,
  { limit, page, order }: z.infer<typeof PaginationSchema>,
) {
  const [data, total] = await Promise.all([
    prisma.maintenanceRequest.findMany({
      where,
      include: {
        unit: { include: { complex: true } },
        vendor: { include: { user: { omit: { password: true } } } },
        photos: photoSummary,
      },
      // The id settles ties, so pages never repeat or miss a request
      orderBy: [order ?? { createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      skip: (page - 1) * limit,
    }),
    prisma.maintenanceRequest.count({ where }),
  ])
  return { data, meta: { page, limit, total } }
}

export const listMaintenanceRequestsOfStaff = (
  staffId: string,
  { show, filter, ...pagination }: ListMaintenanceQuery,
) => {
  const contains = { contains: filter, mode: 'insensitive' } as const
  return listRequests(
    {
      AND: [
        managedBy(staffId),
        show ? { status: { in: SHOW[show] } } : {},
        filter
          ? {
              OR: [
                { description: contains },
                { unit: { label: contains } },
                { unit: { complex: { name: contains } } },
                { vendor: { firstName: contains } },
                { vendor: { lastName: contains } },
              ],
            }
          : {},
      ],
    },
    pagination,
  )
}

/**
 * What a tenant sees of a problem they reported: how it is going and who will
 * come. Not the price or the vendor's contact details: that is between the
 * vendor and the landlord.
 */
const reporterSelect = {
  id: true,
  description: true,
  status: true,
  scheduledFor: true,
  completedAt: true,
  createdAt: true,
  updatedAt: true,
  unit: {
    select: {
      id: true,
      label: true,
      complex: { select: { id: true, name: true } },
    },
  },
  vendor: { select: { firstName: true, lastName: true, specialty: true } },
  photos: {
    ...photoSummary,
    select: { ...photoSummary.select, uploadedById: true },
  },
} satisfies Prisma.MaintenanceRequestSelect

/** Only their own photos can they remove */
const markMine =
  (userId: string) =>
  <P extends { uploadedById: string }>({ uploadedById, ...photo }: P) => ({
    ...photo,
    mine: uploadedById === userId,
  })

type ReporterRow = Prisma.MaintenanceRequestGetPayload<{
  select: typeof reporterSelect
}>

const toReporterView = (userId: string, { photos, ...r }: ReporterRow) => ({
  ...r,
  photos: photos.map(markMine(userId)),
})

/** Problems this person reported, also from a home they have since left */
export async function listMyReports(
  userId: string,
  { show, filter, page, limit, order }: ListMaintenanceQuery,
  unitId?: string,
) {
  const where: Prisma.MaintenanceRequestWhereInput = {
    deletedAt: null,
    creatorId: userId,
    ...(unitId && { unitId }),
    ...(show && { status: { in: SHOW[show] } }),
    ...(filter && {
      description: { contains: filter, mode: 'insensitive' as const },
    }),
  }
  const [rows, total] = await Promise.all([
    prisma.maintenanceRequest.findMany({
      where,
      select: reporterSelect,
      orderBy: [order ?? { createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      skip: (page - 1) * limit,
    }),
    prisma.maintenanceRequest.count({ where }),
  ])
  return {
    data: rows.map((r) => toReporterView(userId, r)),
    meta: { page, limit, total },
  }
}

export async function getMyReport(userId: string, requestId: string) {
  const row = await prisma.maintenanceRequest.findFirst({
    where: { id: requestId, creatorId: userId, deletedAt: null },
    select: reporterSelect,
  })
  if (!row) throw new AppError('Maintenance request not found', 404)
  return toReporterView(userId, row)
}

export const listMaintenanceRequestsOfUnit = (
  unitId: string,
  pagination: z.infer<typeof PaginationSchema>,
) => listRequests({ deletedAt: null, unitId }, pagination)

export const listMaintenanceRequestsOfComplex = (
  complexId: string,
  pagination: z.infer<typeof PaginationSchema>,
) => listRequests({ deletedAt: null, unit: { complexId } }, pagination)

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

const SHOW: Record<
  NonNullable<ListMaintenanceQuery['show']>,
  MaintenanceStatus[]
> = {
  open: OPEN,
  closed: [MaintenanceStatus.COMPLETED, MaintenanceStatus.CANCELED],
  completed: [MaintenanceStatus.COMPLETED],
  canceled: [MaintenanceStatus.CANCELED],
}

const withVendor = {
  unit: true,
  vendor: { include: { user: { omit: { password: true } } } },
  photos: photoSummary,
} satisfies Prisma.MaintenanceRequestInclude

/** One request in a complex they manage, with who reported it and how to reach them */
export async function getMaintenanceRequest(
  staffId: string,
  requestId: string,
) {
  const person = { firstName: true, lastName: true, phone: true } as const
  const request = await prisma.maintenanceRequest.findFirst({
    where: { id: requestId, ...managedBy(staffId) },
    include: {
      unit: {
        select: {
          id: true,
          label: true,
          complex: { select: { id: true, name: true } },
        },
      },
      vendor: { include: { user: { select: { email: true } } } },
      photos: photoSummary,
      creator: {
        select: {
          staff: { select: person },
          tenant: { select: person },
          vendor: { select: person },
        },
      },
    },
  })
  if (!request) throw new AppError('Maintenance request not found', 404)
  const { creator, vendor, ...rest } = request
  const reporter = creator.tenant ?? creator.staff ?? creator.vendor
  return {
    ...rest,
    vendor: vendor && toVendorView(vendor),
    reporter: reporter && {
      ...reporter,
      role: creator.tenant ? 'Tenant' : creator.staff ? 'Staff' : 'Vendor',
    },
  }
}

/**
 * A landlord editing a request in one of their own complexes. Planning a
 * visit, finishing and cancelling only work while it is open, and the people
 * involved are told in the same transaction, as when a vendor does it.
 */
export const updateMaintenanceRequest = async (
  staff: { id: string; userId: string },
  requestId: string,
  input: UpdateMaintenanceRequestInput,
) => {
  const moves = Boolean(input.status || input.scheduledFor)
  const before = await prisma.maintenanceRequest.findFirst({
    where: { id: requestId, ...managedBy(staff.id) },
    select: {
      status: true,
      scheduledFor: true,
      vendor: {
        select: { email: true, user: { select: { id: true, email: true } } },
      },
    },
  })
  // Someone else's request looks exactly like one that doesn't exist
  if (!before) throw new AppError('Maintenance request not found', 404)

  return prisma.$transaction(async (tx) => {
    const { count } = await tx.maintenanceRequest.updateMany({
      where: { id: requestId, ...(moves && { status: { in: OPEN } }) },
      data: {
        ...input,
        ...(input.status === MaintenanceStatus.COMPLETED && {
          completedAt: input.completedAt ?? new Date(),
        }),
      },
    })
    if (count === 0) {
      throw new AppError('This request is already completed or cancelled', 409)
    }
    const view = await tx.maintenanceRequest.findUniqueOrThrow({
      where: { id: requestId },
      select: noticeSelect,
    })
    const reporter = toReporter(view, staff.userId)
    if (input.status === MaintenanceStatus.COMPLETED) {
      await notify(tx, msg.maintenanceCompleted(view), reporter)
    } else if (input.status === MaintenanceStatus.CANCELED) {
      await notify(tx, msg.maintenanceCanceled(view, 'REPORTER'), reporter)
      if (before.vendor) {
        await notify(tx, msg.maintenanceCanceled(view, 'VENDOR'), [
          {
            userId: before.vendor.user?.id ?? null,
            email: before.vendor.user?.email ?? before.vendor.email,
          },
        ])
      }
    } else if (
      input.scheduledFor &&
      input.scheduledFor.getTime() !== before.scheduledFor?.getTime()
    ) {
      await notify(
        tx,
        msg.maintenanceScheduled(view, view.scheduledFor),
        reporter,
      )
    }
    return tx.maintenanceRequest.findUniqueOrThrow({
      where: { id: requestId },
      include: withVendor,
    })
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
 * A vendor's job: what they need to do the work (the place, the problem, who
 * manages it) and nothing else: no tenant details, no leases.
 */
const jobSelect = {
  id: true,
  description: true,
  photos: {
    ...photoSummary,
    select: { ...photoSummary.select, uploadedById: true },
  },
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
} satisfies Prisma.MaintenanceRequestSelect

const toJobView = (
  userId: string,
  {
    unit,
    photos,
    ...job
  }: Prisma.MaintenanceRequestGetPayload<{ select: typeof jobSelect }>,
) => ({
  ...job,
  photos: photos.map(markMine(userId)),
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
})

type VendorLogin = { id: string; userId: string }

export async function getAssignedJob(vendor: VendorLogin, requestId: string) {
  const job = await prisma.maintenanceRequest.findFirst({
    where: { id: requestId, vendorId: vendor.id, deletedAt: null },
    select: jobSelect,
  })
  if (!job) throw new AppError('Maintenance request not found', 404)
  return toJobView(vendor.userId, job)
}

export async function listAssignedToVendor(
  vendor: VendorLogin,
  { page, limit, show }: ListMaintenanceQuery,
) {
  const where: Prisma.MaintenanceRequestWhereInput = {
    vendorId: vendor.id,
    deletedAt: null,
    ...(show && { status: { in: SHOW[show] } }),
  }
  const [data, total] = await Promise.all([
    prisma.maintenanceRequest.findMany({
      where,
      select: jobSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * limit,
      take: Math.min(limit, 100),
    }),
    prisma.maintenanceRequest.count({ where }),
  ])
  return {
    data: data.map((job) => toJobView(vendor.userId, job)),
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
    notice: async (tx, view, vendorUserId) => {
      await notify(
        tx,
        msg.maintenanceScheduled(view, view.scheduledFor),
        toReporter(view, vendorUserId),
      )
      // The landlord pays, so they hear the price as well as the day
      const vendor = await tx.vendor.findUniqueOrThrow({
        where: { id: vendorId },
        select: { firstName: true, lastName: true },
      })
      await notify(
        tx,
        msg.maintenanceQuoted(
          view,
          `${vendor.firstName} ${vendor.lastName}`,
          input,
        ),
        await complexStaff(tx, view.unit.complexId),
      )
    },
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
