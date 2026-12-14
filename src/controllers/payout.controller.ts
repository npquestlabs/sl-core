import { Request, Response } from 'express'
import * as payoutService from '../services/payout.service'
import { SetPayoutAccountInput } from '../schemas/payout.schema'

export const listBanks = async (req: Request, res: Response) => {
  const { type } = req.query as { type: 'bank' | 'mobile_money' }
  return res.status(200).json(await payoutService.listBanks(type))
}

export const getPayoutAccount = async (req: Request, res: Response) => {
  return res.status(200).json(await payoutService.getPayoutAccount(req.user!.staff!.id))
}

export const setPayoutAccount = async (req: Request, res: Response) => {
  const { created, account } = await payoutService.setPayoutAccount(
    req.user!,
    req.body as SetPayoutAccountInput,
  )
  return res.status(created ? 201 : 200).json(account)
}
