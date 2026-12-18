import { Request, Response } from 'express'
import * as paymentService from '../services/payment.service'
import {
  CancelPaymentInput,
  CheckoutInput,
  CreatePaymentInput,
  GetPaymentsQuery,
} from '../schemas/payment.schema'
import {
  isValidWebhookSignature,
  PaystackWebhookEvent,
} from '../services/paystack.service'
import { logger } from '../configs/logger'

export const recordPayment = async (req: Request, res: Response) => {
  const staff = req.user!.staff!
  const { payment, created } = await paymentService.recordPayment(
    staff.id,
    req.body as CreatePaymentInput,
  )
  // 201 for a new payment, 200 when an identical request is replayed
  return res.status(created ? 201 : 200).json(payment)
}

export const listPayments = async (req: Request, res: Response) => {
  const result = await paymentService.listPayments(
    req.user!,
    req.query as unknown as GetPaymentsQuery,
  )
  return res.status(200).json(result)
}

export const getPayment = async (req: Request, res: Response) => {
  const payment = await paymentService.getPayment(req.user!, req.params.id)
  return res.status(200).json(payment)
}

export const cancelPayment = async (req: Request, res: Response) => {
  const { reason } = req.body as CancelPaymentInput
  const payment = await paymentService.cancelPayment(
    req.user!,
    req.params.id,
    reason,
  )
  return res.status(200).json(payment)
}

export const startCheckout = async (req: Request, res: Response) => {
  const checkout = await paymentService.startCheckout(
    req.user!,
    req.body as CheckoutInput,
  )
  return res.status(201).json(checkout)
}

export const verifyPayment = async (req: Request, res: Response) => {
  const payment = await paymentService.verifyPayment(
    req.user!,
    req.params.reference,
  )
  return res.status(200).json(payment)
}

/**
 * Paystack -> us. Unauthenticated by design: trust comes from the signature.
 * 200 tells Paystack to stop retrying; any thrown error becomes a 500 and
 * Paystack retries later, which is safe because reconcile() is idempotent.
 */
export const paystackWebhook = async (req: Request, res: Response) => {
  const signature = req.get('x-paystack-signature')
  if (!isValidWebhookSignature(req.rawBody, signature)) {
    logger.warn('Rejected Paystack webhook with invalid signature')
    return res.status(401).json({ error: 'Invalid signature' })
  }
  await paymentService.handlePaystackWebhook(req.body as PaystackWebhookEvent)
  return res.status(200).json({ received: true })
}
