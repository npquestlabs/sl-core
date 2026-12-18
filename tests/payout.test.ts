import crypto from 'crypto'
import request from 'supertest'
import { faker } from '@faker-js/faker'
import { app } from '../src/configs/server'
import { prisma } from '../src/configs/prisma'
import envConfig from '../src/configs/environment'
import { clearBankCache } from '../src/services/paystack.service'
import {
  addTenantContact,
  auth,
  cleanupByPrefix,
  createComplexWithUnit,
  createUserAndLogin,
  daysFromNow,
} from './helpers'

const prefix = `payout_testrun_${faker.string.alphanumeric(6).toLowerCase()}`
type Session = Awaited<ReturnType<typeof createUserAndLogin>>

const fetchMock = jest.spyOn(global, 'fetch')
function paystackReplies(data: unknown, status = 200, message = 'ok') {
  fetchMock.mockResolvedValueOnce(
    new Response(JSON.stringify({ status: status < 400, message, data }), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }) as unknown as globalThis.Response,
  )
}
const sentBody = (i: number) => JSON.parse(String((fetchMock.mock.calls[i][1] as RequestInit).body))
const sentUrl = (i: number) => String(fetchMock.mock.calls[i][0])

const MOMO_PROVIDERS = [
  { name: 'MTN Mobile Money', code: 'MTN', type: 'mobile_money', active: true },
  { name: 'Telecel Cash', code: 'VOD', type: 'mobile_money', active: true },
  { name: 'Old Provider', code: 'OLD', type: 'mobile_money', active: false },
]

const setAccount = (token: string, body: Record<string, unknown>) =>
  request(app).put('/api/v1/payouts/account').set(auth(token)).send(body)

beforeEach(() => {
  fetchMock.mockReset()
  clearBankCache()
})

afterAll(async () => {
  fetchMock.mockRestore()
  await cleanupByPrefix(prefix)
  await prisma.$disconnect()
})

describe('GET /payouts/banks', () => {
  it('lists active providers and caches the list', async () => {
    const owner = await createUserAndLogin(prefix, 'staff', 'banks')
    paystackReplies(MOMO_PROVIDERS)

    const first = await request(app)
      .get('/api/v1/payouts/banks?type=mobile_money')
      .set(auth(owner.token))
      .expect(200)
    expect(first.body.map((b: { code: string }) => b.code)).toEqual(['MTN', 'VOD'])
    expect(sentUrl(0)).toBe('https://api.paystack.co/bank?currency=GHS&type=mobile_money')

    await request(app)
      .get('/api/v1/payouts/banks?type=mobile_money')
      .set(auth(owner.token))
      .expect(200)
    expect(fetchMock).toHaveBeenCalledTimes(1) // second answer came from the cache
  })
})

describe('PUT /payouts/account', () => {
  let owner: Session
  beforeAll(async () => {
    owner = await createUserAndLogin(prefix, 'staff', 'acct')
  })

  it('needs an account first', async () => {
    await request(app).get('/api/v1/payouts/account').set(auth(owner.token)).expect(404)
  })

  it('creates a Paystack subaccount with 0% platform share, storing only the last 4 digits', async () => {
    paystackReplies(MOMO_PROVIDERS)
    paystackReplies({ subaccount_code: `ACCT_${prefix}_1`, account_name: 'TEST STAFFACCT' })

    const res = await setAccount(owner.token, {
      type: 'MOBILE_MONEY',
      bankCode: 'MTN',
      accountNumber: '0241234567',
    }).expect(201)

    expect(sentUrl(1)).toBe('https://api.paystack.co/subaccount')
    expect(sentBody(1)).toEqual({
      business_name: 'Test staffacct',
      settlement_bank: 'MTN',
      account_number: '0241234567',
      percentage_charge: 0,
      primary_contact_email: owner.user.email,
    })
    expect(res.body).toMatchObject({
      type: 'MOBILE_MONEY',
      bankName: 'MTN Mobile Money',
      accountNumberLast4: '4567',
      accountName: 'TEST STAFFACCT',
    })
    expect(JSON.stringify(res.body)).not.toContain('0241234567')
    expect(JSON.stringify(res.body)).not.toContain('ACCT_')

    const row = await prisma.payoutAccount.findUniqueOrThrow({
      where: { staffId: owner.user.staff!.id },
    })
    expect(row.accountNumberLast4).toBe('4567')

    const view = await request(app).get('/api/v1/payouts/account').set(auth(owner.token)).expect(200)
    expect(view.body.accountNumberLast4).toBe('4567')
  })

  it('changing the account updates the same subaccount', async () => {
    paystackReplies(MOMO_PROVIDERS)
    paystackReplies({ subaccount_code: `ACCT_${prefix}_1`, account_name: 'TEST STAFFACCT' })

    const res = await setAccount(owner.token, {
      type: 'MOBILE_MONEY',
      bankCode: 'VOD',
      accountNumber: '0209999888',
    }).expect(200)

    expect(sentUrl(1)).toBe(`https://api.paystack.co/subaccount/ACCT_${prefix}_1`)
    expect((fetchMock.mock.calls[1][1] as RequestInit).method).toBe('PUT')
    expect(res.body).toMatchObject({ bankName: 'Telecel Cash', accountNumberLast4: '9888' })
    expect(await prisma.payoutAccount.count({ where: { staffId: owner.user.staff!.id } })).toBe(1)
  })

  it('rejects an unknown provider without calling Paystack to create anything', async () => {
    paystackReplies(MOMO_PROVIDERS)
    await setAccount(owner.token, { type: 'MOBILE_MONEY', bankCode: 'OLD', accountNumber: '0241234567' }).expect(400)
    expect(fetchMock).toHaveBeenCalledTimes(1) // only the provider list
  })

  it("explains when Paystack can't verify the account", async () => {
    const other = await createUserAndLogin(prefix, 'staff', 'badacct')
    paystackReplies(MOMO_PROVIDERS)
    paystackReplies(null, 400, 'Account details are invalid')
    const res = await setAccount(other.token, {
      type: 'MOBILE_MONEY',
      bankCode: 'MTN',
      accountNumber: '0000000000',
    }).expect(400)
    expect(res.body.error).toBe('Paystack could not verify this account: Account details are invalid')
    expect(await prisma.payoutAccount.count({ where: { staffId: other.user.staff!.id } })).toBe(0)
  })

  it('validates input and is staff only', async () => {
    await setAccount(owner.token, { type: 'MOBILE_MONEY', bankCode: 'MTN', accountNumber: '02412abc' }).expect(400)
    await setAccount(owner.token, { type: 'CASH', bankCode: 'MTN', accountNumber: '0241234567' }).expect(400)
    const tenant = await createUserAndLogin(prefix, 'tenant', 'acct')
    await setAccount(tenant.token, { type: 'MOBILE_MONEY', bankCode: 'MTN', accountNumber: '0241234567' }).expect(403)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('Online rent goes to the complex owner, tenant pays the fee', () => {
  let owner: Session, caretaker: Session, tenant: Session
  let leaseId: string

  beforeAll(async () => {
    owner = await createUserAndLogin(prefix, 'staff', 'owner')
    caretaker = await createUserAndLogin(prefix, 'staff', 'caretaker')
    tenant = await createUserAndLogin(prefix, 'tenant', 'payer')

    // Owner creates the complex (SUPERADMIN); a caretaker is added as REGULAR staff
    const { complex, unit } = await createComplexWithUnit(owner.token, { rentAmount: 1500 })
    await prisma.complexAssignment.create({
      data: { complexId: complex.id, staffId: caretaker.user.staff!.id, role: 'REGULAR' },
    })

    // The caretaker is the one who signs the lease
    await addTenantContact(caretaker.token, tenant)
    const lease = await request(app)
      .post('/api/v1/leases')
      .set(auth(caretaker.token))
      .send({
        unitId: unit.id,
        tenantId: tenant.user.tenant!.id,
        startedAt: daysFromNow(-1),
        endsAt: daysFromNow(365),
        advanceMonths: 0,
        noticePeriod: 30,
      })
      .expect(201)
    leaseId = lease.body.id
  })

  const checkout = () =>
    request(app)
      .post('/api/v1/payments/checkout')
      .set(auth(tenant.token))
      .send({ leaseId, amount: 1500 })
  /** What the tenant's app is told, before they try to pay */
  const canPayOnline = async () =>
    (
      await request(app)
        .get('/api/v1/leases/mine')
        .set(auth(tenant.token))
        .expect(200)
    ).body.find((l: { id: string }) => l.id === leaseId).canPayOnline

  it("is refused (409) while the owner hasn't set up payouts, and nothing is created", async () => {
    const before = await prisma.payment.count({ where: { leaseId } })
    const res = await checkout().expect(409)
    expect(res.body.error).toMatch(/landlord hasn't set up online payments/)
    expect(await prisma.payment.count({ where: { leaseId } })).toBe(before)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(await canPayOnline()).toBe(false)
  })

  it("routes to the owner's subaccount (not the caretaker's), with the fee on top", async () => {
    // Both have payout accounts: only the owner's may be used
    for (const [s, code] of [
      [caretaker, 'CARETAKER'],
      [owner, 'OWNER'],
    ] as const) {
      await prisma.payoutAccount.create({
        data: {
          staffId: s.user.staff!.id,
          subaccountCode: `ACCT_${prefix}_${code}`,
          type: 'BANK',
          bankCode: '130100',
          bankName: 'Test Bank',
          accountNumberLast4: '1111',
        },
      })
      expect(await canPayOnline()).toBe(s === owner)
    }

    paystackReplies({ authorization_url: 'https://checkout.paystack.com/x', access_code: 'x', reference: 'x' })
    const res = await checkout().expect(201)

    expect(res.body.breakdown).toEqual({ currency: 'GHS', amount: '1500.00', fee: '29.84', total: '1529.84' })
    expect(sentBody(0)).toMatchObject({
      amount: 152984,
      subaccount: `ACCT_${prefix}_OWNER`,
      bearer: 'subaccount',
    })

    const payment = await prisma.payment.findUniqueOrThrow({ where: { id: res.body.paymentId } })
    expect(payment.amount.toString()).toBe('1500')
    expect(payment.tenantFee!.toString()).toBe('29.84')
    expect(payment.settlementSubaccount).toBe(`ACCT_${prefix}_OWNER`)

    // Paystack confirms the full charged total -> COMPLETED; only the rent counts towards the balance
    const raw = JSON.stringify({
      event: 'charge.success',
      data: { status: 'success', reference: res.body.reference, amount: 152984, currency: 'GHS', channel: 'card' },
    })
    await request(app)
      .post('/api/v1/payments/webhooks/paystack')
      .set('Content-Type', 'application/json')
      .set(
        'x-paystack-signature',
        crypto.createHmac('sha512', envConfig.paystackSecretKey!).update(raw).digest('hex'),
      )
      .send(raw)
      .expect(200)

    const settled = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })
    expect(settled.paymentStatus).toBe('COMPLETED')

    const balance = await request(app)
      .get(`/api/v1/leases/${leaseId}/balance`)
      .set(auth(tenant.token))
      .expect(200)
    expect(balance.body.paid).toBe('1500.00')
  })

  it('a webhook for only the rent (fee missing) is treated as an amount mismatch', async () => {
    paystackReplies({ authorization_url: 'https://checkout.paystack.com/y', access_code: 'y', reference: 'y' })
    const res = await checkout().expect(201)
    const raw = JSON.stringify({
      event: 'charge.success',
      data: { status: 'success', reference: res.body.reference, amount: 150000, currency: 'GHS' },
    })
    await request(app)
      .post('/api/v1/payments/webhooks/paystack')
      .set('Content-Type', 'application/json')
      .set(
        'x-paystack-signature',
        crypto.createHmac('sha512', envConfig.paystackSecretKey!).update(raw).digest('hex'),
      )
      .send(raw)
      .expect(200)
    const p = await prisma.payment.findUniqueOrThrow({ where: { id: res.body.paymentId } })
    expect(p.paymentStatus).toBe('FAILED')
  })
})
