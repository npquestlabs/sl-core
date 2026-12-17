/**
 * Notifications: one table that is both the in-app inbox and the email outbox.
 *
 * Writing a notification and sending its email are separate steps on purpose.
 * notify() only inserts rows, inside the same transaction as the change that
 * caused them (a payment completing, a request being filed): both happen or
 * neither does, and no request ever waits on an email server. The sender job
 * then delivers the outbox, retrying failures with growing delays.
 *
 * Delivery is at-least-once: if a server dies after the email left but before
 * the row says SENT, it is sent again once the claim expires. Exactly-once
 * delivery to another system isn't possible; rare duplicates are the price of
 * never losing one.
 */
import { EmailStatus, Prisma } from '../../generated/prisma'
import { prisma } from '../configs/prisma'
import { logger } from '../configs/logger'
import { AppError } from '../util/error'
import { sendNotificationEmail } from '../util/email'
import { Message, Recipient } from '../notifications/messages'

type Db = Prisma.TransactionClient | typeof prisma

/** Everyone in `to` gets `message`; anyone already sent it is skipped. */
export async function notify(
  db: Db,
  message: Message,
  to: Recipient[],
  opts: { sendAfter?: Date } = {},
) {
  const seen = new Set<string>()
  const rows: Prisma.NotificationCreateManyInput[] = []
  for (const r of to) {
    const who = r.userId ?? r.email?.toLowerCase()
    if (!who || seen.has(who)) continue // nobody to reach, or listed twice
    seen.add(who)
    rows.push({
      userId: r.userId,
      email: r.email,
      kind: message.kind,
      dedupeKey: `${message.key}:${who}`,
      title: message.title,
      body: message.paragraphs.join('\n\n'),
      link: message.link ?? null,
      emailStatus: r.email ? EmailStatus.PENDING : null,
      ...(opts.sendAfter && { sendAfter: opts.sendAfter }),
    })
  }
  if (rows.length === 0) return 0
  const { count } = await db.notification.createMany({
    data: rows,
    skipDuplicates: true,
  })
  return count
}

// ---- Delivery -----------------------------------------------------------------

export type Mailer = (
  to: string,
  subject: string,
  paragraphs: string[],
  link?: { href: string; label: string },
) => Promise<unknown>

let mailer: Mailer = sendNotificationEmail
/** Tests swap in a fake; null restores the real one */
export const setMailer = (next: Mailer | null) => {
  mailer = next ?? sendNotificationEmail
}

export const DELIVERY = {
  maxAttempts: 5,
  /** Delay before retry n: 1, 2, 4, 8 minutes... */
  backoffMs: (attempt: number) => 60_000 * 2 ** (attempt - 1),
  /** How long a sender holds a row; longer than one email can take */
  claimMs: 5 * 60_000,
  batch: 50,
}

type Claimed = {
  id: string
  email: string
  title: string
  body: string
  link: string | null
  attempts: number
}

/**
 * Send the emails that are due. Rows are claimed first (PENDING -> SENDING)
 * with SKIP LOCKED, so two senders never take the same row, and a claim left
 * by a sender that died runs out and the row is picked up again.
 */
export async function deliverPending() {
  const claimed = await prisma.$queryRaw<Claimed[]>`
    UPDATE notifications
       SET email_status = 'SENDING',
           locked_until = now() + ${DELIVERY.claimMs}::double precision * interval '1 millisecond',
           attempts = attempts + 1
     WHERE id IN (
       SELECT id FROM notifications
        WHERE email IS NOT NULL
          AND ((email_status = 'PENDING' AND send_after <= now())
            OR (email_status = 'SENDING' AND locked_until < now()))
        ORDER BY send_after
        LIMIT ${DELIVERY.batch}
          FOR UPDATE SKIP LOCKED)
 RETURNING id, email, title, body, link, attempts`

  const tally = { sent: 0, retrying: 0, failed: 0 }
  for (const n of claimed) {
    try {
      await mailer(
        n.email,
        n.title,
        n.body.split('\n\n'),
        n.link ? { href: n.link, label: 'Open Smart Landlord' } : undefined,
      )
      await prisma.notification.updateMany({
        where: { id: n.id, emailStatus: EmailStatus.SENDING },
        data: {
          emailStatus: EmailStatus.SENT,
          sentAt: new Date(),
          lockedUntil: null,
          lastError: null,
        },
      })
      tally.sent++
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e)
      const giveUp = n.attempts >= DELIVERY.maxAttempts
      await prisma.notification.updateMany({
        where: { id: n.id, emailStatus: EmailStatus.SENDING },
        data: {
          emailStatus: giveUp ? EmailStatus.FAILED : EmailStatus.PENDING,
          sendAfter: new Date(Date.now() + DELIVERY.backoffMs(n.attempts)),
          lockedUntil: null,
          lastError: error.slice(0, 1000),
        },
      })
      if (giveUp) {
        tally.failed++
        logger.error(
          `Notification ${n.id} not delivered after ${n.attempts} attempts: ${error}`,
        )
      } else tally.retrying++
    }
  }
  return tally
}

// ---- Inbox --------------------------------------------------------------------

const inboxSelect = {
  id: true,
  kind: true,
  title: true,
  body: true,
  link: true,
  readAt: true,
  createdAt: true,
} satisfies Prisma.NotificationSelect

export async function listMine(
  userId: string,
  { unread, page, limit }: { unread?: boolean; page: number; limit: number },
) {
  const where: Prisma.NotificationWhereInput = {
    userId,
    ...(unread && { readAt: null }),
  }
  const [data, total, unreadCount] = await Promise.all([
    prisma.notification.findMany({
      where,
      select: inboxSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      skip: (page - 1) * limit,
    }),
    prisma.notification.count({ where }),
    prisma.notification.count({ where: { userId, readAt: null } }),
  ])
  return { data, meta: { page, limit, total, unread: unreadCount } }
}

export async function markRead(userId: string, id: string) {
  // Scoped to the owner: someone else's id is simply "not found"
  const { count } = await prisma.notification.updateMany({
    where: { id, userId, readAt: null },
    data: { readAt: new Date() },
  })
  if (count === 0) {
    const exists = await prisma.notification.findFirst({
      where: { id, userId },
      select: inboxSelect,
    })
    if (!exists) throw new AppError('Notification not found', 404)
    return exists // already read: same answer as the first time
  }
  return prisma.notification.findUniqueOrThrow({
    where: { id },
    select: inboxSelect,
  })
}

export async function markAllRead(userId: string) {
  const { count } = await prisma.notification.updateMany({
    where: { userId, readAt: null },
    data: { readAt: new Date() },
  })
  return { marked: count }
}

// ---- Who to tell ----------------------------------------------------------------

/** A tenant's account if they have one, else the address the landlord holds for them */
export const tenantRecipient = (t: {
  userId: string | null
  email: string | null
  user?: { email: string } | null
}): Recipient => ({ userId: t.userId, email: t.user?.email ?? t.email })

export const userRecipient = (u: { id: string; email: string }): Recipient => ({
  userId: u.id,
  email: u.email,
})

/** Everyone managing the complex: who hears about new maintenance requests */
export async function complexStaff(
  db: Db,
  complexId: string,
): Promise<Recipient[]> {
  const assignments = await db.complexAssignment.findMany({
    where: { complexId },
    select: {
      staff: { select: { user: { select: { id: true, email: true } } } },
    },
  })
  return assignments.map((a) => userRecipient(a.staff.user))
}
