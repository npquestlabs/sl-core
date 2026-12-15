import { Router } from 'express'
import { validateParams } from '../middlewares/validator.middleware'
import { VerificationCodeParamSchema } from '../schemas/agreement.schema'
import { createLimiter } from '../configs/limiter'
import * as agreementController from '../controllers/agreement.controller'

const router = Router()

// Public, no login: whoever holds a printed copy can check it. Rate limited so
// codes can't be guessed by brute force
router.get(
  '/:code',
  createLimiter(30),
  validateParams(VerificationCodeParamSchema),
  agreementController.verify,
)

export default router
