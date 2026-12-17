import { createHash, randomBytes } from 'crypto'
import { prisma } from '../configs/prisma'
import { currentRequest } from '../configs/request-context'
import { Prisma, SessionEndReason } from '../../generated/prisma'
import { LocalUser } from '../types'
import { sanitizeUser } from '../util'
import { AppError } from '../util/error'
import { generateToken } from '../util/token'
import { audit } from './audit.service'

type Db = Prisma.TransactionClient | typeof prisma

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

export const SESSION = {
  /** Access tokens are checked without the database, so this is how long a
   *  signed-out device can keep using the one it holds */
  accessTtlSeconds: 15 * 60,
  /** Unused for this long, a refresh token dies: sign in again */
  idleDays: 14,
  /** However active, a session ends after this */
  maxDays: 30,
  /** Two tabs refreshing at once both send the same token: the second, inside
   *  this window, is turned away without ending the session */
  reuseGraceMs: 30_000,
}

export type SignInMethod =
  | 'password'
  | 'email_link'
  | 'google'
  | 'invite'
  | 'signup'

const hash = (token: string) => createHash('sha256').update(token).digest('hex')
const newRefreshToken = () => randomBytes(32).toString('base64url')

const withRoles = { staff: true, tenant: true, vendor: true } as const

function accessToken(user: LocalUser, sessionId: string, method: SignInMethod) {
  return generateToken(
    'access',
    { ...user, sid: sessionId, amr: method },
    { expiresIn: SESSION.accessTtlSeconds },
  )
}

async function addRefreshToken(db: Db, sessionId: string, sessionEnds: Date) {
  const token = newRefreshToken()
  const idleEnd = new Date(Date.now() + SESSION.idleDays * DAY)
  await db.refreshToken.create({
    data: {
      sessionId,
      tokenHash: hash(token),
      expiresAt: idleEnd < sessionEnds ? idleEnd : sessionEnds,
    },
  })
  return token
}

/** A new signed-in device: what every way of logging in ends with */
export async function startSession(
  user: LocalUser,
  method: SignInMethod,
  db: Db = prisma,
) {
  const ctx = currentRequest()
  const session = await db.session.create({
    data: {
      userId: user.id,
      method,
      expiresAt: new Date(Date.now() + SESSION.maxDays * DAY),
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    },
  })
  const refresh = await addRefreshToken(db, session.id, session.expiresAt)
  await audit(
    method === 'signup' ? 'auth.signup' : 'auth.login',
    {
      actorId: user.id,
      target: { type: 'session', id: session.id },
      meta: { method },
    },
    db,
  )
  return {
    access: accessToken(user, session.id, method),
    refresh,
    expiresIn: SESSION.accessTtlSeconds,
  }
}

const refreshDenied = () => new AppError('Session expired, sign in again', 401)

/**
 * Swaps a refresh token for a new pair. The user is read again, so a change
 * to their roles or name reaches the next access token.
 */
export async function refreshSession(token: string) {
  const now = new Date()
  const row = await prisma.refreshToken.findUnique({
    where: { tokenHash: hash(token) },
    include: { session: true },
  })
  if (!row) throw refreshDenied()
  const { session } = row

  if (row.usedAt) {
    // A token that was already swapped is being sent again. Within seconds:
    // two tabs racing. Later: someone else holds a copy. End the session, so
    // the copy (and the real device) must sign in again.
    if (now.getTime() - row.usedAt.getTime() > SESSION.reuseGraceMs) {
      await endSessions({ id: session.id }, 'REUSE_DETECTED')
      await audit('auth.refresh_reuse', {
        actorId: session.userId,
        target: { type: 'session', id: session.id },
      })
    }
    throw refreshDenied()
  }
  if (session.revokedAt || session.expiresAt <= now || row.expiresAt <= now) {
    throw refreshDenied()
  }

  return prisma.$transaction(async (tx) => {
    // Conditional, so two concurrent swaps of one token can't both succeed
    const { count } = await tx.refreshToken.updateMany({
      where: { id: row.id, usedAt: null },
      data: { usedAt: now },
    })
    if (count === 0) throw refreshDenied()

    const user = await tx.user.findUnique({
      where: { id: session.userId },
      omit: { password: true },
      include: withRoles,
    })
    if (!user) throw refreshDenied()

    await tx.session.update({
      where: { id: session.id },
      data: { lastUsedAt: now },
    })
    const refresh = await addRefreshToken(tx, session.id, session.expiresAt)
    return {
      tokens: {
        access: accessToken(
          sanitizeUser(user),
          session.id,
          session.method as SignInMethod,
        ),
        refresh,
        expiresIn: SESSION.accessTtlSeconds,
      },
    }
  })
}

async function endSessions(
  where: Prisma.SessionWhereInput,
  reason: SessionEndReason,
  db: Db = prisma,
) {
  const { count } = await db.session.updateMany({
    where: { ...where, revokedAt: null },
    data: { revokedAt: new Date(), endReason: reason },
  })
  return count
}

/** Sign out the device holding this refresh token. Quiet if it's unknown. */
export async function logout(token: string) {
  const row = await prisma.refreshToken.findUnique({
    where: { tokenHash: hash(token) },
    select: { session: { select: { id: true, userId: true } } },
  })
  if (!row) return
  if (await endSessions({ id: row.session.id }, 'LOGOUT')) {
    await audit('auth.logout', {
      actorId: row.session.userId,
      target: { type: 'session', id: row.session.id },
    })
  }
}

/** Sign out everywhere, this device included */
export async function logoutAll(userId: string) {
  const ended = await endSessions({ userId }, 'LOGOUT_ALL')
  await audit('auth.logout_all', { actorId: userId, meta: { ended } })
  return ended
}

/** After a password change: every other device signs in again */
export const endOtherSessions = (
  userId: string,
  keepSessionId: string | undefined,
  db: Db,
) =>
  endSessions(
    { userId, ...(keepSessionId && { id: { not: keepSessionId } }) },
    'PASSWORD_CHANGED',
    db,
  )

export async function listSessions(userId: string, currentSessionId?: string) {
  const sessions = await prisma.session.findMany({
    where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { lastUsedAt: 'desc' },
    select: {
      id: true,
      method: true,
      createdAt: true,
      lastUsedAt: true,
      ip: true,
      userAgent: true,
    },
  })
  return sessions.map((s) => ({ ...s, current: s.id === currentSessionId }))
}

/** Sign out one of your devices. Someone else's session is "not found". */
export async function revokeSession(userId: string, sessionId: string) {
  const ended = await endSessions({ id: sessionId, userId }, 'REVOKED')
  if (!ended) throw new AppError('Session not found', 404)
  await audit('auth.session_revoked', {
    actorId: userId,
    target: { type: 'session', id: sessionId },
  })
}
