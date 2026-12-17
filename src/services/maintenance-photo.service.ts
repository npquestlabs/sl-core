/**
 * Photos on maintenance requests: what's broken, and (from the vendor) the
 * finished repair. Private: only the people involved in the request see them.
 */
import { randomUUID } from 'crypto'
import { prisma } from '../configs/prisma'
import { logger } from '../configs/logger'
import { AppError } from '../util/error'
import { normalizePhoto } from '../util/image'
import { getStorage } from './storage.service'
import { LocalUser } from '../types'
import { MaintenanceStatus, Prisma } from '../../generated/prisma'

/** Enough to show the problem; keeps a request from becoming a photo album */
export const MAX_PHOTOS_PER_REQUEST = 6

/**
 * Who is involved in a request: whoever reported it, the landlords managing
 * its complex, and the vendor it's assigned to now (a vendor who was taken
 * off the job loses access with it).
 */
export const involvedIn = (
  user: LocalUser,
): Prisma.MaintenanceRequestWhereInput => ({
  deletedAt: null,
  OR: [
    { creatorId: user.id },
    ...(user.staff
      ? [
          {
            unit: {
              complex: { assignments: { some: { staffId: user.staff.id } } },
            },
          },
        ]
      : []),
    ...(user.vendor ? [{ vendorId: user.vendor.id }] : []),
  ],
})

async function findRequest(user: LocalUser, requestId: string) {
  const request = await prisma.maintenanceRequest.findFirst({
    where: { id: requestId, ...involvedIn(user) },
    select: {
      id: true,
      status: true,
      unit: {
        select: {
          complex: { select: { assignments: { select: { staffId: true } } } },
        },
      },
    },
  })
  // Not involved looks the same as not there
  if (!request) throw new AppError('Maintenance request not found', 404)
  return request
}

const photoView = {
  id: true,
  width: true,
  height: true,
  sizeBytes: true,
  createdAt: true,
  uploadedBy: {
    select: {
      id: true,
      staff: { select: { firstName: true, lastName: true } },
      tenant: { select: { firstName: true, lastName: true } },
      vendor: { select: { firstName: true, lastName: true } },
    },
  },
} satisfies Prisma.MaintenancePhotoSelect

type PhotoRow = Prisma.MaintenancePhotoGetPayload<{ select: typeof photoView }>

/** Who took it, as a name and a role: nothing else about them */
function present({ uploadedBy, ...photo }: PhotoRow) {
  const { staff, tenant, vendor, id } = uploadedBy
  const person = staff ?? tenant ?? vendor
  return {
    ...photo,
    uploadedBy: {
      id,
      name: person ? `${person.firstName} ${person.lastName}` : null,
      role: staff ? 'Staff' : tenant ? 'Tenant' : vendor ? 'Vendor' : null,
    },
  }
}

export async function addPhoto(
  user: LocalUser,
  requestId: string,
  upload: Buffer,
) {
  const request = await findRequest(user, requestId)
  if (request.status === MaintenanceStatus.CANCELED) {
    throw new AppError('This request was cancelled', 409)
  }
  const count = await prisma.maintenancePhoto.count({
    where: { requestId, deletedAt: null },
  })
  if (count >= MAX_PHOTOS_PER_REQUEST) {
    throw new AppError(
      `A request can have at most ${MAX_PHOTOS_PER_REQUEST} photos; remove one first`,
      409,
    )
  }

  // Decoded and re-encoded before anything is stored: the upload itself never is
  const photo = await normalizePhoto(upload)

  const id = randomUUID()
  const storageKey = `maintenance/${requestId}/${id}`
  const thumbKey = `maintenance/${requestId}/${id}-thumb`
  const storage = getStorage()

  // Bytes first, then the record (as for lease documents): a failed record
  // leaves at worst an orphaned file, never a record pointing at nothing
  await storage.put(storageKey, photo.full)
  await storage.put(thumbKey, photo.thumb)
  try {
    const row = await prisma.maintenancePhoto.create({
      data: {
        id,
        requestId,
        uploadedById: user.id,
        storageKey,
        thumbKey,
        width: photo.width,
        height: photo.height,
        sizeBytes: photo.full.length,
      },
      select: photoView,
    })
    return present(row)
  } catch (error) {
    for (const key of [storageKey, thumbKey]) {
      await storage
        .remove(key)
        .catch((e) =>
          logger.error(`Orphaned photo ${key} could not be removed`, e),
        )
    }
    throw error
  }
}

export async function listPhotos(user: LocalUser, requestId: string) {
  await findRequest(user, requestId)
  const rows = await prisma.maintenancePhoto.findMany({
    where: { requestId, deletedAt: null },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: photoView,
  })
  return rows.map(present)
}

async function findPhoto(user: LocalUser, requestId: string, photoId: string) {
  const request = await findRequest(user, requestId)
  const photo = await prisma.maintenancePhoto.findFirst({
    where: { id: photoId, requestId, deletedAt: null },
  })
  if (!photo) throw new AppError('Photo not found', 404)
  return { request, photo }
}

export async function readPhoto(
  user: LocalUser,
  requestId: string,
  photoId: string,
  size: 'full' | 'thumb',
) {
  const { photo } = await findPhoto(user, requestId, photoId)
  return getStorage().get(size === 'thumb' ? photo.thumbKey : photo.storageKey)
}

/**
 * Remove a photo: whoever took it, or a landlord managing the complex.
 * Unlike a lease document (kept as evidence), a photo of someone's home is
 * gone when they remove it: the record is marked deleted and the bytes erased.
 */
export async function removePhoto(
  user: LocalUser,
  requestId: string,
  photoId: string,
) {
  const { request, photo } = await findPhoto(user, requestId, photoId)
  const managesComplex =
    Boolean(user.staff) &&
    request.unit.complex.assignments.some((a) => a.staffId === user.staff!.id)
  if (!managesComplex && photo.uploadedById !== user.id) {
    throw new AppError(
      'Only whoever took the photo, or the landlord, can remove it',
      403,
    )
  }
  await prisma.maintenancePhoto.update({
    where: { id: photo.id },
    data: { deletedAt: new Date() },
  })
  const storage = getStorage()
  for (const key of [photo.storageKey, photo.thumbKey]) {
    await storage
      .remove(key)
      .catch((e) => logger.error(`Removed photo ${key} could not be erased`, e))
  }
}
