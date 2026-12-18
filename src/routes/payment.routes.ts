import { Router } from 'express'
import { authenticate, expect } from '../middlewares/auth.middleware'
import {
  validateBody,
  validateParams,
  validateQuery,
} from '../middlewares/validator.middleware'
import {
  CancelPaymentSchema,
  CheckoutSchema,
  CreatePaymentSchema,
  GetPaymentsQuerySchema,
  ReferenceParamSchema,
} from '../schemas/payment.schema'
import { IdParamSchema } from '../schemas/extras.schema'
import * as paymentController from '../controllers/payment.controller'
import * as documentController from '../controllers/document.controller'

const router = Router()

// Public: called by Paystack's servers, verified by HMAC signature
router.post('/webhooks/paystack', paymentController.paystackWebhook)

router.use(authenticate)

router.post(
  '/checkout',
  expect(['Tenant']),
  validateBody(CheckoutSchema),
  paymentController.startCheckout,
)

router.get(
  '/verify/:reference',
  expect(['Staff', 'Tenant']),
  validateParams(ReferenceParamSchema),
  paymentController.verifyPayment,
)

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

// Takes back a payment recorded by mistake; it stays on record
router.post(
  '/:id/cancel',
  expect(['Staff']),
  validateParams(IdParamSchema),
  validateBody(CancelPaymentSchema),
  paymentController.cancelPayment,
)

// PDF receipt, for completed payments only
router.get(
  '/:id/receipt',
  expect(['Staff', 'Tenant']),
  validateParams(IdParamSchema),
  documentController.paymentReceipt,
)

export default router
