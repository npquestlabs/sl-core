import express from 'express'
import { authLimiters } from '../configs/limiter'
import { authenticate, me } from '../middlewares/auth.middleware'
import {
  transformTokenBody,
  validateBody,
  validateParams,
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
  ChangePasswordSchema,
  EmailSchema,
  IdParamSchema,
  RefreshTokenSchema,
  TokenSchema,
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
  '/vendor-invites',
]
router.use(guarded, authLimiters)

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

// The link's token is checked and burned in the controller (single use)
router.post(
  '/verifications/use',
  validateBody(TokenSchema),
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
  validateBody(ChangePasswordSchema),
  authController.updatePassword,
)

// ---- Sessions ----
// Not behind authLimiters: every open app refreshes every 15 minutes, and a
// refresh token (256 random bits) can't be guessed anyway
router.post(
  '/refresh',
  validateBody(RefreshTokenSchema),
  authController.refresh,
)
router.post('/logout', validateBody(RefreshTokenSchema), authController.logout)
router.post('/logout-all', authenticate, authController.logoutAll)
router.get('/sessions', authenticate, authController.listSessions)
router.delete(
  '/sessions/:id',
  authenticate,
  validateParams(IdParamSchema),
  authController.revokeSession,
)
router.get('/activity', authenticate, authController.activity)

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
