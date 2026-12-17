import express from 'express'
import { authLimiter } from '../configs/limiter'
import { authenticate, me } from '../middlewares/auth.middleware'
import {
  transformTokenBody,
  validateBody,
} from '../middlewares/validator.middleware'
import * as authController from '../controllers/auth.controller'
import * as tenantController from '../controllers/tenant.controller'
import * as vendorController from '../controllers/vendor.controller'
import { AcceptInviteSchema } from '../schemas/tenant.schema'
import {
  LoginSchema,
  OAuthUserSchema,
  RegisterStageOneSchema,
  RegisterStageTwoSchema,
} from '../schemas/user.schema'
import {
  EmailSchema,
  TokenSchema,
  PasswordSchema,
} from '../schemas/extras.schema'

const router = express.Router()

// Every route here can be used to guess something (passwords, codes, tokens,
// which emails exist). /me is cheap and authenticated, so it's left out.
const guarded = [
  '/register',
  '/login',
  '/forgot-password',
  '/verifications',
  '/reset-password',
  '/google',
  '/tenant-invites',
]
router.use(guarded, authLimiter)

router.post(
  '/register/stage-one',
  validateBody(RegisterStageOneSchema),
  authController.registerStageOne,
)

router.post(
  '/register/stage-two',
  validateBody(RegisterStageTwoSchema),
  authController.registerStageTwo,
)

router.post(
  '/register/resend-verification',
  validateBody(RegisterStageOneSchema),
  authController.resendVerificationCode,
)

router.post('/login', validateBody(LoginSchema), authController.login)

router.post(
  '/forgot-password',
  validateBody(EmailSchema),
  authController.forgotPassword,
)

router.post(
  '/verifications/use',
  validateBody(TokenSchema),
  transformTokenBody(EmailSchema, 'email'),
  authController.loginWithEmail,
)

router.post(
  '/verifications/new',
  validateBody(EmailSchema),
  authController.sendVerificationLink,
)

router.post(
  '/reset-password',
  authenticate,
  validateBody(PasswordSchema),
  authController.updatePassword,
)

router.post('/google', validateBody(TokenSchema), authController.googleAuth)

router.post(
  '/google/register',
  validateBody(TokenSchema),
  transformTokenBody(OAuthUserSchema, 'oauth_completion'),
  authController.googleAuthCompleteRegistration,
)

// Tenant invited by a landlord sets their password (no login yet)
router.post(
  '/tenant-invites/accept',
  validateBody(AcceptInviteSchema),
  tenantController.acceptInvite,
)

// Vendor added by a landlord sets their password (no login yet)
router.post(
  '/vendor-invites/accept',
  validateBody(AcceptInviteSchema),
  vendorController.acceptInvite,
)

router.get('/me', me)

export default router
