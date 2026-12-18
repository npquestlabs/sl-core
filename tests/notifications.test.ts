import crypto from 'crypto'
import request from 'supertest'
import { faker } from '@faker-js/faker'
import { app } from '../src/configs/server'
import { prisma } from '../src/configs/prisma'
import envConfig from '../src/configs/environment'
import {
  DELIVERY,
  deliverPending,
  notify,
  setMailer,
} from '../src/services/notification.service'
import {
  nextDaytime,
  queueCalendarNotices,
} from '../src/notifications/scheduled'
import { addMonthsUTC } from '../src/util/rent-schedule'
import {
  addTenantContact,
  auth,
  cleanupByPrefix,
  createComplexWithUnit,
  createUserAndLogin,
} from './helpers'

const prefix = `notif_testrun_${faker.string.alphanumeric(6).toLowerCase()}`
type Session = Awaited<ReturnType<typeof createUserAndLogin>>
let staff: Session, tenant: Session, vendor: Session, stranger: Session
let unitId: string

const DAY = 86_400_000
const ago = (ms: number) => new Date(Date.now() - ms)
const later = (ms: number) => new Date(Date.now() + ms)

// ---- Fake mailer: records what would have been sent ------------------------
type Sent = {
  to: string
  subject: string
  paragraphs: string[]
  link?: { href: string }
}
let sent: Sent[] = []
let failFor = new Set<string>()
beforeEach(() => {
  sent = []
  failFor = new Set()
  setMailer(async (to, subject, paragraphs, link) => {
    if (failFor.has(to)) throw new Error('SMTP said no')
    sent.push({ to, subject, paragraphs, link })
  })
})
afterAll(() => setMailer(null))

const mine = (where: object = {}) =>
  prisma.notification.findMany({
    where: {
      OR: [
        { email: { startsWith: prefix } },
        { user: { email: { startsWith: prefix } } },
      ],
      ...where,
    },
    orderBy: { createdAt: 'asc' },
  })

beforeAll(async () => {
  staff = await createUserAndLogin(prefix, 'staff')
  tenant = await createUserAndLogin(prefix, 'tenant')
  vendor = await createUserAndLogin(prefix, 'vendor')
  stranger = await createUserAndLogin(prefix, 'tenant', '2')
  await addTenantContact(staff.token, tenant)
  unitId = (await createComplexWithUnit(staff.token)).unit.id
})

afterAll(async () => {
  await prisma.notification.deleteMany({
    where: { email: { startsWith: prefix } },
  })
  await cleanupByPrefix(prefix) // the landlord's leases go with them
  await prisma.tenant.deleteMany({
    where: { email: { startsWith: prefix }, userId: null },
  })
})

// ---------------------------------------------------------------------------

describe('Queueing', () => {
  const message = (key: string) => ({
    kind: 'RENT_DUE_SOON' as const,
    key: `${prefix}-${key}`,
    title: 'Rent is due',
    paragraphs: ['First paragraph.', 'Second paragraph.'],
  })

  it('creates each message once per person, however often it is queued', async () => {
    const to = [{ userId: tenant.user.id, email: tenant.user.email }]
    expect(await notify(prisma, message('a'), to)).toBe(1)
    expect(await notify(prisma, message('a'), to)).toBe(0)
    expect(
      await notify(prisma, message('a'), [
        ...to,
        { userId: staff.user.id, email: staff.user.email },
      ]),
    ).toBe(1) // only the new person
  })

  it('skips people it cannot reach, and lists a person once', async () => {
    const n = await notify(prisma, message('b'), [
      { userId: null, email: null },
      { userId: tenant.user.id, email: tenant.user.email },
      { userId: tenant.user.id, email: tenant.user.email },
    ])
    expect(n).toBe(1)
  })

  it('keeps it in the inbox only when there is no email address', async () => {
    await notify(prisma, message('c'), [
      { userId: tenant.user.id, email: null },
    ])
    const [row] = await prisma.notification.findMany({
      where: { dedupeKey: { startsWith: `${prefix}-c` } },
    })
    expect(row.emailStatus).toBeNull()
  })
})

// ---------------------------------------------------------------------------

describe('Delivery', () => {
  const queue = (key: string, email: string, sendAfter?: Date) =>
    notify(
      prisma,
      {
        kind: 'LEASE_ENDING',
        key: `${prefix}-deliver-${key}`,
        title: `Subject ${key}`,
        paragraphs: ['One.', 'Two.'],
        link: 'https://app.example/leases/1',
      },
      [{ userId: null, email }],
      { sendAfter },
    )
  const row = (key: string) =>
    prisma.notification.findFirstOrThrow({
      where: { dedupeKey: { startsWith: `${prefix}-deliver-${key}` } },
    })

  it('sends what is due and records it', async () => {
    await queue('ok', `${prefix}_ok@test.local`)
    await deliverPending()
    const mail = sent.find((s) => s.to === `${prefix}_ok@test.local`)!
    expect(mail.subject).toBe('Subject ok')
    expect(mail.paragraphs).toEqual(['One.', 'Two.'])
    expect(mail.link?.href).toBe('https://app.example/leases/1')
    expect(await row('ok')).toMatchObject({ emailStatus: 'SENT', attempts: 1 })

    sent = []
    await deliverPending()
    expect(sent.find((s) => s.to === `${prefix}_ok@test.local`)).toBeUndefined()
  })

  it('holds a message until its time', async () => {
    await queue('later', `${prefix}_later@test.local`, later(DAY))
    await deliverPending()
    expect(
      sent.find((s) => s.to === `${prefix}_later@test.local`),
    ).toBeUndefined()
    expect(await row('later')).toMatchObject({
      emailStatus: 'PENDING',
      attempts: 0,
    })
  })

  it('retries a failure later, and gives up after the last attempt', async () => {
    const email = `${prefix}_bounce@test.local`
    failFor.add(email)
    await queue('bounce', email)

    const before = Date.now()
    await deliverPending()
    let r = await row('bounce')
    expect(r).toMatchObject({
      emailStatus: 'PENDING',
      attempts: 1,
      lastError: 'SMTP said no',
    })
    expect(r.sendAfter.getTime()).toBeGreaterThanOrEqual(
      before + DELIVERY.backoffMs(1) - 1000,
    )

    // Not before its retry time
    await deliverPending()
    expect((await row('bounce')).attempts).toBe(1)

    // Fast-forward through the remaining attempts
    for (let i = 2; i <= DELIVERY.maxAttempts; i++) {
      await prisma.notification.update({
        where: { id: r.id },
        data: { sendAfter: ago(1000) },
      })
      await deliverPending()
    }
    r = await row('bounce')
    expect(r).toMatchObject({
      emailStatus: 'FAILED',
      attempts: DELIVERY.maxAttempts,
    })
  })

  it('never sends the same email twice when senders run at once', async () => {
    for (let i = 0; i < 12; i++)
      await queue(`race-${i}`, `${prefix}_race${i}@test.local`)
    await Promise.all([deliverPending(), deliverPending(), deliverPending()])
    const raced = sent.filter((s) => s.to.startsWith(`${prefix}_race`))
    expect(raced).toHaveLength(12)
    expect(new Set(raced.map((s) => s.to)).size).toBe(12)
  })

  it('picks up a message whose sender died mid-send', async () => {
    await queue('orphan', `${prefix}_orphan@test.local`)
    const r = await row('orphan')
    await prisma.notification.update({
      where: { id: r.id },
      data: { emailStatus: 'SENDING', lockedUntil: ago(1000), attempts: 1 },
    })
    await queue('busy', `${prefix}_busy@test.local`)
    const busy = await row('busy')
    await prisma.notification.update({
      where: { id: busy.id },
      data: { emailStatus: 'SENDING', lockedUntil: later(60_000), attempts: 1 },
    })

    await deliverPending()
    expect(await row('orphan')).toMatchObject({
      emailStatus: 'SENT',
      attempts: 2,
    })
    expect(await row('busy')).toMatchObject({ emailStatus: 'SENDING' }) // still someone else's
  })
})

// ---------------------------------------------------------------------------

describe('Calendar notices', () => {
  it('holds notices overnight until 8am', () => {
    const at = (iso: string) => nextDaytime(new Date(iso)).toISOString()
    expect(at('2026-12-15T03:00:00Z')).toBe('2026-12-15T08:00:00.000Z')
    expect(at('2026-12-15T10:30:00Z')).toBe('2026-12-15T10:30:00.000Z')
    expect(at('2026-12-15T21:00:00Z')).toBe('2026-12-16T08:00:00.000Z')
    expect(at('2026-12-31T23:00:00Z')).toBe('2027-01-01T08:00:00.000Z')
  })

  async function lease(data: {
    startedAt: Date
    endsAt?: Date
    paid?: number
    tenantId?: string
  }) {
    const l = await prisma.lease.create({
      data: {
        unitId,
        tenantId: data.tenantId ?? tenant.user.tenant!.id,
        staffId: staff.user.staff!.id,
        rentAmount: 1000,
        status: 'ACTIVE',
        startedAt: data.startedAt,
        endsAt: data.endsAt ?? later(300 * DAY),
      },
    })
    if (data.paid) {
      await prisma.payment.create({
        data: {
          leaseId: l.id,
          amount: data.paid,
          type: 'RENT',
          dueDate: data.startedAt,
          paidAt: data.startedAt,
          paymentStatus: 'COMPLETED',
        },
      })
    }
    return l
  }
  const forLease = (leaseId: string) =>
    prisma.notification.findMany({
      where: { dedupeKey: { contains: leaseId } },
      include: { user: { select: { email: true } } },
    })
  /** Next period due in 2 days; the first period is paid */
  const dueInTwoDays = () => addMonthsUTC(later(2 * DAY), -1)

  it('reminds the tenant 3 days before rent is due, once', async () => {
    const l = await lease({ startedAt: dueInTwoDays(), paid: 1000 })
    await queueCalendarNotices({ now: new Date() })
    await queueCalendarNotices({ now: new Date() })

    const notes = await forLease(l.id)
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatchObject({
      kind: 'RENT_DUE_SOON',
      userId: tenant.user.id,
    })
    expect(notes[0].title).toMatch(/^Rent of GHS 1,000\.00 is due/)
  })

  it("doesn't remind about rent already paid ahead", async () => {
    const l = await lease({ startedAt: dueInTwoDays(), paid: 2000 })
    await queueCalendarNotices({ now: new Date() })
    expect(await forLease(l.id)).toHaveLength(0)
  })

  it('tells tenant and landlord when rent goes overdue', async () => {
    // Due 8 days ago; overdue since 3 days ago (5 days' grace)
    const l = await lease({ startedAt: ago(8 * DAY) })
    await queueCalendarNotices({ now: new Date() })
    const notes = await forLease(l.id)
    expect(notes.map((n) => [n.kind, n.user?.email]).sort()).toEqual(
      [
        ['RENT_OVERDUE', staff.user.email],
        ['RENT_OVERDUE', tenant.user.email],
      ].sort(),
    )
    const toLandlord = notes.find((n) => n.userId === staff.user.id)!
    expect(toLandlord.title).toMatch(/Test tenant is behind on rent/)
  })

  it('stays quiet about arrears that went overdue long ago', async () => {
    // Overdue for 15 days: on the arrears list, not news
    const l = await lease({ startedAt: ago(20 * DAY) })
    await queueCalendarNotices({ now: new Date() })
    expect(
      (await forLease(l.id)).filter((n) => n.kind === 'RENT_OVERDUE'),
    ).toHaveLength(0)
  })

  it('warns both sides a month before the lease ends', async () => {
    const l = await lease({
      startedAt: ago(10 * DAY),
      endsAt: later(20 * DAY),
      paid: 1000,
    })
    await queueCalendarNotices({ now: new Date() })
    const ending = (await forLease(l.id)).filter(
      (n) => n.kind === 'LEASE_ENDING',
    )
    expect(ending.map((n) => n.userId).sort()).toEqual(
      [staff.user.id, tenant.user.id].sort(),
    )
    expect(ending.find((n) => n.userId === tenant.user.id)!.link).toContain(
      l.id,
    )
  })

  it('emails a tenant who has no account yet', async () => {
    const offline = await prisma.tenant.create({
      data: {
        firstName: 'Kofi',
        lastName: 'Boateng',
        email: `${prefix}_kofi@test.local`,
      },
    })
    const l = await lease({
      startedAt: dueInTwoDays(),
      paid: 1000,
      tenantId: offline.id,
    })
    await queueCalendarNotices({ now: new Date() })
    const [n] = await forLease(l.id)
    expect(n).toMatchObject({
      userId: null,
      email: `${prefix}_kofi@test.local`,
      emailStatus: 'PENDING',
    })
  })
})

// ---------------------------------------------------------------------------

describe('Event notices', () => {
  let leaseId: string
  beforeAll(async () => {
    leaseId = (
      await prisma.lease.create({
        data: {
          unitId,
          tenantId: tenant.user.tenant!.id,
          staffId: staff.user.staff!.id,
          rentAmount: 1000,
          status: 'ACTIVE',
          startedAt: ago(DAY),
          endsAt: later(300 * DAY),
        },
      })
    ).id
  })
  const ofKind = (kind: string) => mine({ kind })

  it('tells the tenant when the landlord records a payment', async () => {
    const res = await request(app)
      .post('/api/v1/payments')
      .set(auth(staff.token))
      .send({ leaseId, amount: 750, method: 'CASH' })
      .expect(201)
    const notes = await prisma.notification.findMany({
      where: { dedupeKey: { startsWith: `payment-received:${res.body.id}` } },
    })
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatchObject({ userId: tenant.user.id })
    expect(notes[0].title).toBe('Payment received: GHS 750.00')
  })

  it('tells the tenant once when an online payment completes', async () => {
    const reference = `sl_${prefix}_${crypto.randomUUID()}`
    const p = await prisma.payment.create({
      data: {
        leaseId,
        amount: 1000,
        tenantFee: 19.9,
        type: 'RENT',
        dueDate: new Date(),
        paidAt: null,
        paymentStatus: 'PENDING',
        transactionRef: reference,
      },
    })
    const event = {
      event: 'charge.success',
      data: {
        status: 'success',
        reference,
        amount: 101990,
        currency: 'GHS',
        channel: 'card',
        paid_at: new Date().toISOString(),
      },
    }
    const raw = JSON.stringify(event)
    const sig = crypto
      .createHmac('sha512', envConfig.paystackSecretKey!)
      .update(raw)
      .digest('hex')
    for (let i = 0; i < 2; i++) {
      // Paystack retries webhooks: the second must not notify again
      await request(app)
        .post('/api/v1/payments/webhooks/paystack')
        .set('Content-Type', 'application/json')
        .set('x-paystack-signature', sig)
        .send(raw)
        .expect(200)
    }
    const notes = await prisma.notification.findMany({
      where: { dedupeKey: { startsWith: `payment-received:${p.id}` } },
    })
    expect(notes).toHaveLength(1)
  })

  it('takes maintenance requests to the landlord, and progress back to the tenant', async () => {
    const created = await request(app)
      .post(`/api/v1/maintenance/units/${unitId}`)
      .set(auth(tenant.token))
      .send({ description: 'The kitchen tap has been leaking since Monday' })
      .expect(201)
    const id = created.body.id

    const requested = (await ofKind('MAINTENANCE_REQUESTED')).filter((n) =>
      n.dedupeKey.includes(id),
    )
    expect(requested.map((n) => n.userId)).toEqual([staff.user.id])
    expect(requested[0].body).toContain('Test tenant reported a problem')
    expect(requested[0].body).toContain(
      '"The kitchen tap has been leaking since Monday"',
    )

    await prisma.maintenanceRequest.update({
      where: { id },
      data: { vendorId: vendor.user.vendor!.id },
    })
    await request(app)
      .post(`/api/v1/maintenance/${id}/vendor-response`)
      .set(auth(vendor.token))
      .send({
        vendorResponse: 'I will replace the washer',
        scheduledFor: later(2 * DAY),
        cost: 80,
      })
      .expect(200)
    const scheduled = (await ofKind('MAINTENANCE_SCHEDULED')).filter((n) =>
      n.dedupeKey.includes(id),
    )
    // The tenant hears the day; only the landlord, who pays, hears the price
    const to = (userId: string) => scheduled.filter((n) => n.userId === userId)
    expect(scheduled).toHaveLength(2)
    expect(to(tenant.user.id)[0].title).toMatch(/^Repair scheduled for/)
    expect(JSON.stringify(to(tenant.user.id))).not.toMatch(/GHS/)
    expect(to(staff.user.id)[0].title).toMatch(/will come on .* for GHS 80/)

    await request(app)
      .post(`/api/v1/maintenance/${id}/complete`)
      .set(auth(vendor.token))
      .send({ cost: 80 })
      .expect(200)
    const done = (await ofKind('MAINTENANCE_COMPLETED')).filter((n) =>
      n.dedupeKey.includes(id),
    )
    expect(done.map((n) => n.userId).sort()).toEqual(
      [staff.user.id, tenant.user.id].sort(),
    )
    // Completed now, not whenever the server started
    const req = await prisma.maintenanceRequest.findUniqueOrThrow({
      where: { id },
    })
    expect(Date.now() - req.completedAt!.getTime()).toBeLessThan(60_000)
  })

  it("doesn't tell a landlord about a request they filed themselves", async () => {
    const created = await request(app)
      .post(`/api/v1/maintenance/units/${unitId}`)
      .set(auth(staff.token))
      .send({
        description: 'Repaint the stairwell before the new tenants arrive',
      })
      .expect(201)
    const notes = await prisma.notification.findMany({
      where: { dedupeKey: { contains: created.body.id } },
    })
    expect(notes).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------

describe('Inbox', () => {
  const inbox = (token: string, query = '') =>
    request(app).get(`/api/v1/notifications${query}`).set(auth(token))

  beforeAll(async () => {
    for (let i = 1; i <= 3; i++) {
      await notify(
        prisma,
        {
          kind: 'LEASE_ENDING',
          key: `${prefix}-inbox-${i}`,
          title: `Inbox ${i}`,
          paragraphs: ['x'],
        },
        [{ userId: stranger.user.id, email: stranger.user.email }],
      )
      // A fast machine makes all three in the same millisecond, and then
      // "newest first" has no right answer
      await prisma.notification.updateMany({
        where: { userId: stranger.user.id, title: `Inbox ${i}` },
        data: { createdAt: new Date(Date.now() - (3 - i) * 1000) },
      })
    }
  })

  it('lists my notifications, newest first, with the unread count', async () => {
    const res = await inbox(stranger.token).expect(200)
    expect(res.body.data.map((n: { title: string }) => n.title)).toEqual([
      'Inbox 3',
      'Inbox 2',
      'Inbox 1',
    ])
    expect(res.body.meta).toMatchObject({ total: 3, unread: 3, page: 1 })
    expect(res.body.data[0]).not.toHaveProperty('email')
    expect(res.body.data[0]).not.toHaveProperty('dedupeKey')
  })

  it('marks one read, and marking it again changes nothing', async () => {
    const [first] = (await inbox(stranger.token)).body.data
    const a = await request(app)
      .post(`/api/v1/notifications/${first.id}/read`)
      .set(auth(stranger.token))
      .expect(200)
    expect(a.body.readAt).not.toBeNull()
    const b = await request(app)
      .post(`/api/v1/notifications/${first.id}/read`)
      .set(auth(stranger.token))
      .expect(200)
    expect(b.body.readAt).toBe(a.body.readAt)

    const unread = await inbox(stranger.token, '?unread=true').expect(200)
    expect(unread.body.meta).toMatchObject({ total: 2, unread: 2 })
  })

  it("can't see or touch someone else's", async () => {
    const [theirs] = (await inbox(stranger.token)).body.data
    const res = await inbox(tenant.token).expect(200)
    expect(res.body.data.map((n: { id: string }) => n.id)).not.toContain(
      theirs.id,
    )
    await request(app)
      .post(`/api/v1/notifications/${theirs.id}/read`)
      .set(auth(tenant.token))
      .expect(404)
  })

  it('marks everything read', async () => {
    const res = await request(app)
      .post('/api/v1/notifications/read-all')
      .set(auth(stranger.token))
      .expect(200)
    expect(res.body.marked).toBe(2)
    expect((await inbox(stranger.token)).body.meta.unread).toBe(0)
  })

  it('needs a login', async () => {
    await request(app).get('/api/v1/notifications').expect(401)
  })
})
