import { faker } from '@faker-js/faker'
import express from 'express'
import request from 'supertest'
import { prisma } from '../src/configs/prisma'
import { createLimiter } from '../src/configs/limiter'
import { app } from '../src/configs/server'
import {
  createOtp,
  verifyOtp,
  MAX_OTP_ATTEMPTS,
} from '../src/services/otp.service'

const prefix = `otp_testrun_${faker.string.alphanumeric(6).toLowerCase()}`
let n = 0
const newEmail = () => `${prefix}_${n++}@test.local`

/** Pretend the email's codes were issued long ago, past the resend cooldown. */
const ageCodes = (email: string) =>
  prisma.otp.updateMany({
    where: { email },
    data: { createdAt: new Date(Date.now() - 5 * 60 * 1000) },
  })

afterAll(async () => {
  await prisma.otp.deleteMany({ where: { email: { startsWith: prefix } } })
  await prisma.user.deleteMany({ where: { email: { startsWith: prefix } } })
  await prisma.$disconnect()
})

describe('OTP service', () => {
  it('accepts the right code once, and only once', async () => {
    const email = newEmail()
    await createOtp(email, '123456')
    expect(await verifyOtp(email, '123456')).toBe(true)
    expect(await verifyOtp(email, '123456')).toBe(false)
  })

  it('stores a hash, never the code itself', async () => {
    const email = newEmail()
    await createOtp(email, '654321')
    const row = await prisma.otp.findFirstOrThrow({ where: { email } })
    expect(row.codeHash).not.toContain('654321')
    expect(row.codeHash).toMatch(/^[0-9a-f]{64}$/)
  })

  it(`allows ${MAX_OTP_ATTEMPTS - 1} wrong guesses, then the right code still works`, async () => {
    const email = newEmail()
    await createOtp(email, '111111')
    for (let i = 0; i < MAX_OTP_ATTEMPTS - 1; i++) {
      expect(await verifyOtp(email, '000000')).toBe(false)
    }
    expect(await verifyOtp(email, '111111')).toBe(true)
  })

  it(`burns the code after ${MAX_OTP_ATTEMPTS} wrong guesses, even if the right one follows`, async () => {
    const email = newEmail()
    await createOtp(email, '111111')
    for (let i = 0; i < MAX_OTP_ATTEMPTS; i++) {
      await verifyOtp(email, '000000')
    }
    expect(await verifyOtp(email, '111111')).toBe(false)
    const row = await prisma.otp.findFirstOrThrow({ where: { email } })
    expect(row.attempts).toBe(MAX_OTP_ATTEMPTS)
  })

  it('counts wrong guesses fired in parallel (no race past the limit)', async () => {
    const email = newEmail()
    await createOtp(email, '111111')
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        verifyOtp(email, String(200000 + i)),
      ),
    )
    expect(await verifyOtp(email, '111111')).toBe(false)
    const row = await prisma.otp.findFirstOrThrow({ where: { email } })
    expect(row.attempts).toBe(MAX_OTP_ATTEMPTS) // capped, never overshoots
  })

  it('lets only one of many parallel correct submissions through', async () => {
    const email = newEmail()
    await createOtp(email, '777777')
    const results = await Promise.all(
      Array.from({ length: 10 }, () => verifyOtp(email, '777777')),
    )
    expect(results.filter(Boolean)).toHaveLength(1)
  })

  it('refuses a new code within the cooldown (429)', async () => {
    const email = newEmail()
    await createOtp(email, '111111')
    await expect(createOtp(email, '222222')).rejects.toMatchObject({
      statusCode: 429,
    })
    // The first code is untouched by the refused request
    expect(await verifyOtp(email, '111111')).toBe(true)
  })

  it('a new code (after the cooldown) replaces the old one and resets attempts', async () => {
    const email = newEmail()
    await createOtp(email, '333333')
    for (let i = 0; i < MAX_OTP_ATTEMPTS; i++) await verifyOtp(email, '000000')
    await ageCodes(email)
    await createOtp(email, '444444')
    expect(await verifyOtp(email, '333333')).toBe(false)
    expect(await verifyOtp(email, '444444')).toBe(true)
  })

  it('an expired code is rejected', async () => {
    const email = newEmail()
    await createOtp(email, '555555')
    await prisma.otp.updateMany({
      where: { email },
      data: { expiresAt: new Date(Date.now() - 1000) },
    })
    expect(await verifyOtp(email, '555555')).toBe(false)
  })

  it('a freshly created code is always valid (no race with deleting old codes)', async () => {
    const lost: number[] = []
    for (let i = 0; i < 40; i++) {
      const email = newEmail()
      await createOtp(email, '111111') // an older code for the same email
      await ageCodes(email)
      await createOtp(email, '222222')
      if (!(await verifyOtp(email, '222222'))) lost.push(i)
    }
    expect(lost).toEqual([])
  })
})

describe('Registration with OTP over HTTP', () => {
  const userFor = (email: string) => ({
    email,
    password: 'Password123!',
    staff: { firstName: 'Otp', lastName: 'Tester', phone: '+233200000000' },
  })

  it('locks out stage-two after too many wrong codes', async () => {
    const email = newEmail()
    const user = userFor(email)
    const one = await request(app)
      .post('/api/v1/auth/register/stage-one')
      .send({ email, user })
      .expect(200)

    for (let i = 0; i < MAX_OTP_ATTEMPTS; i++) {
      await request(app)
        .post('/api/v1/auth/register/stage-two')
        .send({ otp: '000000', user })
        .expect(400)
    }
    await request(app)
      .post('/api/v1/auth/register/stage-two')
      .send({ otp: one.body.otp, user })
      .expect(400)
    expect(await prisma.user.findUnique({ where: { email } })).toBeNull()
  })

  it('stage-one refuses to send the code to a different address than the account', async () => {
    const email = newEmail()
    await request(app)
      .post('/api/v1/auth/register/stage-one')
      .send({ email: newEmail(), user: userFor(email) })
      .expect(400)
  })

  it('resending immediately is refused with 429', async () => {
    const email = newEmail()
    const user = userFor(email)
    await request(app)
      .post('/api/v1/auth/register/stage-one')
      .send({ email, user })
      .expect(200)
    await request(app)
      .post('/api/v1/auth/register/resend-verification')
      .send({ email, user })
      .expect(429)
  })
})

describe('Auth rate limiter', () => {
  it('blocks an IP after the limit and answers 429 as JSON', async () => {
    const mini = express()
    mini.use(createLimiter(3, { skipInTest: false }))
    mini.get('/', (_req, res) => res.json({ ok: true }))

    for (let i = 0; i < 3; i++) await request(mini).get('/').expect(200)
    const blocked = await request(mini).get('/').expect(429)
    expect(blocked.body.error).toMatch(/too many requests/i)
    expect(blocked.headers['retry-after']).toBeDefined()
  })
})
