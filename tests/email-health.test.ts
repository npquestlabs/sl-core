import request from 'supertest'
import { app } from '../src/configs/server'
import * as email from '../src/configs/email'
import { prisma } from '../src/configs/prisma'
import {
  checkPdfRenderer,
  pdfHealth,
  setRenderer,
  type PdfRenderer,
} from '../src/documents/renderer'

const { connectEmail, emailHealth } = email

describe('GET /api/v1/health', () => {
  it('answers without a token, Origin or x-client', async () => {
    const res = await request(app).get('/api/v1/health').expect(200)
    expect(res.body).toEqual({
      status: 'ok',
      database: 'up',
      email: 'disabled',
      pdf: 'unchecked',
    })
    expect(res.headers['cache-control']).toBe('no-store')
  })

  it('an unreachable database is 503', async () => {
    const spy = jest
      .spyOn(prisma, '$queryRaw')
      .mockRejectedValue(new Error('connection refused') as never)
    try {
      const res = await request(app).get('/api/v1/health').expect(503)
      expect(res.body.status).toBe('down')
    } finally {
      spy.mockRestore()
    }
  })
})

describe('Startup email check', () => {
  it('a rejected password is reported and logged, not thrown', async () => {
    const ok = await connectEmail({
      enabled: true,
      verify: () =>
        Promise.reject(
          new Error(
            'Invalid login: 535-5.7.8 Username and Password not accepted',
          ),
        ),
    })
    expect(ok).toBe(false)
    expect(emailHealth()).toMatchObject({ status: 'failing' })
    expect(emailHealth().error).toMatch(/535/)
  })

  it('shows on /health as degraded (still 200), without the error text', async () => {
    const res = await request(app).get('/api/v1/health').expect(200)
    expect(res.body).toMatchObject({
      status: 'degraded',
      database: 'up',
      email: 'failing',
    })
    expect(JSON.stringify(res.body)).not.toContain('535')
  })

  it('a mail server that never answers is given up on', async () => {
    const started = Date.now()
    const ok = await connectEmail({
      enabled: true,
      timeoutMs: 200,
      verify: () => new Promise(() => {}),
    })
    expect(ok).toBe(false)
    expect(Date.now() - started).toBeLessThan(2000)
    expect(emailHealth().error).toMatch(/No answer/)
  })

  it('recovers by itself once a send succeeds', async () => {
    email.markEmail(true)
    expect(emailHealth().status).toBe('ok')
    const res = await request(app).get('/api/v1/health').expect(200)
    expect(res.body.status).toBe('ok')
  })
})

describe('PDF renderer check', () => {
  const fake = (render: PdfRenderer['render']): PdfRenderer => ({
    name: 'fake',
    render,
    close: async () => {},
  })
  afterAll(() => setRenderer(null))

  it('a renderer that fails at startup is reported, not thrown, and shows on /health', async () => {
    await setRenderer(
      fake(async () => {
        throw new Error(
          'Failed to launch the browser process: No usable sandbox!',
        )
      }),
    )
    expect(await checkPdfRenderer()).toBe(false)
    expect(pdfHealth()).toMatchObject({ status: 'failing' })
    expect(pdfHealth().error).toMatch(/sandbox/)

    const res = await request(app).get('/api/v1/health').expect(200)
    expect(res.body).toMatchObject({ status: 'degraded', pdf: 'failing' })
    expect(JSON.stringify(res.body)).not.toContain('sandbox')
  })

  it("something that isn't a PDF counts as failing", async () => {
    await setRenderer(fake(async () => Buffer.from('<html>oops</html>')))
    expect(await checkPdfRenderer()).toBe(false)
  })

  it('a working renderer is ok, and a later successful render recovers it', async () => {
    await setRenderer(fake(async () => Buffer.from('%PDF-1.7 tiny')))
    expect(await checkPdfRenderer()).toBe(true)
    expect(pdfHealth().status).toBe('ok')
    const res = await request(app).get('/api/v1/health').expect(200)
    expect(res.body.pdf).toBe('ok')
  })
})
