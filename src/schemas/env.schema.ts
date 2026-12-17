import z from 'zod'

export default z.object({
  environment: z
    .enum(['development', 'production', 'local', 'test'])
    .default('development'),
  port: z.string().transform((value) => {
    const parsedValue = Number(value)
    if (isNaN(parsedValue) || parsedValue <= 0) {
      throw new Error('PORT must be a positive number')
    }
    return parsedValue
  }),
  databaseUrl: z.string({
    required_error: 'DATABASE URL is Mandatory',
  }),
  jwtSecret: z.string({
    required_error: 'JWT SECRET is Mandatory',
  }),
  googleClientId: z.string({
    required_error: 'GOOGLE CLIENT ID is Mandatory',
  }),
  googleClientSecret: z.string({
    required_error: 'GOOGLE CLIENT SECRET is Mandatory',
  }),
  appEmail: z.string(),
  appEmailPassword: z.string(),
  paystackSecretKey: z.string().optional(),
  // Paystack's processing fee (percent); tenants pay it on top of rent
  paystackFeePercent: z.coerce.number().min(0).max(10).default(1.95),
  paymentCallbackUrl: z.string().url().optional(),
  tenantAppUrl: z.string().url().default('http://localhost:3000'),
  // Where vendors sign in: their invite links point here
  vendorAppUrl: z.string().url().default('http://localhost:3000'),
  // Where this API is reachable from outside, printed on signed agreements as the
  // verification link. Trailing slash removed
  publicApiUrl: z
    .string()
    .url()
    .default('http://localhost:8000')
    .transform((u) => u.replace(/\/+$/, '')),
  // File storage: Cloudinary when all three are set, else local disk (not in production)
  cloudinaryCloudName: z.string().optional(),
  cloudinaryApiKey: z.string().optional(),
  cloudinaryApiSecret: z.string().optional(),
  uploadDir: z.string().default('./uploads'),
  // PDF rendering: a Gotenberg container when set (production), else Chrome in-process
  gotenbergUrl: z
    .string()
    .url()
    .optional()
    .transform((u) => u?.replace(/\/+$/, '')),
  // Set to "chromium" to allow in-process Chrome in production (needs Chrome installed)
  pdfRenderer: z.enum(['chromium']).optional(),
  // Background jobs run on every server unless switched off with "false"
  jobsEnabled: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  allowedOrigins: z.array(z.string(), {
    required_error: 'ALLOWED ORIGINS is Mandatory',
  }),
})
