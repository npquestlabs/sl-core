import crypto from 'crypto'
import request from 'supertest'
import { faker } from '@faker-js/faker'
import { app } from '../src/configs/server'
import { prisma } from '../src/configs/prisma'
import envConfig from '../src/configs/environment'
import { Job, JobRunner } from '../src/jobs/runner'
import {
  expireLeases,
  purgeExpiredOtps,
  settleStaleCheckouts,
} from '../src/jobs/jobs'
import {
  auth,
  cleanupByPrefix,
  createComplexWithUnit,
  createUserAndLogin,
} from './helpers'

const prefix = `jobs_testrun_${faker.string.alphanumeric(6).toLowerCase()}`
type Session = Awaited<ReturnType<typeof createUserAndLogin>>
let staff: Session, tenant: Session
let unitId: string

const DAY = 86_400_000
const HOUR = 3_600_000
const ago = (ms: number) => new Date(Date.now() - ms)

// ---- Fake Paystack: answers by reference, whatever order the job asks in ----
const fetchMock = jest.spyOn(global, 'fetch')
const paystackSays = new Map<string, Record<string, unknown> | 'unknown'>()
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  }) as unknown as globalThis.Response

beforeEach(() => {
  paystackSays.clear()
  fetchMock.mockImplementation(async (input) => {
    const url = String(input)
    const verify = url.match(/\/transaction\/verify\/(.+)$/)
    if (verify) {
      const answer = paystackSays.get(decodeURIComponent(verify[1]))
      if (!answer || answer === 'unknown') {
        return json(400, {
          status: false,
          message: 'Transaction reference not found',
        })
      }
      return json(200, { status: true, message: 'ok', data: answer })
    }
    if (url.endsWith('/transaction/initialize')) {
      return json(200, {
        status: true,
        message: 'ok',
        data: {
          authorization_url: 'https://checkout.paystack.com/x',
          reference: 'x',
        },
      })
    }
    throw new Error(`Unexpected call to ${url}`)
  })
})
afterAll(() => fetchMock.mockRestore())

function sendWebhook(event: unknown) {
  const raw = JSON.stringify(event)
  const sig = crypto
    .createHmac('sha512', envConfig.paystackSecretKey!)
    .update(raw)
    .digest('hex')
  return request(app)
    .post('/api/v1/payments/webhooks/paystack')
    .set('Content-Type', 'application/json')
    .set('x-paystack-signature', sig)
    .send(raw)
}

async function lease(data: {
  startedAt: Date
  endsAt: Date
  status?: 'ACTIVE' | 'DRAFT' | 'TERMINATED' | 'EXPIRED' | 'RENEWED'
  deletedAt?: Date
}) {
  return prisma.lease.create({
    data: {
      unitId,
      tenantId: tenant.user.tenant!.id,
      staffId: staff.user.staff!.id,
      rentAmount: 1000,
      status: 'ACTIVE',
      ...data,
    },
  })
}

beforeAll(async () => {
  staff = await createUserAndLogin(prefix, 'staff')
  tenant = await createUserAndLogin(prefix, 'tenant')
  unitId = (await createComplexWithUnit(staff.token)).unit.id
  await prisma.payoutAccount.create({
    data: {
      staffId: staff.user.staff!.id,
      subaccountCode: `ACCT_${prefix}`,
      type: 'MOBILE_MONEY',
      bankCode: 'MTN',
      bankName: 'MTN Mobile Money',
      accountNumberLast4: '4567',
    },
  })
})

afterAll(async () => {
  await prisma.scheduledJob.deleteMany({
    where: {
      OR: [
        { name: { startsWith: prefix } },
        {
          name: {
            in: [
              'expire-leases',
              'settle-stale-checkouts',
              'purge-expired-otps',
            ],
          },
        },
      ],
    },
  })
  await prisma.otp.deleteMany({ where: { email: { startsWith: prefix } } })
  await cleanupByPrefix(prefix)
})

// ---------------------------------------------------------------------------

describe('Job runner', () => {
  let n = 0
  /** A job that counts its runs; a fresh name per test */
  function countingJob(run?: Job['run']) {
    const job = {
      name: `${prefix}-job-${++n}`,
      everyMs: HOUR,
      runs: 0,
      run: async (ctx: { now: Date }) => {
        job.runs++
        return run ? run(ctx) : { ok: true }
      },
    }
    return job
  }
  const row = (name: string) =>
    prisma.scheduledJob.findUniqueOrThrow({ where: { name } })

  it('runs a due job, records it, and schedules the next run', async () => {
    const job = countingJob(async () => ({ expired: 3 }))
    const runner = new JobRunner([job])
    await runner.register()

    const before = Date.now()
    expect(await runner.runIfDue(job)).toMatchObject({ ran: true, ok: true })
    const r = await row(job.name)
    expect(r.lockedBy).toBeNull()
    expect(r.lockedUntil).toBeNull()
    expect(r.lastResult).toEqual({ expired: 3 })
    expect(r.consecutiveFailures).toBe(0)
    expect(r.nextRunAt.getTime()).toBeGreaterThan(before + HOUR - 60_000)

    // Not due again for an hour
    expect(await runner.runIfDue(job)).toEqual({ job: job.name, ran: false })
    expect(job.runs).toBe(1)
  })

  it('runs a job once even when several servers try at the same moment', async () => {
    const job = countingJob(async () => {
      await new Promise((r) => setTimeout(r, 50))
      return {}
    })
    const servers = [1, 2, 3, 4].map(() => new JobRunner([job]))
    await servers[0].register()
    const outcomes = await Promise.all(
      servers.flatMap((s) => [s.runIfDue(job), s.runIfDue(job)]),
    )
    expect(outcomes.filter((o) => o.ran)).toHaveLength(1)
    expect(job.runs).toBe(1)
  })

  it('takes over from a server that died holding the job', async () => {
    const job = countingJob()
    const runner = new JobRunner([job])
    await runner.register()
    await prisma.scheduledJob.update({
      where: { name: job.name },
      data: { lockedBy: 'dead-server', lockedUntil: ago(1000) },
    })
    expect(await runner.runIfDue(job)).toMatchObject({ ran: true })
  })

  it('leaves a job alone while another server holds it', async () => {
    const job = countingJob()
    const runner = new JobRunner([job])
    await runner.register()
    await prisma.scheduledJob.update({
      where: { name: job.name },
      data: {
        lockedBy: 'busy-server',
        lockedUntil: new Date(Date.now() + HOUR),
      },
    })
    expect(await runner.runIfDue(job)).toMatchObject({ ran: false })
    expect(job.runs).toBe(0)
  })

  it('records a failure, releases the job, and counts failures in a row', async () => {
    let fail = true
    const job = countingJob(async () => {
      if (fail) throw new Error('Paystack is down')
      return {}
    })
    const runner = new JobRunner([job])
    await runner.register()

    expect(await runner.runIfDue(job)).toMatchObject({
      ran: true,
      ok: false,
      error: 'Paystack is down',
    })
    let r = await row(job.name)
    expect(r).toMatchObject({
      lastError: 'Paystack is down',
      consecutiveFailures: 1,
      lockedBy: null,
    })
    expect(r.nextRunAt.getTime()).toBeGreaterThan(Date.now()) // retried on schedule

    await prisma.scheduledJob.update({
      where: { name: job.name },
      data: { nextRunAt: ago(1000), consecutiveFailures: 4 },
    })
    fail = false
    await runner.runIfDue(job)
    r = await row(job.name)
    expect(r).toMatchObject({ lastError: null, consecutiveFailures: 0 })
  })

  it("doesn't overwrite another server's record when a run outlasts its claim", async () => {
    const job = countingJob(async () => {
      // Meanwhile the claim expired and another server took the job
      await prisma.scheduledJob.update({
        where: { name: job.name },
        data: {
          lockedBy: 'other-server',
          lockedUntil: new Date(Date.now() + HOUR),
        },
      })
      return { stale: true }
    })
    const runner = new JobRunner([job])
    await runner.register()
    await runner.runIfDue(job)
    const r = await row(job.name)
    expect(r.lockedBy).toBe('other-server')
    expect(r.lastResult).toBeNull()
  })

  it('keeps the schedule of a job that already exists', async () => {
    const job = countingJob()
    const runner = new JobRunner([job])
    await runner.register()
    const later = new Date(Date.now() + 5 * HOUR)
    await prisma.scheduledJob.update({
      where: { name: job.name },
      data: { nextRunAt: later },
    })
    await new JobRunner([job]).register() // a server restarting
    expect((await row(job.name)).nextRunAt).toEqual(later)
  })
})

// ---------------------------------------------------------------------------

describe('Expiring leases', () => {
  it('expires active leases that have ended, and nothing else', async () => {
    const ended = await lease({ startedAt: ago(400 * DAY), endsAt: ago(DAY) })
    const current = await lease({
      startedAt: ago(DAY),
      endsAt: new Date(Date.now() + DAY),
    })
    const draft = await lease({
      startedAt: ago(400 * DAY),
      endsAt: ago(DAY),
      status: 'DRAFT',
    })
    const terminated = await lease({
      startedAt: ago(400 * DAY),
      endsAt: ago(DAY),
      status: 'TERMINATED',
    })
    const deleted = await lease({
      startedAt: ago(400 * DAY),
      endsAt: ago(DAY),
      deletedAt: new Date(),
    })

    await expireLeases({ now: new Date() })
    const statusOf = async (id: string) =>
      (await prisma.lease.findUniqueOrThrow({ where: { id } })).status
    expect(await statusOf(ended.id)).toBe('EXPIRED')
    expect(await statusOf(current.id)).toBe('ACTIVE')
    expect(await statusOf(draft.id)).toBe('DRAFT')
    expect(await statusOf(terminated.id)).toBe('TERMINATED')
    expect(await statusOf(deleted.id)).toBe('ACTIVE')

    // Running again changes nothing
    const again = await expireLeases({ now: new Date() })
    expect(again.expired).toBe(0)
  })

  it('keeps an ended lease with unpaid rent on the arrears list', async () => {
    const ended = await lease({
      startedAt: ago(100 * DAY),
      endsAt: ago(10 * DAY),
    })
    await expireLeases({ now: new Date() })
    const res = await request(app)
      .get('/api/v1/leases/arrears')
      .set(auth(staff.token))
      .expect(200)
    const row = res.body.data.find(
      (r: { leaseId: string }) => r.leaseId === ended.id,
    )
    expect(row).toBeDefined()
    expect(Number(row.overdue)).toBeGreaterThan(0)
  })
})

// ---------------------------------------------------------------------------

describe('Settling stale checkouts', () => {
  let activeLeaseId: string
  beforeAll(async () => {
    activeLeaseId = (
      await lease({
        startedAt: ago(DAY),
        endsAt: new Date(Date.now() + 300 * DAY),
      })
    ).id
  })

  async function pending(age: number) {
    const ref = `sl_${prefix}_${crypto.randomUUID()}`
    const p = await prisma.payment.create({
      data: {
        leaseId: activeLeaseId,
        amount: 1000,
        tenantFee: 19.9,
        type: 'RENT',
        dueDate: ago(age),
        paidAt: null,
        paymentStatus: 'PENDING',
        transactionRef: ref,
        createdAt: ago(age),
      },
    })
    return p
  }
  const tx = (reference: string, status: string) => ({
    status,
    reference,
    amount: 101990, // 1000 + 19.90, in pesewas
    currency: 'GHS',
    channel: 'mobile_money',
    fees: 1990,
    paid_at: new Date().toISOString(),
  })
  const get = (id: string) =>
    prisma.payment.findUniqueOrThrow({ where: { id } })

  it('asks Paystack about old checkouts and settles them', async () => {
    const recent = await pending(30 * 60_000)
    const paid = await pending(2 * HOUR)
    const stillOpen = await pending(2 * HOUR)
    const declined = await pending(2 * HOUR)
    const abandoned = await pending(25 * HOUR)
    const lost = await pending(25 * HOUR)
    paystackSays.set(paid.transactionRef!, tx(paid.transactionRef!, 'success'))
    paystackSays.set(
      stillOpen.transactionRef!,
      tx(stillOpen.transactionRef!, 'abandoned'),
    )
    paystackSays.set(
      declined.transactionRef!,
      tx(declined.transactionRef!, 'failed'),
    )
    paystackSays.set(
      abandoned.transactionRef!,
      tx(abandoned.transactionRef!, 'abandoned'),
    )
    paystackSays.set(lost.transactionRef!, 'unknown')

    const result = await settleStaleCheckouts({ now: new Date() })
    expect(result).toMatchObject({
      completed: 1,
      failed: 1,
      expired: 2,
      unreachable: 1,
    })

    // Too recent: the tenant may be paying right now
    expect(await get(recent.id)).toMatchObject({ paymentStatus: 'PENDING' })
    const asked = fetchMock.mock.calls.map((c) => String(c[0]))
    expect(asked.some((u) => u.includes(recent.transactionRef!))).toBe(false)

    expect(await get(paid.id)).toMatchObject({
      paymentStatus: 'COMPLETED',
      method: 'MOBILE_MONEY',
      failureReason: null,
    })
    expect(await get(stillOpen.id)).toMatchObject({ paymentStatus: 'PENDING' })
    expect(await get(declined.id)).toMatchObject({
      paymentStatus: 'FAILED',
      failureReason: 'DECLINED',
    })
    expect(await get(abandoned.id)).toMatchObject({
      paymentStatus: 'FAILED',
      failureReason: 'EXPIRED',
    })
    expect(await get(lost.id)).toMatchObject({
      paymentStatus: 'FAILED',
      failureReason: 'EXPIRED',
    })
  })

  it('completes an expired checkout if the money arrives after all', async () => {
    const p = await pending(25 * HOUR)
    paystackSays.set(p.transactionRef!, tx(p.transactionRef!, 'abandoned'))
    await settleStaleCheckouts({ now: new Date() })
    expect(await get(p.id)).toMatchObject({ failureReason: 'EXPIRED' })

    await sendWebhook({
      event: 'charge.success',
      data: tx(p.transactionRef!, 'success'),
    }).expect(200)
    expect(await get(p.id)).toMatchObject({
      paymentStatus: 'COMPLETED',
      failureReason: null,
    })
  })

  it('lets the tenant recover an expired checkout by verifying it', async () => {
    const p = await pending(25 * HOUR)
    paystackSays.set(p.transactionRef!, tx(p.transactionRef!, 'abandoned'))
    await settleStaleCheckouts({ now: new Date() })

    paystackSays.set(p.transactionRef!, tx(p.transactionRef!, 'success'))
    const res = await request(app)
      .get(`/api/v1/payments/verify/${p.transactionRef}`)
      .set(auth(tenant.token))
      .expect(200)
    expect(res.body.paymentStatus).toBe('COMPLETED')
  })

  it('never revives a payment Paystack itself declined', async () => {
    const p = await pending(2 * HOUR)
    paystackSays.set(p.transactionRef!, tx(p.transactionRef!, 'failed'))
    await settleStaleCheckouts({ now: new Date() })

    await sendWebhook({
      event: 'charge.success',
      data: tx(p.transactionRef!, 'success'),
    }).expect(200)
    expect(await get(p.id)).toMatchObject({
      paymentStatus: 'FAILED',
      failureReason: 'DECLINED',
    })
  })

  it('leaves manually recorded payments alone', async () => {
    const manual = await prisma.payment.create({
      data: {
        leaseId: activeLeaseId,
        amount: 1000,
        type: 'RENT',
        dueDate: ago(2 * DAY),
        paidAt: null,
        paymentStatus: 'PENDING',
        transactionRef: `${prefix}-bank-slip-1`,
        createdAt: ago(2 * DAY),
      },
    })
    await settleStaleCheckouts({ now: new Date() })
    expect(await get(manual.id)).toMatchObject({ paymentStatus: 'PENDING' })
  })
})

// ---------------------------------------------------------------------------

describe('Paying off an ended lease', () => {
  const checkout = (leaseId: string, amount: number, type = 'RENT') =>
    request(app)
      .post('/api/v1/payments/checkout')
      .set(auth(tenant.token))
      .send({ leaseId, amount, type })

  it('lets the tenant pay what they still owe, and no more', async () => {
    // Ended 10 days ago after about 3 months at 1,000 a month, nothing paid
    const ended = await lease({
      startedAt: ago(100 * DAY),
      endsAt: ago(10 * DAY),
      status: 'EXPIRED',
    })
    expect((await checkout(ended.id, 1000)).status).toBe(201)

    const tooMuch = await checkout(ended.id, 50_000)
    expect(tooMuch.status).toBe(409)
    expect(tooMuch.body.error).toMatch(/you can pay up to GHS \d/)

    expect((await checkout(ended.id, 100, 'UTILITY')).status).toBe(409)
  })

  it('also takes what is owed on a lease ended early or renewed', async () => {
    const over = { startedAt: ago(100 * DAY), endsAt: ago(10 * DAY) }
    for (const status of ['TERMINATED', 'RENEWED'] as const) {
      const old = await lease({
        ...over,
        status,
        ...(status === 'TERMINATED' && { terminatedAt: ago(50 * DAY) }),
      })
      expect((await checkout(old.id, 1000)).status).toBe(201)
      // Ended after 50 days: two months of rent, not the whole lease
      const most = status === 'TERMINATED' ? 2000 : 3000
      expect((await checkout(old.id, most)).status).toBe(201)
      expect((await checkout(old.id, most + 1000)).status).toBe(409)
      expect((await checkout(old.id, 100, 'UTILITY')).status).toBe(409)
    }
  })

  it('a lease renewed early can still be paid ahead until its last day', async () => {
    const running = await lease({
      startedAt: ago(2 * DAY),
      endsAt: new Date(Date.now() + 60 * DAY),
      status: 'RENEWED',
    })
    expect((await checkout(running.id, 2000)).status).toBe(201)
  })

  it('refuses a payment into an ended lease with nothing owed', async () => {
    const settled = await lease({
      startedAt: ago(40 * DAY),
      endsAt: ago(10 * DAY),
      status: 'EXPIRED',
    })
    await prisma.payment.create({
      data: {
        leaseId: settled.id,
        amount: 5000,
        type: 'RENT',
        dueDate: ago(40 * DAY),
        paidAt: ago(40 * DAY),
        paymentStatus: 'COMPLETED',
      },
    })
    const res = await checkout(settled.id, 100)
    expect(res.status).toBe(409)
    expect(res.body.error).toMatch(/nothing is owed/)
  })

  it('still refuses a draft lease', async () => {
    const draft = await lease({
      startedAt: ago(DAY),
      endsAt: new Date(Date.now() + 300 * DAY),
      status: 'DRAFT',
    })
    expect((await checkout(draft.id, 100)).status).toBe(404)
  })
})

// ---------------------------------------------------------------------------

describe('Purging old codes', () => {
  it('deletes codes a day past expiry and keeps recent ones', async () => {
    const make = (email: string, expiresAt: Date) =>
      prisma.otp.create({
        data: { email, codeHash: 'x'.repeat(64), expiresAt },
      })
    const old = await make(`${prefix}_old@test.local`, ago(2 * DAY))
    const justExpired = await make(`${prefix}_recent@test.local`, ago(HOUR))
    const live = await make(
      `${prefix}_live@test.local`,
      new Date(Date.now() + HOUR),
    )

    await purgeExpiredOtps({ now: new Date() })
    const left = await prisma.otp.findMany({
      where: { id: { in: [old.id, justExpired.id, live.id] } },
    })
    expect(left.map((o) => o.id).sort()).toEqual(
      [justExpired.id, live.id].sort(),
    )
  })
})
