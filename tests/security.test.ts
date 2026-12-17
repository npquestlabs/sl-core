import request from 'supertest'
import jwt from 'jsonwebtoken'
import { faker } from '@faker-js/faker'
import { app } from '../src/configs/server'
import { prisma } from '../src/configs/prisma'
import config from '../src/configs/environment'
import { captureEmails } from '../src/util/email'
import { SESSION } from '../src/services/session.service'
import { purgeExpiredSessions } from '../src/jobs/jobs'
import {
  TEST_PASSWORD,
  auth,
  cleanupByPrefix,
  createComplexWithUnit,
  createUserAndLogin,
} from './helpers'

const prefix = `sec_testrun_${faker.string.alphanumeric(6).toLowerCase()}`
type Session = Awaited<ReturnType<typeof createUserAndLogin>>
type Mail = { to?: unknown; subject?: unknown; html?: unknown; text?: unknown }

let mail: Mail[] = []
const mailTo = (email: string) => mail.filter((m) => m.to === email)

const login = (email: string, password = TEST_PASSWORD, ua = 'jest-agent') =>
  request(app)
    .post('/api/v1/auth/login')
    .set('User-Agent', ua)
    .send({ email, password })
const refresh = (refreshToken: string) =>
  request(app).post('/api/v1/auth/refresh').send({ refreshToken })
const claims = (token: string) => jwt.decode(token) as Record<string, unknown>
const audits = (actorId: string, action: string) =>
  prisma.auditLog.findMany({ where: { actorId, action } })

/** A fresh staff user for tests that change passwords or end sessions */
let n = 0
const freshStaff = () => createUserAndLogin(prefix, 'staff', `x${++n}`)

beforeAll(() => captureEmails((m) => mail.push(m)))
beforeEach(() => {
  mail = []
})
afterAll(async () => {
  captureEmails()
  await prisma.auditLog.deleteMany({
    where: { meta: { path: ['email'], string_starts_with: prefix } },
  })
  await cleanupByPrefix(prefix)
})

// ---------------------------------------------------------------------------

describe('Sessions', () => {
  let me: Session
  beforeAll(async () => {
    me = await freshStaff()
  })

  it('login gives a 15-minute access token tied to a session, and a refresh token', async () => {
    const { body } = await login(me.user.email).expect(200)
    const c = claims(body.tokens.access)
    expect(Number(c.exp) - Number(c.iat)).toBe(15 * 60)
    expect(body.tokens.expiresIn).toBe(15 * 60)
    expect(c.sid).toBeDefined()
    expect(c.amr).toBe('password')
    expect(body.tokens.refresh).toMatch(/^[\w-]{43}$/)

    // Only a hash is stored
    const stored = await prisma.refreshToken.findMany({
      where: { sessionId: String(c.sid) },
    })
    expect(stored).toHaveLength(1)
    expect(stored[0].tokenHash).not.toContain(body.tokens.refresh)
  })

  it('refresh swaps the pair; the old refresh token is then spent', async () => {
    const first = (await login(me.user.email).expect(200)).body.tokens
    const second = (await refresh(first.refresh).expect(200)).body.tokens
    expect(second.refresh).not.toBe(first.refresh)
    expect(claims(second.access).sid).toBe(claims(first.access).sid)
    await request(app)
      .get('/api/v1/complexes')
      .set(auth(second.access))
      .expect(200)

    // Two tabs racing: the second use within seconds is refused, nothing more
    await refresh(first.refresh).expect(401)
    const third = (await refresh(second.refresh).expect(200)).body.tokens
    expect(third.access).toBeDefined()
  })

  it('a refresh token used again later means a copy exists: the session ends', async () => {
    const first = (await login(me.user.email).expect(200)).body.tokens
    const second = (await refresh(first.refresh).expect(200)).body.tokens
    // The thief replays the old token after the grace window
    await prisma.refreshToken.updateMany({
      where: {
        sessionId: String(claims(first.access).sid),
        usedAt: { not: null },
      },
      data: { usedAt: new Date(Date.now() - SESSION.reuseGraceMs - 1000) },
    })
    await refresh(first.refresh).expect(401)

    // ...and the real device's newer token is dead too: both must sign in again
    await refresh(second.refresh).expect(401)
    const session = await prisma.session.findUniqueOrThrow({
      where: { id: String(claims(first.access).sid) },
    })
    expect(session.endReason).toBe('REUSE_DETECTED')
    expect((await audits(me.user.id, 'auth.refresh_reuse')).length).toBe(1)
  })

  it("refresh puts the user's current details in the new access token", async () => {
    const tokens = (await login(me.user.email).expect(200)).body.tokens
    await prisma.staff.update({
      where: { userId: me.user.id },
      data: { firstName: 'Renamed' },
    })
    const next = (await refresh(tokens.refresh).expect(200)).body.tokens
    expect((claims(next.access).staff as { firstName: string }).firstName).toBe(
      'Renamed',
    )
  })

  it('refuses unknown, expired and timed-out sessions', async () => {
    await refresh('not-a-real-token').expect(401)

    const tokens = (await login(me.user.email).expect(200)).body.tokens
    await prisma.session.update({
      where: { id: String(claims(tokens.access).sid) },
      data: { expiresAt: new Date(Date.now() - 1000) },
    })
    await refresh(tokens.refresh).expect(401)

    const idle = (await login(me.user.email).expect(200)).body.tokens
    await prisma.refreshToken.updateMany({
      where: { sessionId: String(claims(idle.access).sid) },
      data: { expiresAt: new Date(Date.now() - 1000) },
    })
    await refresh(idle.refresh).expect(401)
  })

  it('logout ends this session only, works without an access token, and never says more', async () => {
    const a = (await login(me.user.email).expect(200)).body.tokens
    const b = (await login(me.user.email).expect(200)).body.tokens
    await request(app)
      .post('/api/v1/auth/logout')
      .send({ refreshToken: a.refresh })
      .expect(204)
    await refresh(a.refresh).expect(401)
    await refresh(b.refresh).expect(200)

    await request(app)
      .post('/api/v1/auth/logout')
      .send({ refreshToken: 'garbage' })
      .expect(204)
  })

  it('lists my devices, and signs out one of them', async () => {
    const other = await freshStaff()
    const phone = (await login(other.user.email, TEST_PASSWORD, 'Phone/1.0'))
      .body.tokens
    const laptop = (await login(other.user.email, TEST_PASSWORD, 'Laptop/2.0'))
      .body.tokens

    const list = (
      await request(app)
        .get('/api/v1/auth/sessions')
        .set(auth(laptop.access))
        .expect(200)
    ).body as { id: string; userAgent: string; current: boolean }[]
    const phoneRow = list.find((s) => s.userAgent === 'Phone/1.0')!
    expect(list.find((s) => s.current)?.userAgent).toBe('Laptop/2.0')

    // Someone else can't end it
    await request(app)
      .delete(`/api/v1/auth/sessions/${phoneRow.id}`)
      .set(auth(me.token))
      .expect(404)

    await request(app)
      .delete(`/api/v1/auth/sessions/${phoneRow.id}`)
      .set(auth(laptop.access))
      .expect(204)
    await refresh(phone.refresh).expect(401)
    await refresh(laptop.refresh).expect(200)
  })

  it('logout-all ends every session', async () => {
    const other = await freshStaff()
    const a = (await login(other.user.email)).body.tokens
    const b = (await login(other.user.email)).body.tokens
    const res = await request(app)
      .post('/api/v1/auth/logout-all')
      .set(auth(a.access))
      .expect(200)
    expect(res.body.ended).toBeGreaterThanOrEqual(2)
    await refresh(a.refresh).expect(401)
    await refresh(b.refresh).expect(401)
  })
})

describe('Changing a password', () => {
  const change = (access: string, body: object) =>
    request(app)
      .post('/api/v1/auth/reset-password')
      .set(auth(access))
      .send(body)

  it('needs the current password, then signs out every other device', async () => {
    const u = await freshStaff()
    const here = (await login(u.user.email)).body.tokens
    const elsewhere = (await login(u.user.email)).body.tokens

    // A stolen access token alone can't lock the owner out
    const missing = await change(here.access, {
      password: 'NewPassw0rd!',
    }).expect(400)
    expect(missing.body.error).toMatch(/current password/i)
    await change(here.access, {
      password: 'NewPassw0rd!',
      currentPassword: 'wrong-one',
    }).expect(400)

    await change(here.access, {
      password: 'NewPassw0rd!',
      currentPassword: TEST_PASSWORD,
    }).expect(200)
    await refresh(elsewhere.refresh).expect(401)
    await refresh(here.refresh).expect(200)
    await login(u.user.email, 'NewPassw0rd!').expect(200)

    expect(mailTo(u.user.email).map((m) => m.subject)).toContain(
      'Your password was changed',
    )
    expect((await audits(u.user.id, 'auth.password_changed')).length).toBe(1)
  })

  it('a reset link lets you set one without the old password, once', async () => {
    const u = await freshStaff()
    const forgot = await request(app)
      .post('/api/v1/auth/forgot-password')
      .send({ email: u.user.email })
      .expect(200)
    const use = () =>
      request(app)
        .post('/api/v1/auth/verifications/use')
        .set('x-client', 'staff')
        .send({ token: forgot.body.emailToken })
    const used = await use().expect(200)
    expect(claims(used.body.tokens.access).amr).toBe('email_link')

    await change(used.body.tokens.access, {
      password: 'ResetPassw0rd!',
    }).expect(200)
    await login(u.user.email, 'ResetPassw0rd!').expect(200)

    const again = await use().expect(400)
    expect(again.body.error).toMatch(/already been used/)
  })

  it('...but only just after using the link', async () => {
    const u = await freshStaff()
    const forgot = await request(app)
      .post('/api/v1/auth/forgot-password')
      .send({ email: u.user.email })
    const used = await request(app)
      .post('/api/v1/auth/verifications/use')
      .send({ token: forgot.body.emailToken })
      .expect(200)
    await prisma.session.update({
      where: { id: String(claims(used.body.tokens.access).sid) },
      data: { createdAt: new Date(Date.now() - 16 * 60_000) },
    })
    await change(used.body.tokens.access, { password: 'LatePassw0rd!' }).expect(
      400,
    )
  })
})

describe('Not revealing who has an account', () => {
  let me: Session
  beforeAll(async () => {
    me = await freshStaff()
  })
  const nobody = () =>
    `${prefix}_nobody_${faker.string.alphanumeric(5)}@test.local`

  it('forgot-password and email-me-a-link answer the same for unknown emails', async () => {
    for (const path of ['/forgot-password', '/verifications/new']) {
      const known = await request(app)
        .post(`/api/v1/auth${path}`)
        .send({ email: me.user.email })
        .expect(200)
      const unknown = await request(app)
        .post(`/api/v1/auth${path}`)
        .send({ email: nobody() })
        .expect(200)
      expect(unknown.body.message).toBe(known.body.message)
    }
    // Only the real account got mail
    expect(mail.every((m) => m.to === me.user.email)).toBe(true)
    expect(mailTo(me.user.email)).toHaveLength(2)
  })

  it('sign-up with a taken email looks the same, and the owner is told instead', async () => {
    const res = await request(app)
      .post('/api/v1/auth/register/stage-one')
      .send({
        email: me.user.email,
        user: {
          email: me.user.email,
          password: 'Whatever123!',
          staff: { firstName: 'A', lastName: 'B', phone: '+233200000000' },
        },
      })
      .expect(200)
    expect(res.body.message).toBe('Verification code sent to email.')
    expect(res.body.otp).toBeUndefined()
    expect(mailTo(me.user.email).map((m) => m.subject)).toEqual([
      'You already have a Smart Landlord account',
    ])
  })

  it('a wrong email and a wrong password get the same answer', async () => {
    const wrongPassword = await login(me.user.email, 'not-it').expect(401)
    const wrongEmail = await login(nobody(), 'not-it').expect(401)
    expect(wrongEmail.body).toEqual(wrongPassword.body)
  })
})

describe('Emailed links', () => {
  it('point at the configured app, whatever Origin the request claims', async () => {
    const u = await freshStaff()
    await request(app)
      .post('/api/v1/auth/forgot-password')
      .set('Origin', 'https://evil.example')
      .send({ email: u.user.email })
      .expect(200)
    const [reset] = mailTo(u.user.email)
    expect(String(reset.html)).toContain(
      `${config.staffAppUrl}/reset-password?verification=`,
    )
    expect(String(reset.html) + String(reset.text)).not.toContain(
      'evil.example',
    )
  })

  it('escape what landlords type: no links smuggled into our emails', async () => {
    const landlord = await freshStaff()
    await prisma.staff.update({
      where: { userId: landlord.user.id },
      data: {
        firstName: '<a href="https://evil.example/pay">Pay rent here</a>',
      },
    })
    const tenantEmail = `${prefix}_invited@test.local`
    await request(app)
      .post('/api/v1/tenants')
      .set(auth(landlord.token))
      .send({ firstName: '<b>Ama</b>', lastName: 'Mensah', email: tenantEmail })
      .expect((r) => expect([200, 201]).toContain(r.status))

    const [invite] = mailTo(tenantEmail)
    const html = String(invite.html)
    expect(html).toContain(
      '&lt;a href=&quot;https://evil.example/pay&quot;&gt;',
    )
    expect(html).not.toContain('<a href="https://evil.example')
    expect(html).not.toContain('<b>Ama</b>')
    expect(html).toContain(`${config.tenantAppUrl}/accept-invite?token=`)
  })
})

describe('Audit log', () => {
  it('records sign-ins with where they came from, and shows me only mine', async () => {
    const u = await freshStaff()
    await login(u.user.email, 'wrong').expect(401)
    const { body } = await login(u.user.email, TEST_PASSWORD, 'Audit-Agent/1')

    const events = (
      await request(app)
        .get('/api/v1/auth/activity')
        .set(auth(body.tokens.access))
        .expect(200)
    ).body as { action: string; userAgent: string; ip: string }[]
    expect(events[0]).toMatchObject({
      action: 'auth.login',
      userAgent: 'Audit-Agent/1',
    })
    expect(events[0].ip).toBeTruthy()
    expect(events.map((e) => e.action)).toContain('auth.login_failed')
    // ...and nothing of anyone else's
    const ids = new Set(
      (await prisma.auditLog.findMany({ where: { actorId: u.user.id } })).map(
        (a) => a.action,
      ),
    )
    expect(events.every((e) => ids.has(e.action))).toBe(true)
  })

  it('records money and legal actions in the same transaction', async () => {
    const landlord = await freshStaff()
    const tenant = await createUserAndLogin(prefix, 'tenant', `aud${n}`)
    const { unit } = await createComplexWithUnit(landlord.token)
    const lease = await prisma.lease.create({
      data: {
        unitId: unit.id,
        tenantId: tenant.user.tenant!.id,
        staffId: landlord.user.staff!.id,
        rentAmount: 1000,
        status: 'ACTIVE',
        startedAt: new Date(Date.now() - 86_400_000),
        endsAt: new Date(Date.now() + 300 * 86_400_000),
      },
    })
    const paid = await request(app)
      .post('/api/v1/payments')
      .set(auth(landlord.token))
      .send({ leaseId: lease.id, amount: 1000, method: 'CASH' })
      .expect(201)
    const [entry] = await audits(landlord.user.id, 'payment.recorded')
    expect(entry).toMatchObject({
      targetType: 'payment',
      targetId: paid.body.id,
    })
    expect(entry.meta).toMatchObject({ amount: '1000.00', method: 'CASH' })
  })

  it('cannot be edited', async () => {
    const [row] = await prisma.auditLog.findMany({ take: 1 })
    await expect(
      prisma.auditLog.update({ where: { id: row.id }, data: { action: 'x' } }),
    ).rejects.toThrow(/append-only/)
  })
})

describe('Cleanup job', () => {
  it('removes ended sessions and spent tokens past their expiry', async () => {
    const u = await freshStaff()
    const tokens = (await login(u.user.email)).body.tokens
    const sid = String(claims(tokens.access).sid)
    const live = (await login(u.user.email)).body.tokens
    await prisma.session.update({
      where: { id: sid },
      data: {
        revokedAt: new Date(Date.now() - 8 * 86_400_000),
        endReason: 'LOGOUT',
      },
    })
    await purgeExpiredSessions({ now: new Date() })
    expect(await prisma.session.findUnique({ where: { id: sid } })).toBeNull()
    await refresh(live.refresh).expect(200)
  })
})
