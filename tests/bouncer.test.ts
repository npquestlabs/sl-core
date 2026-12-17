import express from 'express'
import request from 'supertest'
import { bouncer } from '../src/middlewares'
import verifyRoutes from '../src/routes/verify.routes'
import { prisma } from '../src/configs/prisma'

/**
 * The bouncer only runs in production, so this mounts it in front of a copy
 * of the routes it guards, the way server.ts does there.
 */
const prod = express()
prod.use(bouncer)
prod.use('/api/v1/verify', verifyRoutes)
prod.all('*', (_req, res) => res.json({ reached: true }))

afterAll(() => prisma.$disconnect())

describe('Bouncer (production only)', () => {
  it("lets a phone camera open an agreement's verification link", async () => {
    // No Origin, no x-client: what a QR scan sends. The code doesn't exist,
    // so the controller answers 404: the point is that it got there
    const res = await request(prod).get('/api/v1/verify/ABCD-EFGH-JKLM')
    expect(res.status).not.toBe(403)
    expect(res.body.error).not.toBe('Permission denied')
  })

  it('only for reading', async () => {
    await request(prod).post('/api/v1/verify/ABCD-EFGH-JKLM').expect(403)
    await request(prod).delete('/api/v1/verify/ABCD-EFGH-JKLM').expect(403)
  })

  it('not for look-alike paths', async () => {
    // Paystack payment verification is for logged-in tenants in our apps
    await request(prod).get('/api/v1/payments/verify/sl_ref').expect(403)
    await request(prod).get('/api/v1/verifyx/ABCD').expect(403)
    await request(prod).get('/api/v1/leases').expect(403)
  })

  it('still lets requests from our apps through', async () => {
    const origin = process.env.ALLOWED_ORIGINS?.split(',')[0] ?? ''
    const res = await request(prod)
      .get('/api/v1/leases')
      .set('Origin', origin)
      .set('x-client', 'staff')
      .expect(200)
    expect(res.body.reached).toBe(true)
  })
})
