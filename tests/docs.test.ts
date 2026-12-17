import request from 'supertest'
import { app } from '../src/configs/server'
import routes from '../src/routes'
import { openApiDocument } from '../src/docs/openapi'
import { prisma } from '../src/configs/prisma'

type Layer = {
  route?: { path: string; methods: Record<string, boolean> }
  name: string
  regexp: RegExp
  handle: { stack?: Layer[] }
}

/** Turns the regexp Express 4 builds for router.use('/auth') back into '/auth'. */
const mountPath = (re: RegExp) =>
  re.source
    .replace(/^\^/, '')
    .replace(/\\\/\?\(\?=\\\/\|\$\)$/, '')
    .replace(/\\\//g, '/')

/** Every "METHOD /path" the app serves, with :params written as {params}. */
function appRoutes(stack: Layer[], base = ''): string[] {
  return stack.flatMap((layer) => {
    if (layer.route) {
      const path = (base + layer.route.path)
        .replace(/:(\w+)/g, '{$1}')
        .replace(/(.)\/$/, '$1')
      return Object.keys(layer.route.methods).map(
        (m) => `${m.toUpperCase()} ${path || '/'}`,
      )
    }
    if (layer.name === 'router' && layer.handle.stack) {
      return appRoutes(layer.handle.stack, base + mountPath(layer.regexp))
    }
    return []
  })
}

const documented = Object.entries(openApiDocument.paths ?? {}).flatMap(
  ([path, item]) =>
    Object.keys(item ?? {})
      .filter((k) => ['get', 'post', 'put', 'patch', 'delete'].includes(k))
      .map((m) => `${m.toUpperCase()} ${path}`),
)

afterAll(() => prisma.$disconnect())

describe('API docs', () => {
  // Routes on the API router, plus the few mounted on the app itself under
  // /api/v1 (like /health, which sits before the origin check)
  const appLevel = appRoutes(
    (app as unknown as { _router: { stack: Layer[] } })._router.stack.filter(
      (l) => l.route,
    ),
  )
    .filter((r) => r.includes(' /api/v1/') && !r.endsWith('/docs.json'))
    .map((r) => r.replace(' /api/v1/', ' /'))
  const served = [
    ...appRoutes((routes as unknown as { stack: Layer[] }).stack),
    ...appLevel,
  ]

  it('finds the routes (sanity check of the route walker)', () => {
    expect(served.length).toBeGreaterThan(50)
    expect(served).toContain('GET /leases/{leaseId}/balance')
    expect(served).toContain('GET /health')
  })

  it('documents every route the app serves', () => {
    const missing = served.filter((r) => !documented.includes(r))
    expect(missing).toEqual([]) // add these to src/docs/paths.ts
  })

  it('documents no route that does not exist', () => {
    const extra = documented.filter((r) => !served.includes(r))
    expect(extra).toEqual([]) // remove or fix these in src/docs/paths.ts
  })

  it('every operation says who can call it and has a success response', () => {
    for (const [path, item] of Object.entries(openApiDocument.paths ?? {})) {
      for (const [method, operation] of Object.entries(item ?? {})) {
        const o = operation as {
          description?: string
          responses: Record<string, unknown>
        }
        const label = `${method.toUpperCase()} ${path}`
        expect([label, o.description]).toEqual([
          label,
          expect.stringMatching(/^\*\*Who:\*\*/),
        ])
        expect([
          label,
          Object.keys(o.responses).some((c) => c.startsWith('2')),
        ]).toEqual([label, true])
      }
    }
  })

  it('serves the spec as JSON and the UI as HTML', async () => {
    const spec = await request(app).get('/api/v1/docs.json').expect(200)
    expect(spec.body.openapi).toBe('3.1.0')
    expect(spec.body.servers).toEqual([{ url: '/api/v1' }])
    expect(Object.keys(spec.body.paths).length).toBeGreaterThan(40)

    const ui = await request(app).get('/api/v1/docs/').expect(200)
    expect(ui.text).toContain('swagger-ui')
  })
})
