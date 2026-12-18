import { prisma } from '../configs/prisma'
import { currentRequest } from '../configs/request-context'
import { Prisma } from '../../generated/prisma'

type Db = Prisma.TransactionClient | typeof prisma

/** What can be recorded. Adding an action is one line here, one call site. */
export type AuditAction =
  | 'auth.signup'
  | 'auth.login'
  | 'auth.login_failed'
  | 'auth.logout'
  | 'auth.logout_all'
  | 'auth.session_revoked'
  | 'auth.refresh_reuse'
  | 'auth.password_changed'
  | 'auth.password_reset_requested'
  | 'payment.recorded'
  | 'payment.canceled'
  | 'payout.account_set'
  | 'lease.terminated'
  | 'lease_document.deleted'

export type AuditEntry = {
  /** Defaults to the logged-in user of the current request */
  actorId?: string | null
  target?: { type: string; id: string }
  meta?: Prisma.InputJsonValue
}

/**
 * Records an action. Pass `db` = the transaction doing the change, so the
 * record and the change commit (or roll back) together.
 */
export async function audit(
  action: AuditAction,
  entry: AuditEntry = {},
  db: Db = prisma,
) {
  const ctx = currentRequest()
  await db.auditLog.create({
    data: {
      action,
      actorId:
        entry.actorId === undefined ? (ctx.userId ?? null) : entry.actorId,
      targetType: entry.target?.type,
      targetId: entry.target?.id,
      ip: ctx.ip,
      userAgent: ctx.userAgent,
      meta: entry.meta,
    },
  })
}

/** Security events on your own account, newest first ("was this me?") */
export async function myActivity(userId: string, limit = 50) {
  return prisma.auditLog.findMany({
    where: { actorId: userId, action: { startsWith: 'auth.' } },
    orderBy: { createdAt: 'desc' },
    take: limit,
    select: {
      id: true,
      createdAt: true,
      action: true,
      ip: true,
      userAgent: true,
    },
  })
}
