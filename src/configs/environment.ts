import dotenv from 'dotenv'
import envSchema from '../schemas/env.schema'

dotenv.config()

const variables = envSchema.parse({
  environment: process.env.NODE_ENV,
  port: process.env.PORT,
  databaseUrl: process.env.DATABASE_URL,
  jwtSecret: process.env.JWT_SECRET,
  googleClientId: process.env.GOOGLE_CLIENT_ID,
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
  appEmail: process.env.APP_EMAIL,
  appEmailPassword: process.env.APP_EMAIL_PASS,
  paystackSecretKey: process.env.PAYSTACK_SECRET_KEY || undefined,
  paystackFeePercent: process.env.PAYSTACK_FEE_PERCENT || undefined,
  paymentCallbackUrl: process.env.PAYMENT_CALLBACK_URL || undefined,
  staffAppUrl: process.env.STAFF_APP_URL || undefined,
  tenantAppUrl: process.env.TENANT_APP_URL || undefined,
  vendorAppUrl: process.env.VENDOR_APP_URL || undefined,
  publicApiUrl: process.env.PUBLIC_API_URL || undefined,
  cloudinaryCloudName: process.env.CLOUDINARY_CLOUD_NAME || undefined,
  cloudinaryApiKey: process.env.CLOUDINARY_API_KEY || undefined,
  cloudinaryApiSecret: process.env.CLOUDINARY_API_SECRET || undefined,
  uploadDir: process.env.UPLOAD_DIR || undefined,
  gotenbergUrl: process.env.GOTENBERG_URL || undefined,
  pdfRenderer: process.env.PDF_RENDERER || undefined,
  jobsEnabled: process.env.JOBS_ENABLED || undefined,
  allowedOrigins: process.env.ALLOWED_ORIGINS?.split(',') || [],
})

const envConfig = {
  ...variables,
  appName: 'Smart Landlord',
  isProduction: variables.environment == 'production',
  clients: {
    staff: 'staff',
    tenant: 'tenant',
    vendor: 'vendor',
  },
}

export default envConfig
