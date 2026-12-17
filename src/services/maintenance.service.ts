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
import { Prisma } from '../../generated/prisma'
import { complexStaff, notify, userRecipient } from './notification.service'
import * as msg from '../notifications/messages'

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

export const updateMaintenanceRequest = async (
  requestId: string,
  input: UpdateMaintenanceRequestInput,
) => {
  const updatedRequest = await prisma.maintenanceRequest.update({
    where: { id: requestId },
    data: {
      ...input,
    },
  })

  return updatedRequest
}

export const submitVendorResponse = async (
  requestId: string,
  vendorId: string,
  input: VendorResponseInput,
) => {
  const request = await prisma.maintenanceRequest.findUnique({
    where: { id: requestId },
  })

  if (!request) {
    throw new AppError('Maintenance request not found', 404)
  }

  if (request.vendorId !== vendorId) {
    throw new AppError('This request is not assigned to you', 403)
  }

  return prisma.$transaction(async (tx) => {
    const updatedRequest = await tx.maintenanceRequest.update({
      where: { id: requestId },
      data: {
        vendorResponse: input.vendorResponse,
        scheduledFor: input.scheduledFor,
        cost: input.cost,
        costCurrency: 'GHS',
        status: 'SCHEDULED',
      },
      include: {
        unit: true,
        vendor: { include: { user: { omit: { password: true } } } },
      },
    })
    const view = await tx.maintenanceRequest.findUniqueOrThrow({
      where: { id: requestId },
      select: noticeSelect,
    })
    await notify(
      tx,
      msg.maintenanceScheduled(view, view.scheduledFor),
      toReporter(view, updatedRequest.vendor?.userId),
    )
    return updatedRequest
  })
}

export const completeMaintenanceRequest = async (
  requestId: string,
  vendorId: string,
  input: CompleteMaintenanceInput,
) => {
  const request = await prisma.maintenanceRequest.findUnique({
    where: { id: requestId },
  })

  if (!request) {
    throw new AppError('Maintenance request not found', 404)
  }

  if (request.vendorId !== vendorId) {
    throw new AppError('This request is not assigned to you', 403)
  }

  return prisma.$transaction(async (tx) => {
    const updatedRequest = await tx.maintenanceRequest.update({
      where: { id: requestId },
      data: {
        completedAt: input.completedAt,
        cost: input.cost,
        status: 'COMPLETED',
        paymentStatus: input.receiptUrl ? 'PAID' : 'PENDING',
      },
      include: {
        unit: true,
        vendor: { include: { user: { omit: { password: true } } } },
      },
    })
    const view = await tx.maintenanceRequest.findUniqueOrThrow({
      where: { id: requestId },
      select: noticeSelect,
    })
    // The reporter, and the landlord who will be settling the vendor's bill
    const managers = await complexStaff(tx, view.unit.complexId)
    await notify(tx, msg.maintenanceCompleted(view), [
      ...toReporter(view, updatedRequest.vendor?.userId),
      ...managers,
    ])
    return updatedRequest
  })
}

export async function countMaintenances(
  where: Prisma.MaintenanceRequestWhereInput = {},
) {
  return prisma.maintenanceRequest.count({
    where,
  })
}
