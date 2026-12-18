/**
 * `npm run demo`: the API on a local demo database with sample people and
 * properties, for clicking through the apps. Emails are logged, not sent;
 * background jobs are off. Paying online goes to a practice page: no request
 * ever reaches Paystack, and no money moves.
 *
 * Uses the local PostgreSQL login from .env.testing but its own database
 * (sl_core_demo), and refuses any database that isn't on this computer.
 */
import { execFileSync } from 'child_process'
import { createServer } from 'http'
import { readFileSync } from 'fs'
import path from 'path'
import dotenv from 'dotenv'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '../generated/prisma'

const PASSWORD = 'demo-pass-2026'
const DB = 'sl_core_demo'
const APPS = {
  staff: 'http://localhost:3000',
  tenant: 'http://localhost:3001',
  vendor: 'http://localhost:3002',
}

// Read from the file, never from process.env: importing Prisma has already
// loaded .env into it, and that may point at a shared or hosted database
const testing = dotenv.parse(
  readFileSync(path.resolve(__dirname, '../.env.testing')),
)
const base = testing.DATABASE_URL
if (!base) throw new Error('DATABASE_URL is missing from .env.testing')
const url = new URL(base)
if (!['localhost', '127.0.0.1'].includes(url.hostname)) {
  throw new Error(`The demo only runs on a local database, not ${url.hostname}`)
}
url.pathname = `/${DB}`

Object.assign(process.env, testing, {
  NODE_ENV: 'development',
  PORT: '5000',
  DATABASE_URL: url.toString(),
  DIRECT_URL: url.toString(),
  ALLOWED_ORIGINS: Object.values(APPS).join(','),
  STAFF_APP_URL: APPS.staff,
  TENANT_APP_URL: APPS.tenant,
  VENDOR_APP_URL: APPS.vendor,
  PUBLIC_API_URL: 'http://localhost:5000',
  JOBS_ENABLED: 'false',
  UPLOAD_DIR: './uploads/demo',
  // Empty, not unset: otherwise the real values in .env would be picked up
  APP_EMAIL: '',
  APP_EMAIL_PASS: '',
  PAYSTACK_SECRET_KEY: 'sk_test_demo_only', // never sent: see practicePaystack
  PAYMENT_CALLBACK_URL: `${APPS.tenant}/payments/callback`,
  CLOUDINARY_CLOUD_NAME: '',
  CLOUDINARY_API_KEY: '',
  CLOUDINARY_API_SECRET: '',
  GOTENBERG_URL: '',
})

const API = 'http://localhost:5000/api/v1'

const PRACTICE_PORT = 5001

/** Stands in for Paystack: answers the API's calls and shows a page to "pay" on */
function practicePaystack() {
  type Tx = { amount: number; currency: string; status: string; paid_at?: string }
  const transactions = new Map<string, Tx>()
  const accounts: { name: string; code: string; type: string }[] = [
    { name: 'MTN', code: 'MTN', type: 'mobile_money' },
    { name: 'Telecel', code: 'VOD', type: 'mobile_money' },
    { name: 'Practice Bank', code: '999999', type: 'ghipss' },
  ]

  const answer = (url: URL, body: Record<string, unknown>) => {
    const ok = (data: unknown) =>
      new Response(JSON.stringify({ status: true, message: 'ok', data }), {
        headers: { 'Content-Type': 'application/json' },
      })
    if (url.pathname === '/transaction/initialize') {
      const reference = String(body.reference)
      transactions.set(reference, {
        amount: Number(body.amount),
        currency: String(body.currency),
        status: 'abandoned',
      })
      return ok({
        authorization_url: `http://localhost:${PRACTICE_PORT}/${reference}`,
        access_code: reference,
        reference,
      })
    }
    if (url.pathname.startsWith('/transaction/verify/')) {
      const reference = decodeURIComponent(url.pathname.split('/').pop()!)
      const tx = transactions.get(reference)
      // Forgotten when the demo restarts: as if they never paid
      if (tx) {
        const fees = Math.round(tx.amount * 0.0195)
        return ok({ reference, channel: 'mobile_money', fees, ...tx })
      }
    }
    if (url.pathname === '/bank') {
      return ok(accounts.filter((a) => a.type === url.searchParams.get('type')))
    }
    if (url.pathname.startsWith('/subaccount')) {
      return ok({ subaccount_code: 'ACCT_practice', account_name: 'Practice account' })
    }
    return new Response(
      JSON.stringify({ status: false, message: 'Not part of the practice payments' }),
      { status: 400, headers: { 'Content-Type': 'application/json' } },
    )
  }

  const realFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.hostname !== 'api.paystack.co') return realFetch(input, init)
    return answer(url, init?.body ? JSON.parse(String(init.body)) : {})
  }

  createServer((req, res) => {
    const [, reference, choice] = (req.url ?? '').split('?')[0].split('/')
    const tx = transactions.get(reference)
    if (!tx) {
      res.writeHead(404, { 'Content-Type': 'text/plain' })
      return res.end('This practice payment is no longer open. Go back to the app.')
    }
    if (choice) {
      if (tx.status !== 'success') {
        if (choice === 'pay') {
          tx.status = 'success'
          tx.paid_at = new Date().toISOString()
        } else if (choice === 'fail') tx.status = 'failed'
      }
      const back = `${APPS.tenant}/payments/callback?trxref=${reference}&reference=${reference}`
      res.writeHead(303, { Location: back })
      return res.end()
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width"><title>Practice payment</title>
<style>body{font:18px system-ui;max-width:420px;margin:10vh auto;padding:16px}
a{display:block;padding:14px;margin:12px 0;border:1px solid #777;border-radius:8px;text-align:center;color:inherit}</style>
<h1>Practice payment</h1><p>This is a test page. No real money moves.</p>
<p>To pay: <strong>${tx.currency} ${(tx.amount / 100).toFixed(2)}</strong></p>
<a href="/${reference}/pay">Pay (practice)</a>
<a href="/${reference}/fail">Pretend the payment fails</a>
<a href="/${reference}/back">Go back without paying</a></html>`)
  }).listen(PRACTICE_PORT, '127.0.0.1')
}

async function createDatabase() {
  const admin = new PrismaClient({ datasources: { db: { url: base } } })
  try {
    const found = await admin.$queryRaw<unknown[]>`
      SELECT 1 FROM pg_database WHERE datname = ${DB}`
    if (!found.length) await admin.$executeRawUnsafe(`CREATE DATABASE ${DB}`)
  } finally {
    await admin.$disconnect()
  }
  execFileSync(
    process.execPath,
    [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'],
    { stdio: 'inherit', cwd: path.resolve(__dirname, '..') },
  )
}

async function call<T = { id: string }>(
  token: string | null,
  method: string,
  route: string,
  body?: object,
): Promise<T> {
  const res = await fetch(API + route, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token && { Authorization: `Bearer ${token}` }),
    },
    body: body && JSON.stringify(body),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(`${method} ${route}: ${JSON.stringify(data)}`)
  return data as T
}

const months = (n: number, days = 0) => {
  const d = new Date()
  d.setMonth(d.getMonth() + n)
  d.setDate(d.getDate() + days)
  return d.toISOString()
}

async function seed(db: PrismaClient) {
  const password = await bcrypt.hash(PASSWORD, 10)
  const account = async (
    role: 'staff' | 'tenant' | 'vendor',
    email: string,
    profile: object,
  ) => {
    await db.user.create({ data: { email, password, [role]: { create: profile } } })
    const { tokens } = await call<{ tokens: { access: string } }>(
      null, 'POST', '/auth/login', { email, password: PASSWORD },
    )
    return tokens.access
  }
  const tenantEmail = 'tenant@demo.test'
  const vendorEmail = 'vendor@demo.test'
  const landlord = await account('staff', 'landlord@demo.test', {
    firstName: 'Ama', lastName: 'Mensah', phone: '0244000001',
  })
  const tenant = await account('tenant', tenantEmail, {
    firstName: 'Kofi', lastName: 'Boateng', phone: '0244000002', email: tenantEmail,
  })
  const vendor = await account('vendor', vendorEmail, {
    firstName: 'Yaw', lastName: 'Owusu', phone: '0244000003', email: vendorEmail,
    specialty: 'Plumbing',
  })

  const property = (name: string, cityName: string, address: string) =>
    call(landlord, 'POST', '/complexes', { name, cityName, address, countryCode: 'GHA' })
  const unit = (complex: { id: string }, label: string, type: string, rentAmount: number) =>
    call(landlord, 'POST', `/complexes/${complex.id}/units`, {
      label, type, rentAmount, rentCurrency: 'GHS',
    })
  const osu = await property('Adom Court', 'Accra', '14 Oxford Street, Osu')
  const ksi = await property('Nhyira Villas', 'Kumasi', '3 Ahodwo Road')
  await property('Sunrise Lodge', 'Takoradi', 'Beach Road')

  const flats = [
    await unit(osu, 'Flat 1', 'APARTMENT', 1500),
    await unit(osu, 'Flat 2', 'APARTMENT', 1500),
    await unit(osu, 'Flat 3', 'APARTMENT', 1800),
    await unit(osu, 'Studio A', 'STUDIO', 900),
    await unit(ksi, 'House 1', 'HOUSE', 3200),
    await unit(ksi, 'House 2', 'HOUSE', 3200),
    await unit(ksi, 'Room 5', 'ROOM', 450),
  ]

  // unit, who, months since the start, days to add, months paid, draft
  const rentals: [number, string, string, string, number, number, boolean?][] = [
    [0, 'Kofi', 'Boateng', tenantEmail, -3, 3], // this month not paid yet
    [1, 'Efua', 'Asante', 'efua@demo.test', -5, 6], // up to date
    [2, 'Kwame', 'Addo', 'kwame@demo.test', -6, 4], // well behind
    [4, 'Akosua', 'Frimpong', 'akosua@demo.test', -11, 12], // ending soon
    [5, 'Abena', 'Sarpong', 'abena@demo.test', 1, 0, true], // agreement not sent
  ]
  for (const [i, firstName, lastName, email, start, paid, draft] of rentals) {
    const { tenant: person } = await call<{ tenant: { id: string } }>(
      landlord, 'POST', '/tenants', { firstName, lastName, email },
    )
    const lease = await call<{ id: string; rentAmount: string }>(
      landlord, 'POST', '/leases', {
        unitId: flats[i].id,
        tenantId: person.id,
        startedAt: months(start, -2),
        endsAt: months(start + 12, -3),
        draft: Boolean(draft),
      },
    )
    for (let m = 0; m < paid; m++) {
      await call(landlord, 'POST', '/payments', {
        leaseId: lease.id,
        amount: Number(lease.rentAmount),
        method: m % 3 === 2 ? 'CASH' : 'MOBILE_MONEY',
        paidAt: months(start + m, -1),
      })
    }
  }

  const { vendor: plumber } = await call<{ vendor: { id: string } }>(
    landlord, 'POST', '/vendors', {
      firstName: 'Yaw', lastName: 'Owusu', email: vendorEmail, specialty: 'Plumbing',
    },
  )
  await call(tenant, 'POST', `/maintenance/units/${flats[0].id}`, {
    description: 'The kitchen tap is leaking and the cupboard under it is wet.',
  })
  const scheduled = await call(landlord, 'POST', `/maintenance/units/${flats[4].id}`, {
    description: 'Water heater in the main bathroom does not switch on.',
  })
  const waiting = await call(landlord, 'POST', `/maintenance/units/${flats[1].id}`, {
    description: 'Toilet keeps running after flushing.',
  })
  for (const job of [scheduled, waiting]) {
    await call(landlord, 'POST', `/maintenance/${job.id}/assign`, { vendorId: plumber.id })
  }
  await call(vendor, 'POST', `/maintenance/${scheduled.id}/vendor-response`, {
    vendorResponse: 'I will come with a new heating element.',
    scheduledFor: months(0, 3),
    cost: 350,
  })
}

async function main() {
  await createDatabase()
  practicePaystack()
  // Loaded only now, so it reads the settings above
  await import('../src/index')
  for (let i = 0; ; i++) {
    const up = await fetch(`${API}/health`).then((r) => r.ok, () => false)
    if (up) break
    if (i > 120) throw new Error('The API did not start')
    await new Promise((r) => setTimeout(r, 250))
  }

  const db = new PrismaClient()
  try {
    if ((await db.user.count()) === 0) {
      await seed(db)
      console.log('Demo data created')
    }
    // So the demo tenant can pay online. Left alone once it is set
    const { tokens } = await call<{ tokens: { access: string } }>(
      null, 'POST', '/auth/login',
      { email: 'landlord@demo.test', password: PASSWORD },
    )
    const set = await db.payoutAccount.findFirst({
      where: { staff: { user: { email: 'landlord@demo.test' } } },
    })
    if (!set) {
      await call(tokens.access, 'PUT', '/payouts/account', {
        type: 'MOBILE_MONEY', bankCode: 'MTN', accountNumber: '0244000001',
      })
    }
  } finally {
    await db.$disconnect()
  }
  console.log(`
Demo ready. Password for every account: ${PASSWORD}
  Landlord  ${APPS.staff}   landlord@demo.test
  Tenant    ${APPS.tenant}   tenant@demo.test
  Vendor    ${APPS.vendor}   vendor@demo.test
`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
