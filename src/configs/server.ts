import express from 'express'
import 'express-async-errors'
import helmet from 'helmet'
import compression from 'compression'
import cors from 'cors'
import dnsPrefetchControl from 'dns-prefetch-control'
import hpp from 'hpp'
import bodyParser from 'body-parser'
import morgan from 'morgan'

import config from './environment'
import limiterConfig from './limiter'
import errorHandler from '../middlewares/error.middleware'

import routes from '../routes'
import envConfig from './environment'
import { bouncer } from '../middlewares'
import { requestContext } from './request-context'
import { health } from '../controllers/health.controller'
import swaggerUi from 'swagger-ui-express'
import { openApiDocument } from '../docs/openapi'

const app = express()

// Helmet middleware
app.use(helmet())

// Compression middleware
app.use(compression())

// API docs: interactive UI, plus the raw OpenAPI spec for generating clients
app.get('/api/v1/docs.json', (_req, res) => res.json(openApiDocument))
app.use(
  '/api/v1/docs',
  swaggerUi.serve,
  swaggerUi.setup(openApiDocument, {
    swaggerOptions: { persistAuthorization: true },
  }),
)

// Add CORS headers
app.use(
  cors({
    origin: envConfig.allowedOrigins,
    methods: ['OPTIONS', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-client'],
  }),
)

// Before the bouncer: the host's health check sends no Origin or x-client
app.get('/api/v1/health', health)

// Bounce non-allowed requests
if (envConfig.isProduction) app.use(bouncer)

// Rate limiting middleware
// Render's load balancer sits one proxy in front of us: trust exactly that hop
// so req.ip is the client's address, not the proxy's (otherwise every user
// would share one rate-limit bucket). Never trust more hops than exist: Render
// appends to X-Forwarded-For rather than replacing it, so anything further left
// was written by the client and can be forged. Check after deploying: the IP
// GET /auth/activity shows for your login should be your own.
if (envConfig.isProduction) app.set('trust proxy', 1)

// IP, browser and user of the current request, for the audit log
app.use(requestContext)

app.use(limiterConfig)

// Set X-DNS-Prefetch-Control: off
app.use(dnsPrefetchControl())

// Body parser middleware
// Parse JSON bodies, keeping the raw bytes for webhook signature checks
app.use(
  bodyParser.json({
    verify: (req, _res, buf) => {
      ;(req as express.Request).rawBody = buf
    },
  }),
)
app.use(bodyParser.urlencoded({ extended: true })) // Parse URL-encoded request bodies

// HTTP Parameter Pollution Protection middleware
app.use(hpp())

// Morgan middleware for logging
app.use(morgan('combined'))

// Use routes
app.use('/api/v1', routes)

// Error handling middleware
app.use(errorHandler)

const port = config.port

export { app, port }
