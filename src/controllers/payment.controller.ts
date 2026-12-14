import { Request, Response } from 'express'
import * as paymentService from '../services/payment.service'
import { CreatePaymentInput, GetPaymentsQuery } from '../schemas/payment.schema'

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
