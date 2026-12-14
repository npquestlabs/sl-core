import { Router } from 'express'
import { authenticate, expect } from '../middlewares/auth.middleware'
import {
  validateBody,
  validateParams,
  validateQuery,
} from '../middlewares/validator.middleware'
import {
  CreatePaymentSchema,
  GetPaymentsQuerySchema,
} from '../schemas/payment.schema'
import { IdParamSchema } from '../schemas/extras.schema'
import * as paymentController from '../controllers/payment.controller'

const router = Router()

router.use(authenticate)

router.post(
  '/',
  expect(['Staff']),
  validateBody(CreatePaymentSchema),
  paymentController.recordPayment,
)

router.get(
  '/',
  expect(['Staff', 'Tenant']),
  validateQuery(GetPaymentsQuerySchema),
  paymentController.listPayments,
)

router.get(
  '/:id',
  expect(['Staff', 'Tenant']),
  validateParams(IdParamSchema),
  paymentController.getPayment,
)

export default router
