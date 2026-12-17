import { createHash, randomUUID } from 'crypto'
import { audit } from './audit.service'
import path from 'path'
import { prisma } from '../configs/prisma'
import { logger } from '../configs/logger'
import { AppError } from '../util/error'
import { LocalUser } from '../types'
import { LeaseDocumentKind } from '../../generated/prisma'
import { leaseAccessScope } from './lease.service'
import { getStorage } from './storage.service'
import { detectFileType } from '../util/file-type'

/** Keeps one lease from becoming a free file host. */
export const MAX_DOCUMENTS_PER_LEASE = 50

type UploadedFile = { buffer: Buffer; originalname: string; mimetype: string }

const documentView = {
  id: true,
  leaseId: true,
  kind: true,
  title: true,
  fileName: true,
  contentType: true,
  sizeBytes: true,
  sha256: true,
  createdAt: true,
  uploadedBy: {
    select: {
      id: true,
      staff: { select: { firstName: true, lastName: true } },
      tenant: { select: { firstName: true, lastName: true } },
    },
  },
} as const

type DocumentRow = {
  uploadedBy: {
    id: string
    staff: { firstName: string; lastName: string } | null
    tenant: { firstName: string; lastName: string } | null
  }
}

/** Who uploaded it, as "Ama Mensah (landlord)". No other details about them. */
function present<T extends DocumentRow>(doc: T) {
  const { staff, tenant, id } = doc.uploadedBy
  const person = staff ?? tenant
  return {
    ...doc,
    uploadedBy: {
      id,
      name: person ? `${person.firstName} ${person.lastName}` : null,
      role: staff ? 'Staff' : tenant ? 'Tenant' : null,
    },
  }
}

/** A filename safe to store and to put in a download header. */
export function cleanFileName(name: string, ext: string) {
  const base = path
    .basename(name.replace(/\\/g, '/'))
    .replace(/[^\w.\- ()]/g, '_') // no quotes, slashes, control characters
    .replace(/^\.+/, '')
    .slice(0, 200)
    .trim()
  const stem = base.replace(/\.[^.]*$/, '') || 'document'
  return `${stem}.${ext}`
}

async function findLease(user: LocalUser, leaseId: string) {
  const lease = await prisma.lease.findFirst({
    where: { id: leaseId, deletedAt: null, ...leaseAccessScope(user) },
    select: { id: true },
  })
  if (!lease) throw new AppError('Lease not found or access denied', 404)
  return lease
}

export async function uploadLeaseDocument(
  user: LocalUser,
  leaseId: string,
  file: UploadedFile,
  input: { kind: LeaseDocumentKind; title?: string },
) {
  await findLease(user, leaseId)

  const count = await prisma.leaseDocument.count({
    where: { leaseId, deletedAt: null },
  })
  if (count >= MAX_DOCUMENTS_PER_LEASE) {
    throw new AppError(
      `A lease can hold at most ${MAX_DOCUMENTS_PER_LEASE} documents; remove some first`,
      409,
    )
  }

  const detected = detectFileType(file.buffer)
  if (!detected)
    throw new AppError('Only PDF, JPEG and PNG files are accepted', 415)

  const storageKey = `leases/${leaseId}/${randomUUID()}`
  const storage = getStorage()

  // Two systems, no shared transaction. Bytes first, then the record: if the
  // record fails we delete the bytes; if that fails too, an orphaned file is
  // harmless. The reverse order could leave a record pointing at nothing.
  await storage.put(storageKey, file.buffer)
  try {
    const doc = await prisma.leaseDocument.create({
      data: {
        leaseId,
        uploadedById: user.id,
        kind: input.kind,
        title: input.title,
        fileName: cleanFileName(file.originalname, detected.ext),
        contentType: detected.type,
        sizeBytes: file.buffer.length,
        sha256: createHash('sha256').update(file.buffer).digest('hex'),
        storageKey,
      },
      select: documentView,
    })
    return present(doc)
  } catch (error) {
    await storage
      .remove(storageKey)
      .catch((e) =>
        logger.error(`Orphaned upload ${storageKey} could not be removed`, e),
      )
    throw error
  }
}

export async function listLeaseDocuments(user: LocalUser, leaseId: string) {
  await findLease(user, leaseId)
  const docs = await prisma.leaseDocument.findMany({
    where: { leaseId, deletedAt: null },
    orderBy: { createdAt: 'desc' },
    select: documentView,
  })
  return docs.map(present)
}

async function findDocument(
  user: LocalUser,
  leaseId: string,
  documentId: string,
) {
  await findLease(user, leaseId)
  const doc = await prisma.leaseDocument.findFirst({
    where: { id: documentId, leaseId, deletedAt: null },
  })
  if (!doc) throw new AppError('Document not found', 404)
  return doc
}

export async function readLeaseDocument(
  user: LocalUser,
  leaseId: string,
  documentId: string,
) {
  const doc = await findDocument(user, leaseId, documentId)
  const data = await getStorage().get(doc.storageKey)
  return { doc, data }
}

/**
 * Hides a document from the lease. The bytes and the record are kept: a
 * contract that was once attached is evidence, and "deleted" ones can be
 * recovered by support. Staff managing the lease may remove any document;
 * anyone else only what they uploaded themselves.
 */
export async function removeLeaseDocument(
  user: LocalUser,
  leaseId: string,
  documentId: string,
) {
  const doc = await findDocument(user, leaseId, documentId)
  const managesLease =
    Boolean(user.staff) &&
    (await prisma.lease.count({
      where: {
        id: leaseId,
        unit: {
          complex: { assignments: { some: { staffId: user.staff!.id } } },
        },
      },
    })) > 0
  if (!managesLease && doc.uploadedById !== user.id) {
    throw new AppError('Only the uploader or the landlord can remove this', 403)
  }
  await prisma.$transaction(async (tx) => {
    await tx.leaseDocument.update({
      where: { id: doc.id },
      data: { deletedAt: new Date() },
    })
    await audit(
      'lease_document.deleted',
      { target: { type: 'lease_document', id: doc.id }, meta: { leaseId } },
      tx,
    )
  })
}
