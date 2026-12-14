import { Router } from 'express'
import { authenticate, expect } from '../middlewares/auth.middleware'
import { validateBody, validateQuery } from '../middlewares/validator.middleware'
import { BankListQuerySchema, SetPayoutAccountSchema } from '../schemas/payout.schema'
import * as payoutController from '../controllers/payout.controller'

const router = Router()

router.use(authenticate)
router.use(expect(['Staff']))

// Banks or MoMo providers a landlord can be paid into
router.get('/banks', validateQuery(BankListQuerySchema), payoutController.listBanks)

router.get('/account', payoutController.getPayoutAccount)

router.put(
  '/account',
  validateBody(SetPayoutAccountSchema),
  payoutController.setPayoutAccount,
)

export default router
