import crypto from 'crypto'
import request from 'supertest'
import { faker } from '@faker-js/faker'
import { Request, Response } from 'express'
import { app } from '../src/configs/server'
import { prisma } from '../src/configs/prisma'
import envConfig from '../src/configs/environment'
import { bouncer } from '../src/middlewares'
import {
  auth,
  cleanupByPrefix,
  createComplexWithUnit,
  createUserAndLogin,
  daysFromNow,
  addTenantContact,
} from './helpers'

const prefix = `paystack_testrun_${faker.string.alphanumeric(6).toLowerCase()}`
type Session = Awaited<ReturnType<typeof createUserAndLogin>>
let staff: Session, tenant: Session, otherTenant: Session
let leaseId: string

// ---- Fake Paystack API (outgoing calls) ----------------------------------
const fetchMock = jest.spyOn(global, 'fetch')

function paystackReplies(data: unknown, ok = true) {
  fetchMock.mockResolvedValueOnce(
    new Response(JSON.stringify({ status: ok, message: ok ? 'ok' : 'error', data }), {
      status: ok ? 200 : 400,
      headers: { 'Content-Type': 'application/json' },
    }) as unknown as globalThis.Response,
  )
}

// ---- Signed webhooks (incoming calls), exactly as Paystack signs them -----
function sendWebhook(event: unknown, signature?: string) {
  const raw = JSON.stringify(event)
  const sig =
    signature ??
    crypto.createHmac('sha512', envConfig.paystackSecretKey!).update(raw).digest('hex')
  return request(app)
    .post('/api/v1/payments/webhooks/paystack')
    .set('Content-Type', 'application/json')
    .set('x-paystack-signature', sig)
    .send(raw)
}

const success = (reference: string, amount: number, extra = {}) => ({
  event: 'charge.success',
  data: {
    status: 'success',
    reference,
    amount,
    currency: 'GHS',
    channel: 'mobile_money',
    fees: 2250,
    paid_at: '2026-12-14T10:00:00.000Z',
    ...extra,
  },
})

async function checkout(amount = 1500.5) {
  paystackReplies({
    authorization_url: 'https://checkout.paystack.com/fake123',
    access_code: 'fake123',
    reference: 'ignored',
  })
  const res = await request(app)
    .post('/api/v1/payments/checkout')
    .set(auth(tenant.token))
    .send({ leaseId, amount })
  expect(res.status).toBe(201)
  const body = res.body as {
    paymentId: string
    reference: string
    authorizationUrl: string
    breakdown: { amount: string; fee: string; total: string; currency: string }
  }
  return { ...body, charged: Math.round(Number(body.breakdown.total) * 100) }
}

const statusOf = async (id: string) =>
  (await prisma.payment.findUniqueOrThrow({ where: { id } })).paymentStatus

beforeAll(async () => {
  staff = await createUserAndLogin(prefix, 'staff')
  tenant = await createUserAndLogin(prefix, 'tenant')
  otherTenant = await createUserAndLogin(prefix, 'tenant', '2')
  await addTenantContact(staff.token, tenant)
  const { unit } = await createComplexWithUnit(staff.token)
  const lease = await request(app)
    .post('/api/v1/leases')
    .set(auth(staff.token))
    .send({
      unitId: unit.id,
      tenantId: tenant.user.tenant!.id,
      startedAt: daysFromNow(0),
      endsAt: daysFromNow(365),
      advanceSeconds: 0,
      noticePeriod: 30,
    })
  leaseId = lease.body.id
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

afterEach(() => fetchMock.mockReset())

afterAll(async () => {
  fetchMock.mockRestore()
  await cleanupByPrefix(prefix)
  await prisma.$disconnect()
})

describe('POST /payments/checkout', () => {
  it('creates a PENDING payment and returns the Paystack link', async () => {
    const res = await checkout(1500.5)

    expect(res.authorizationUrl).toBe('https://checkout.paystack.com/fake123')
    expect(res.reference).toMatch(/^sl_/)
    expect(await statusOf(res.paymentId)).toBe('PENDING')

    // Sent to Paystack in pesewas, with our reference
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('https://api.paystack.co/transaction/initialize')
    const sent = JSON.parse(String((init as RequestInit).body))
    expect(sent).toMatchObject({
      amount: 153035, // 1500.50 rent + 29.85 fee, in pesewas
      currency: 'GHS',
      reference: res.reference,
      email: tenant.user.email,
    })
    expect((init as RequestInit).headers).toMatchObject({
      Authorization: `Bearer ${envConfig.paystackSecretKey}`,
    })
  })

  it('only tenants can check out, and only for their own active lease', async () => {
    await request(app)
      .post('/api/v1/payments/checkout')
      .set(auth(staff.token))
      .send({ leaseId, amount: 100 })
      .expect(403)
    await request(app)
      .post('/api/v1/payments/checkout')
      .set(auth(otherTenant.token))
      .send({ leaseId, amount: 100 })
      .expect(404)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('marks the payment FAILED and returns 502 if Paystack refuses', async () => {
    paystackReplies(null, false)
    const res = await request(app)
      .post('/api/v1/payments/checkout')
      .set(auth(tenant.token))
      .send({ leaseId, amount: 100 })
      .expect(502)
    expect(res.body.error).toMatch(/provider/i)

    const latest = await prisma.payment.findFirst({
      where: { leaseId },
      orderBy: { createdAt: 'desc' },
    })
    expect(latest!.paymentStatus).toBe('FAILED')
  })
})

describe('Paystack webhook', () => {
  it('rejects a bad signature and changes nothing', async () => {
    const { paymentId, reference, charged } = await checkout()
    await sendWebhook(success(reference, charged), 'forged-signature').expect(401)
    await sendWebhook(success(reference, charged), undefined).expect(200) // sanity: valid one works
    expect(await statusOf(paymentId)).toBe('COMPLETED')
  })

  it('rejects a body that was tampered with after signing', async () => {
    const { paymentId, reference, charged } = await checkout()
    const raw = JSON.stringify(success(reference, 1))
    const sig = crypto
      .createHmac('sha512', envConfig.paystackSecretKey!)
      .update(JSON.stringify(success(reference, charged)))
      .digest('hex')
    await request(app)
      .post('/api/v1/payments/webhooks/paystack')
      .set('Content-Type', 'application/json')
      .set('x-paystack-signature', sig)
      .send(raw)
      .expect(401)
    expect(await statusOf(paymentId)).toBe('PENDING')
  })

  it('charge.success completes the payment with method, fee and paid date', async () => {
    const { paymentId, reference, charged } = await checkout()
    await sendWebhook(success(reference, charged)).expect(200)

    const p = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })
    expect(p.paymentStatus).toBe('COMPLETED')
    expect(p.method).toBe('MOBILE_MONEY')
    expect(p.feeAmount!.toString()).toBe('22.5')
    expect(p.paidAt!.toISOString()).toBe('2026-12-14T10:00:00.000Z')
  })

  it('duplicate webhooks are harmless (Paystack retries)', async () => {
    const { paymentId, reference, charged } = await checkout()
    await sendWebhook(success(reference, charged)).expect(200)
    const first = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })

    await Promise.all(
      Array.from({ length: 4 }, () =>
        sendWebhook(success(reference, charged, { paid_at: '2030-01-01T00:00:00.000Z' })),
      ),
    )
    const after = await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })
    expect(after.paymentStatus).toBe('COMPLETED')
    expect(after.paidAt!.toISOString()).toBe(first.paidAt!.toISOString())
  })

  it('a success with the wrong amount marks the payment FAILED', async () => {
    const { paymentId, reference, charged } = await checkout(1500.5)
    await sendWebhook(success(reference, 100)).expect(200)
    expect(await statusOf(paymentId)).toBe('FAILED')
  })

  it('a late success cannot resurrect a failed payment (out-of-order events)', async () => {
    const { paymentId, reference, charged } = await checkout()
    await sendWebhook({
      event: 'charge.failed',
      data: { status: 'failed', reference, amount: charged, currency: 'GHS' },
    }).expect(200)
    await sendWebhook(success(reference, charged)).expect(200)
    expect(await statusOf(paymentId)).toBe('FAILED')
  })

  it('acknowledges unknown references and unrelated events', async () => {
    await sendWebhook(success('sl_does-not-exist', 100)).expect(200)
    await sendWebhook({ event: 'transfer.success', data: { reference: 'x' } }).expect(200)
  })

  it('is reachable in production without Origin/x-client (bouncer exemption)', () => {
    const run = (path: string) => {
      const next = jest.fn()
      const res = { status: jest.fn().mockReturnThis(), json: jest.fn() }
      bouncer(
        { path, get: () => undefined, headers: {} } as unknown as Request,
        res as unknown as Response,
        next,
      )
      return { next, res }
    }
    expect(run('/api/v1/payments/webhooks/paystack').next).toHaveBeenCalled()
    const blocked = run('/api/v1/payments')
    expect(blocked.next).not.toHaveBeenCalled()
    expect(blocked.res.status).toHaveBeenCalledWith(403)
  })
})

describe('GET /payments/verify/:reference', () => {
  it('asks Paystack and completes a pending payment (webhook was late)', async () => {
    const { paymentId, reference, charged } = await checkout()
    paystackReplies(success(reference, charged).data)

    const res = await request(app)
      .get(`/api/v1/payments/verify/${reference}`)
      .set(auth(tenant.token))
      .expect(200)

    expect(res.body.paymentStatus).toBe('COMPLETED')
    expect(String(fetchMock.mock.lastCall![0])).toBe(
      `https://api.paystack.co/transaction/verify/${reference}`,
    )
    expect(await statusOf(paymentId)).toBe('COMPLETED')
  })

  it('does not call Paystack again once settled', async () => {
    const { reference, charged } = await checkout()
    await sendWebhook(success(reference, charged)).expect(200)
    fetchMock.mockReset()

    await request(app)
      .get(`/api/v1/payments/verify/${reference}`)
      .set(auth(staff.token))
      .expect(200)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("is 404 for someone else's payment", async () => {
    const { reference, charged } = await checkout()
    await request(app)
      .get(`/api/v1/payments/verify/${reference}`)
      .set(auth(otherTenant.token))
      .expect(404)
  })
})
