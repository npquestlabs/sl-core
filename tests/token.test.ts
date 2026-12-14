import request from 'supertest'
import bcrypt from 'bcryptjs'
import { faker } from '@faker-js/faker'
import { app } from '../src/configs/server'
import { prisma } from '../src/configs/prisma'
import { generateToken } from '../src/util/token'

const prefix = `token_testrun_${faker.string.alphanumeric(6).toLowerCase()}`
const password = 'OriginalPassw0rd!'
let staffEmail: string

beforeAll(async () => {
  staffEmail = `${prefix}_staff@test.local`
  await prisma.user.create({
    data: {
      email: staffEmail,
      password: await bcrypt.hash(password, 10),
      staff: { create: { firstName: 'Ama', lastName: 'Mensah' } },
    },
  })
})

afterAll(async () => {
  const users = await prisma.user.findMany({
    where: { email: { startsWith: prefix } },
    select: { id: true },
  })
  const ids = users.map((u) => u.id)
  await prisma.staff.deleteMany({ where: { userId: { in: ids } } })
  await prisma.user.deleteMany({ where: { id: { in: ids } } })
  await prisma.$disconnect()
})

const login = (pwd = password) =>
  request(app).post('/api/v1/auth/login').send({ email: staffEmail, password: pwd })

describe('Token purposes', () => {
  it('an access token works on protected routes', async () => {
    const { body } = await login().expect(200)
    await request(app)
      .get('/api/v1/complexes')
      .set('Authorization', `Bearer ${body.tokens.access}`)
      .expect(200)
  })

  it('an email (password reset) token is rejected as a login', async () => {
    const { body } = await request(app)
      .post('/api/v1/auth/forgot-password')
      .send({ email: staffEmail })
      .expect(200)
    expect(body.emailToken).toBeDefined()

    await request(app)
      .get('/api/v1/complexes')
      .set('Authorization', `Bearer ${body.emailToken}`)
      .expect(401)
  })

  it('a Google completion token cannot impersonate a staff user', async () => {
    const forged = generateToken('oauth_completion', {
      email: `${prefix}_google@test.local`,
      staff: { firstName: 'No', lastName: 'Account' },
    })
    await request(app)
      .get('/api/v1/complexes')
      .set('Authorization', `Bearer ${forged}`)
      .expect(401)
    await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${forged}`)
      .expect(401)
  })

  it('an access token cannot be used as an email login link', async () => {
    const { body } = await login().expect(200)
    await request(app)
      .post('/api/v1/auth/verifications/use')
      .set('x-client', 'staff')
      .send({ token: body.tokens.access })
      .expect(400)
  })

  it('an access token cannot complete a Google registration', async () => {
    const { body } = await login().expect(200)
    await request(app)
      .post('/api/v1/auth/google/register')
      .set('x-client', 'staff')
      .send({ token: body.tokens.access })
      .expect(400)
  })

  it('a garbage token is rejected cleanly', async () => {
    await request(app)
      .post('/api/v1/auth/verifications/use')
      .set('x-client', 'staff')
      .send({ token: 'not-a-jwt' })
      .expect(400)
  })
})

describe('Email flows still work', () => {
  it('verifications/new sends a link for an existing user', async () => {
    const { body } = await request(app)
      .post('/api/v1/auth/verifications/new')
      .send({ email: staffEmail })
      .expect(200)
    expect(body.emailToken).toBeDefined()
  })

  it('verifications/new validates the body', async () => {
    await request(app).post('/api/v1/auth/verifications/new').send({}).expect(400)
  })

  it('forgot password -> email link -> reset password -> login with new password', async () => {
    const forgot = await request(app)
      .post('/api/v1/auth/forgot-password')
      .send({ email: staffEmail })
      .expect(200)

    const used = await request(app)
      .post('/api/v1/auth/verifications/use')
      .set('x-client', 'staff')
      .send({ token: forgot.body.emailToken })
      .expect(200)
    const access = used.body.tokens.access

    const newPassword = 'BrandNewPassw0rd!'
    await request(app)
      .post('/api/v1/auth/reset-password')
      .set('Authorization', `Bearer ${access}`)
      .send({ password: newPassword })
      .expect(200)

    await login(password).expect(401)
    await login(newPassword).expect(200)

    // restore for other tests
    await prisma.user.update({
      where: { email: staffEmail },
      data: { password: await bcrypt.hash(password, 10) },
    })
  })
})
