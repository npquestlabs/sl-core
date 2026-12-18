import { createDocument } from 'zod-openapi'
import { paths } from './paths'
import { responseComponents } from './schemas'

const description = `
The Smart Landlord API.

**Authentication.** Log in (or sign up) to get \`tokens.access\`, then send
\`Authorization: Bearer <token>\`. Click **Authorize** above to try routes here.

**Roles.** An account is Staff (landlord or property manager), Tenant or Vendor.
Each route says who may call it.

**Errors.** Every error is \`{ "error": "message" }\` with a meaningful status.
404 also means "exists but isn't yours": the API doesn't reveal other people's records.

**Money** is always a decimal string (\`"1500.00"\`), never a float.

**Dev-only fields.** Outside production, responses include \`otp\`, \`emailToken\`
and \`inviteToken\` so flows can be finished without an inbox.
`.trim()

export const openApiDocument = createDocument(
  {
    openapi: '3.1.0',
    info: { title: 'Smart Landlord API', version: '1.0.0', description },
    // Relative, so "Try it out" calls whichever host is serving the docs
    servers: [{ url: '/api/v1' }],
    security: [{ bearerAuth: [] }],
    tags: [
      {
        name: 'Auth',
        description:
          'Sign-up, login, passwords, invites. Rate limited per 15 min: 20 requests per email and IP, 100 per IP',
      },
      { name: 'Users' },
      { name: 'Staff' },
      {
        name: 'Complexes',
        description: 'Buildings or estates a landlord manages',
      },
      { name: 'Units', description: 'Rentable spaces within a complex' },
      { name: 'Tenants', description: "A landlord's address book of tenants" },
      { name: 'Leases' },
      {
        name: 'Signing',
        description:
          'Draft lease, then agreement version sent, tenant signs, landlord countersigns, then signed PDF stored and lease ACTIVE. Signing uses a typed name plus a one-time code emailed for that version only.',
      },
      {
        name: 'Documents',
        description:
          'Generated PDFs (agreement, rent card) and files attached to leases',
      },
      {
        name: 'Rent',
        description:
          'Schedules, balances and arrears, derived from leases and payments',
      },
      {
        name: 'Payments',
        description: 'Offline records and online checkout via Paystack',
      },
      {
        name: 'Payouts',
        description: "Where a landlord's online rent is paid out",
      },
      { name: 'Maintenance' },
      {
        name: 'Vendors',
        description: "A landlord's address book of the vendors they use",
      },
      {
        name: 'Notifications',
        description: 'In-app inbox; the same messages go out by email',
      },
      { name: 'Health' },
    ],
    paths,
    components: {
      schemas: responseComponents,
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      },
    },
  },
  // Request dates arrive as JSON strings and are coerced by the validators
  {
    override: (ctx) => {
      if (ctx.zodSchema._zod.def.type === 'date') {
        ctx.jsonSchema.type = 'string'
        ctx.jsonSchema.format = 'date-time'
      }
    },
  },
)
