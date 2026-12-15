import { randomUUID } from 'crypto'
import { prisma } from '../configs/prisma'
import { logger } from '../configs/logger'
import { AppError } from '../util/error'
import { detectFileType } from '../util/file-type'
import { getStorage } from './storage.service'
import z from 'zod'
import { UpdateStaffSchema } from '../schemas/user.schema'
import { LeaseStatus, MaintenanceStatus } from '../../generated/prisma'
import { StaffSummary } from '../types'
import { listArrears } from './rent.service'

export const updateStaff = async (
  id: string,
  data: z.infer<typeof UpdateStaffSchema>,
) => {
  const staff = await prisma.staff.update({
    where: { id },
    data: {
      ...data,
    },
  })

  return presentStaff(staff)
}

/** The storage key is ours, not the client's business: say whether there is a logo */
function presentStaff<T extends { logoKey: string | null }>(staff: T) {
  const { logoKey, ...rest } = staff
  return { ...rest, hasLogo: Boolean(logoKey) }
}

export const getStaffWithPopulatedUser = async (id: string) => {
  const staff = await prisma.staff.findUnique({
    where: { id },
    include: {
      user: {
        omit: {
          password: true,
        },
      },
    },
    omit: {
      userId: true,
    },
  })

  return staff ? presentStaff(staff) : null
}

export async function getSummary(staffId: string): Promise<StaffSummary> {
  const whereClauseForManagedComplexes = {
    complex: {
      assignments: {
        some: { staffId },
      },
    },
    deletedAt: null,
  }

  const [
    totalUnits,
    totalComplexes,
    activeTenants,
    unitsWithExpiredLeases,
    pendingMaintenanceRequests,
  ] = await prisma.$transaction([
    prisma.unit.count({
      where: whereClauseForManagedComplexes,
    }),
    prisma.complex.count({
      where: {
        assignments: {
          some: { staffId },
        },
        deletedAt: null,
      },
    }),
    prisma.lease.count({
      where: {
        status: LeaseStatus.ACTIVE,
        deletedAt: null,
        unit: whereClauseForManagedComplexes,
      },
    }),
    prisma.unit.count({
      where: {
        ...whereClauseForManagedComplexes,
        leases: {
          some: {
            status: LeaseStatus.EXPIRED,
            deletedAt: null,
          },
        },
      },
    }),
    prisma.maintenanceRequest.count({
      where: {
        status: MaintenanceStatus.PENDING,
        deletedAt: null,
        unit: whereClauseForManagedComplexes,
      },
    }),
  ])

  const arrears = await listArrears(staffId)

  return {
    totalUnits,
    totalComplexes,
    activeTenants,
    unitsWithExpiredLeases,
    pendingMaintenanceRequests,
    leasesInArrears: arrears.total.leases,
    totalArrears: arrears.total.overdue,
  }
}

// ---- Letterhead logo -------------------------------------------------------------

export const MAX_LOGO_BYTES = 2 * 1024 * 1024 // a letterhead logo, not a photo shoot

/**
 * Stores a new logo and points the profile at it. Same order as lease uploads:
 * bytes first, then the record, then the old file is removed. A crash between
 * steps leaves at worst an unused file, never a profile pointing at nothing.
 */
export async function setLogo(staffId: string, data: Buffer) {
  const detected = detectFileType(data)
  if (!detected || detected.type === 'application/pdf') {
    throw new AppError('A logo must be a PNG or JPEG image', 415)
  }
  if (data.length > MAX_LOGO_BYTES) {
    throw new AppError('Logo is too large (max 2 MB)', 413)
  }

  const storage = getStorage()
  const key = `logos/${staffId}/${randomUUID()}`
  const { logoKey: oldKey } = await prisma.staff.findUniqueOrThrow({
    where: { id: staffId },
    select: { logoKey: true },
  })

  await storage.put(key, data)
  try {
    await prisma.staff.update({
      where: { id: staffId },
      data: { logoKey: key },
    })
  } catch (error) {
    await storage.remove(key).catch(() => undefined)
    throw error
  }
  if (oldKey) await removeQuietly(oldKey)
  return { contentType: detected.type, sizeBytes: data.length }
}

export async function getLogo(staffId: string) {
  const { logoKey } = await prisma.staff.findUniqueOrThrow({
    where: { id: staffId },
    select: { logoKey: true },
  })
  if (!logoKey) throw new AppError('No logo uploaded', 404)
  const data = await getStorage().get(logoKey)
  const contentType = detectFileType(data)?.type ?? 'application/octet-stream'
  return { data, contentType }
}

export async function removeLogo(staffId: string) {
  const { logoKey } = await prisma.staff.findUniqueOrThrow({
    where: { id: staffId },
    select: { logoKey: true },
  })
  if (!logoKey) return
  await prisma.staff.update({ where: { id: staffId }, data: { logoKey: null } })
  await removeQuietly(logoKey)
}

async function removeQuietly(key: string) {
  await getStorage()
    .remove(key)
    .catch((e) => logger.error(`Old logo ${key} could not be removed`, e))
}
