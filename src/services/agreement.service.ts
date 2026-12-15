/**
 * Signing a tenancy agreement.
 *
 *   draft lease ──send──▶ agreement vN (SENT, terms frozen)
 *        ▲                     │ tenant signs (typed name + emailed code)
 *        │ edit / changes      │ landlord countersigns
 *        └──── vN VOID ◀───────┤
 *                              ▼
 *                 vN SIGNED: PDF rendered once, stored privately with its
 *                 SHA-256; the lease becomes ACTIVE
 *
 * The lease row stays editable while it's a draft; the agreement row never
 * changes what it says. Any edit voids the sent version, so nobody can sign
 * terms that are no longer the ones on the table.
 */
import { createHash, randomInt } from 'crypto'
import { prisma } from '../configs/prisma'
import envConfig from '../configs/environment'
import { logger } from '../configs/logger'
import { AppError } from '../util/error'
import { LocalUser } from '../types'
import {
  AgreementStatus,
  LeaseDocumentKind,
  LeaseStatus,
  Prisma,
  SigningParty,
} from '../../generated/prisma'
import {
  AgreementTerms,
  agreementLeaseInclude,
  partyName,
  termsFromLease,
  typedNameMatches,
} from '../util/agreement-terms'
import { leaseAgreementPdf, loadLogo } from '../documents'
import { maskIdNumber } from '../schemas/terms.schema'
import { SignAgreementInput } from '../schemas/agreement.schema'
import { createOtp, verifyOtp } from './otp.service'
import { getStorage } from './storage.service'
import { leaseAccessScope, voidSentAgreements } from './lease.service'
import {
  sendAgreementCompletedEmail,
  sendAgreementSignedByTenantEmail,
  sendAgreementToSignEmail,
  sendChangesRequestedEmail,
  sendSigningCodeEmail,
} from '../util/email'

export const SIGNING_CODE_MINUTES = 10

/** The code that signs one agreement version, and nothing else */
const signingPurpose = (agreementId: string) => `agreement:${agreementId}`

// No 0/O, 1/I/L: people type these from paper
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

/** 8 random characters, e.g. 7QF4-K2MX: about 39 bits, and the endpoint is rate limited */
function newVerificationCode() {
  const chars = Array.from(
    { length: 8 },
    () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)],
  ).join('')
  return `${chars.slice(0, 4)}-${chars.slice(4)}`
}

/** "kofi.boateng@gmail.com" -> "ko•••@gmail.com" */
export function maskEmail(email: string) {
  const [local, domain] = email.split('@')
  return `${local.slice(0, Math.min(2, local.length))}•••@${domain}`
}

const premisesLine = (t: AgreementTerms) =>
  `Unit ${t.premises.unitLabel}, ${t.premises.complexName}`

/** Emails are a side effect: a failed send must not undo a signature */
const quietly = (what: string, p: Promise<unknown>) =>
  p.catch((e) => logger.error(`Agreement email failed (${what})`, e))

// ---- loading --------------------------------------------------------------------

const agreementInclude = {
  signatures: { orderBy: { signedAt: 'asc' } },
} satisfies Prisma.LeaseAgreementInclude

type AgreementWithSignatures = Prisma.LeaseAgreementGetPayload<{
  include: typeof agreementInclude
}>

async function loadLease(user: LocalUser, leaseId: string) {
  const lease = await prisma.lease.findFirst({
    where: { id: leaseId, deletedAt: null, ...leaseAccessScope(user) },
    include: agreementLeaseInclude,
  })
  if (!lease) throw new AppError('Lease not found or access denied', 404)
  return lease
}

async function currentSent(leaseId: string) {
  const agreement = await prisma.leaseAgreement.findFirst({
    where: { leaseId, status: AgreementStatus.SENT },
    include: agreementInclude,
  })
  if (!agreement) {
    throw new AppError(
      'No agreement is waiting to be signed for this lease',
      409,
    )
  }
  return agreement
}

/**
 * Who this user signs as. Only the people named in the agreement sign it:
 * the lease's tenant, and the landlord who made the lease. A co-manager of
 * the complex can see and send it, but can't sign in someone else's name.
 */
function partyFor(
  user: LocalUser,
  lease: { tenantId: string; staffId: string },
): SigningParty {
  if (user.tenant?.id === lease.tenantId) return SigningParty.TENANT
  if (user.staff?.id === lease.staffId) return SigningParty.LANDLORD
  throw new AppError(
    'Only the landlord and tenant named in the agreement can sign it',
    403,
  )
}

/** Who still has to sign. The tenant signs first, then the landlord countersigns */
function awaiting(a: AgreementWithSignatures): SigningParty | null {
  if (a.status !== AgreementStatus.SENT) return null
  const signed = new Set(a.signatures.map((s) => s.party))
  if (!signed.has(SigningParty.TENANT)) return SigningParty.TENANT
  if (!signed.has(SigningParty.LANDLORD)) return SigningParty.LANDLORD
  return null
}

/** What the API shows. ID numbers in the terms are masked for both sides */
function present(a: AgreementWithSignatures) {
  const terms = a.terms as AgreementTerms
  const mask = (p: AgreementTerms['landlord']) => ({
    ...p,
    idNumber: maskIdNumber(p.idNumber),
  })
  return {
    id: a.id,
    leaseId: a.leaseId,
    version: a.version,
    status: a.status,
    awaiting: awaiting(a),
    verificationCode: a.verificationCode,
    sha256: a.sha256,
    sentAt: a.sentAt,
    signedAt: a.signedAt,
    voidedAt: a.voidedAt,
    voidReason: a.voidReason,
    signatures: a.signatures.map((s) => ({
      party: s.party,
      typedName: s.typedName,
      signedAt: s.signedAt,
      otpSentTo: s.otpSentTo,
      witnessName: s.witnessName,
    })),
    terms: {
      ...terms,
      landlord: mask(terms.landlord),
      tenant: mask(terms.tenant),
    },
  }
}

/** An active lease on the same unit for overlapping dates blocks activation */
async function assertNoOverlap(
  db: Prisma.TransactionClient,
  lease: { id: string; unitId: string; startedAt: Date; endsAt: Date },
) {
  const clash = await db.lease.findFirst({
    where: {
      id: { not: lease.id },
      unitId: lease.unitId,
      deletedAt: null,
      status: { in: [LeaseStatus.ACTIVE, LeaseStatus.PENDING] },
      startedAt: { lte: lease.endsAt },
      endsAt: { gte: lease.startedAt },
    },
    select: { id: true },
  })
  if (clash) {
    throw new AppError(
      'Another active lease covers this unit for these dates',
      409,
    )
  }
}

// ---- landlord: send ---------------------------------------------------------------

export async function sendForSigning(user: LocalUser, leaseId: string) {
  const lease = await loadLease(user, leaseId)
  if (!user.staff) throw new AppError('Only staff can send an agreement', 403)
  if (lease.status !== LeaseStatus.DRAFT) {
    throw new AppError('Only a draft lease can be sent for signing', 409)
  }
  // Signing happens in the tenant's account, with a code to their login email
  if (!lease.tenant.userId || !lease.tenant.user) {
    throw new AppError(
      'The tenant has no account yet. Send them an invite first (POST /tenants/:id/invite)',
      409,
    )
  }

  const terms = termsFromLease(lease)
  await assertNoOverlap(prisma, lease)

  const agreement = await prisma.$transaction(async (tx) => {
    const last = await tx.leaseAgreement.findFirst({
      where: { leaseId },
      orderBy: { version: 'desc' },
      select: { version: true },
    })
    const version = (last?.version ?? 0) + 1
    await voidSentAgreements(tx, leaseId, `Replaced by version ${version}`)
    return tx.leaseAgreement.create({
      data: {
        leaseId,
        version,
        terms: terms as unknown as Prisma.InputJsonValue,
        verificationCode: newVerificationCode(),
      },
      include: agreementInclude,
    })
  })

  await quietly(
    'sent',
    sendAgreementToSignEmail(
      lease.tenant.user.email,
      lease.tenant.firstName,
      terms.landlord.businessName ?? partyName(terms.landlord),
      premisesLine(terms),
      leaseId,
    ),
  )
  return present(agreement)
}

// ---- both: read ---------------------------------------------------------------------

export async function listAgreements(user: LocalUser, leaseId: string) {
  await loadLease(user, leaseId)
  const agreements = await prisma.leaseAgreement.findMany({
    where: { leaseId },
    orderBy: { version: 'desc' },
    include: agreementInclude,
  })
  return agreements.map(present)
}

/**
 * The agreement PDF. Once signed: the stored original, checked against its
 * fingerprint before it is served. Before that: a preview rendered live from
 * the lease, marked as a draft.
 */
export async function agreementPdf(user: LocalUser, leaseId: string) {
  const lease = await loadLease(user, leaseId)
  const signed = await prisma.leaseAgreement.findFirst({
    where: { leaseId, status: AgreementStatus.SIGNED },
    orderBy: { version: 'desc' },
  })

  if (signed?.storageKey && signed.sha256) {
    const data = await getStorage().get(signed.storageKey)
    const actual = createHash('sha256').update(data).digest('hex')
    if (actual !== signed.sha256) {
      // Storage returned different bytes than we signed: never serve them
      logger.error(`Signed agreement ${signed.id} failed its integrity check`)
      throw new AppError('The signed agreement could not be verified', 500)
    }
    return {
      fileName: `tenancy-agreement-${leaseId}-v${signed.version}-signed.pdf`,
      data,
    }
  }

  return {
    fileName: `tenancy-agreement-${leaseId}.pdf`,
    data: await leaseAgreementPdf(termsFromLease(lease), undefined, {
      draft: lease.status === LeaseStatus.DRAFT,
      terminatedAt: lease.terminatedAt,
      logo: await loadLogo(lease.staff.logoKey),
    }),
  }
}

// ---- both: sign ---------------------------------------------------------------------

export async function requestSigningCode(user: LocalUser, leaseId: string) {
  const lease = await loadLease(user, leaseId)
  const party = partyFor(user, lease)
  const agreement = await currentSent(leaseId)
  assertMayStillSign(agreement, party)

  const code = randomInt(100000, 1000000).toString()
  const terms = agreement.terms as AgreementTerms
  await createOtp(
    user.email,
    code,
    SIGNING_CODE_MINUTES,
    signingPurpose(agreement.id),
  )
  await sendSigningCodeEmail(user.email, code, premisesLine(terms))

  return {
    sentTo: maskEmail(user.email),
    expiresInMinutes: SIGNING_CODE_MINUTES,
    // Like registration codes: exposed outside production so tests and dev work
    ...(!envConfig.isProduction ? { code } : {}),
  }
}

function assertMayStillSign(a: AgreementWithSignatures, party: SigningParty) {
  if (a.signatures.some((s) => s.party === party)) {
    throw new AppError('You have already signed this agreement', 409)
  }
  if (
    party === SigningParty.LANDLORD &&
    !a.signatures.some((s) => s.party === SigningParty.TENANT)
  ) {
    throw new AppError('The tenant signs first, then you countersign', 409)
  }
}

export async function signAgreement(
  user: LocalUser,
  leaseId: string,
  input: SignAgreementInput,
  meta: { ip?: string; userAgent?: string },
) {
  const lease = await loadLease(user, leaseId)
  const party = partyFor(user, lease)
  const agreement = await currentSent(leaseId)
  assertMayStillSign(agreement, party)

  const terms = agreement.terms as AgreementTerms
  const named = party === SigningParty.TENANT ? terms.tenant : terms.landlord
  if (!typedNameMatches(input.typedName, named)) {
    throw new AppError(
      `Type your name as it appears in the agreement: ${partyName(named)}`,
      400,
    )
  }
  const address = input.address ?? named.address
  if (!address) {
    throw new AppError('Give your current address: the agreement needs it', 400)
  }

  // Last, so a mistake above doesn't burn the code
  if (
    !(await verifyOtp(user.email, input.code, signingPurpose(agreement.id)))
  ) {
    throw new AppError('Invalid or expired code', 400)
  }

  const signature = {
    agreementId: agreement.id,
    party,
    userId: user.id,
    typedName: input.typedName.trim(),
    otpSentTo: maskEmail(user.email),
    ipAddress: meta.ip?.slice(0, 64) ?? null,
    userAgent: meta.userAgent?.slice(0, 512) ?? null,
    signerAddress: address,
    signerIdType: input.idType ?? named.idType,
    signerIdNumber: input.idNumber ?? named.idNumber,
    witnessName: input.witness?.name ?? null,
    witnessAddress: input.witness?.address ?? null,
    witnessPhone: input.witness?.phone ?? null,
    signedAt: new Date(),
  }
  const isLast = agreement.signatures.length === 1 // the other party already signed

  try {
    if (isLast) {
      await completeAgreement(lease, agreement, signature)
    } else {
      await prisma.$transaction(async (tx) => {
        await tx.agreementSignature.create({ data: signature })
        // Voided while we were checking the code? Then this signature is for nothing
        const still = await tx.leaseAgreement.count({
          where: { id: agreement.id, status: AgreementStatus.SENT },
        })
        if (!still) throw new AppError('This agreement was withdrawn', 409)
      })
    }
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      throw new AppError('You have already signed this agreement', 409)
    }
    throw error
  }

  // The tenant's own record: what they declared when signing becomes their profile
  if (party === SigningParty.TENANT && (input.address || input.idNumber)) {
    await prisma.tenant.update({
      where: { id: lease.tenantId },
      data: {
        ...(input.address ? { address: input.address } : {}),
        ...(input.idType && input.idNumber
          ? { idType: input.idType, idNumber: input.idNumber }
          : {}),
      },
    })
  }

  if (isLast) {
    const recipients = [lease.staff.user.email, lease.tenant.user?.email]
    for (const to of recipients.filter((e): e is string => Boolean(e))) {
      await quietly(
        'completed',
        sendAgreementCompletedEmail(to, premisesLine(terms), leaseId),
      )
    }
  } else {
    await quietly(
      'tenant signed',
      sendAgreementSignedByTenantEmail(
        lease.staff.user.email,
        partyName(terms.tenant),
        premisesLine(terms),
      ),
    )
  }

  const updated = await prisma.leaseAgreement.findUniqueOrThrow({
    where: { id: agreement.id },
    include: agreementInclude,
  })
  return present(updated)
}

/**
 * The second signature. Render the PDF with both signatures, store it, then in
 * one transaction: record the signature, mark the agreement SIGNED with the
 * file's fingerprint, and make the lease ACTIVE. Bytes first, like uploads: if
 * the transaction fails the file is removed, so no record ever points at nothing.
 */
async function completeAgreement(
  lease: {
    id: string
    unitId: string
    startedAt: Date
    endsAt: Date
    staff: { logoKey: string | null }
  },
  agreement: AgreementWithSignatures,
  signature: Prisma.AgreementSignatureUncheckedCreateInput & { signedAt: Date },
) {
  await assertNoOverlap(prisma, lease)

  const pdf = await leaseAgreementPdf(
    agreement.terms as AgreementTerms,
    {
      version: agreement.version,
      verificationCode: agreement.verificationCode,
      signatures: [
        ...agreement.signatures,
        {
          ...signature,
          ipAddress: signature.ipAddress ?? null,
          signerAddress: signature.signerAddress ?? null,
          signerIdType: signature.signerIdType ?? null,
          signerIdNumber: signature.signerIdNumber ?? null,
          witnessName: signature.witnessName ?? null,
          witnessAddress: signature.witnessAddress ?? null,
          witnessPhone: signature.witnessPhone ?? null,
        },
      ],
    },
    // The logo as it is now, baked into the signed original
    { draft: false, logo: await loadLogo(lease.staff.logoKey) },
  )
  const sha256 = createHash('sha256').update(pdf).digest('hex')
  const storageKey = `agreements/${lease.id}/v${agreement.version}-${sha256.slice(0, 16)}`

  const storage = getStorage()
  await storage.put(storageKey, pdf)
  try {
    await prisma.$transaction(async (tx) => {
      await tx.agreementSignature.create({ data: signature })
      const done = await tx.leaseAgreement.updateMany({
        where: { id: agreement.id, status: AgreementStatus.SENT },
        data: {
          status: AgreementStatus.SIGNED,
          signedAt: signature.signedAt,
          storageKey,
          sha256,
        },
      })
      if (!done.count) throw new AppError('This agreement was withdrawn', 409)
      await assertNoOverlap(tx, lease)
      const activated = await tx.lease.updateMany({
        where: { id: lease.id, status: LeaseStatus.DRAFT },
        data: { status: LeaseStatus.ACTIVE },
      })
      if (!activated.count)
        throw new AppError('The lease is no longer a draft', 409)
    })
  } catch (error) {
    await storage
      .remove(storageKey)
      .catch((e) => logger.error(`Orphaned agreement ${storageKey}`, e))
    throw error
  }
}

// ---- tenant: ask for changes ----------------------------------------------------------

export async function requestChanges(
  user: LocalUser,
  leaseId: string,
  message: string,
) {
  const lease = await loadLease(user, leaseId)
  if (partyFor(user, lease) !== SigningParty.TENANT) {
    throw new AppError('Only the tenant can ask for changes', 403)
  }
  const agreement = await currentSent(leaseId)
  if (agreement.signatures.some((s) => s.party === SigningParty.TENANT)) {
    throw new AppError('You have already signed this agreement', 409)
  }

  const terms = agreement.terms as AgreementTerms
  await prisma.leaseAgreement.updateMany({
    where: { id: agreement.id, status: AgreementStatus.SENT },
    data: {
      status: AgreementStatus.VOID,
      voidedAt: new Date(),
      voidReason: `Changes requested by the tenant: ${message}`,
    },
  })
  await quietly(
    'changes requested',
    sendChangesRequestedEmail(
      lease.staff.user.email,
      partyName(terms.tenant),
      premisesLine(terms),
      message,
    ),
  )
  const updated = await prisma.leaseAgreement.findUniqueOrThrow({
    where: { id: agreement.id },
    include: agreementInclude,
  })
  return present(updated)
}

// ---- landlord: signed on paper ---------------------------------------------------------

/**
 * The other path: the parties signed a printed copy. The scan must be uploaded
 * first (kind SIGNED_AGREEMENT), so an active lease always has a signed record.
 */
export async function activateSignedOnPaper(user: LocalUser, leaseId: string) {
  const lease = await loadLease(user, leaseId)
  if (!user.staff) throw new AppError('Only staff can activate a lease', 403)
  if (lease.status !== LeaseStatus.DRAFT) {
    throw new AppError('Only a draft lease can be activated', 409)
  }
  const scan = await prisma.leaseDocument.count({
    where: {
      leaseId,
      kind: LeaseDocumentKind.SIGNED_AGREEMENT,
      deletedAt: null,
    },
  })
  if (!scan) {
    throw new AppError(
      'Upload the signed agreement first (POST /leases/:leaseId/documents, kind SIGNED_AGREEMENT)',
      409,
    )
  }

  return prisma.$transaction(async (tx) => {
    await assertNoOverlap(tx, lease)
    await voidSentAgreements(tx, leaseId, 'Signed on paper instead')
    const activated = await tx.lease.updateMany({
      where: { id: leaseId, status: LeaseStatus.DRAFT },
      data: { status: LeaseStatus.ACTIVE },
    })
    if (!activated.count)
      throw new AppError('The lease is no longer a draft', 409)
    return tx.lease.findUniqueOrThrow({ where: { id: leaseId } })
  })
}

// ---- public: verify a copy -----------------------------------------------------------------

/**
 * Anyone holding a copy can check it. Deliberately says little: the status,
 * when it was signed, and the fingerprint of the original, which matches the
 * PDF's SHA-256 if their copy is untouched. No names, no terms.
 */
export async function verify(code: string) {
  const a = await prisma.leaseAgreement.findUnique({
    where: { verificationCode: code.trim().toUpperCase() },
    select: {
      verificationCode: true,
      version: true,
      status: true,
      sentAt: true,
      signedAt: true,
      voidedAt: true,
      sha256: true,
    },
  })
  if (!a) throw new AppError('No agreement has this code', 404)
  return a
}
