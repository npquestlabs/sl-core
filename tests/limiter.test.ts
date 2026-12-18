import express from 'express'
import request from 'supertest'
import {
  accountOrIp,
  createAuthLimiters,
  createLimiter,
} from '../src/configs/limiter'
import { generateToken } from '../src/util/token'

const MAX = 2

function miniApp() {
  const mini = express()
  mini.use(createLimiter(MAX, { skipInTest: false, keyFor: accountOrIp }))
  mini.get('/', (_req, res) => res.json({ ok: true }))
  return mini
}

const get = (app: express.Express, token?: string) => {
  const req = request(app).get('/')
  return token ? req.set('Authorization', `Bearer ${token}`) : req
}

const access = (id: string) => generateToken('access', { id })

describe('General rate limiter', () => {
  it('gives each signed-in account its own allowance on a shared IP', async () => {
    const app = miniApp()
    for (let i = 0; i < MAX; i++) await get(app, access('a')).expect(200)
    await get(app, access('a')).expect(429)
    await get(app, access('b')).expect(200)
    await get(app).expect(200)
  })

  it('counts an account across its tokens, so refreshing does not reset it', async () => {
    const app = miniApp()
    for (let i = 0; i < MAX; i++) {
      await get(app, generateToken('access', { id: 'a', sid: i })).expect(200)
    }
    await get(app, generateToken('access', { id: 'a', sid: 'new' })).expect(429)
  })

  it('counts forged, expired and wrong-purpose tokens by IP', async () => {
    const app = miniApp()
    await get(app, 'made-up').expect(200)
    await get(
      app,
      generateToken('access', { id: 'a' }, { expiresIn: -1 }),
    ).expect(200)
    await get(app, generateToken('email', { id: 'a' })).expect(429)
  })
})

describe('Login rate limiters', () => {
  const loginApp = () => {
    const mini = express()
    mini.use(express.json())
    mini.use(createAuthLimiters({ perPerson: 2, perIp: 5, skipInTest: false }))
    mini.post('/', (_req, res) => res.json({ ok: true }))
    return mini
  }
  const post = (app: express.Express, body: object) =>
    request(app).post('/').send(body)

  it('stops guessing at one account without blocking others on that IP', async () => {
    const app = loginApp()
    await post(app, { email: 'ama@x.com' }).expect(200)
    await post(app, { email: ' AMA@x.com ' }).expect(200) // same person
    await post(app, { email: 'ama@x.com' }).expect(429)
    await post(app, { email: 'kofi@x.com' }).expect(200)
  })

  it('reads the email of a sign-up in progress', async () => {
    const app = loginApp()
    const body = { otp: '123456', user: { email: 'ama@x.com' } }
    await post(app, body).expect(200)
    await post(app, body).expect(200)
    await post(app, body).expect(429)
  })

  it('caps one IP trying many accounts', async () => {
    const app = loginApp()
    for (let i = 0; i < 5; i++) {
      await post(app, { email: `u${i}@x.com` }).expect(200)
    }
    await post(app, { email: 'u9@x.com' }).expect(429)
  })

  it('counts requests that name nobody by IP only', async () => {
    const app = loginApp()
    for (let i = 0; i < 5; i++) await post(app, { token: 't' }).expect(200)
    await post(app, { token: 't' }).expect(429)
  })
})
