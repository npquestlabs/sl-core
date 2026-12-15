import { Request, Response } from 'express'
import * as agreementService from '../services/agreement.service'
import { SignAgreementInput } from '../schemas/agreement.schema'

export const send = async (req: Request, res: Response) =>
  res
    .status(201)
    .json(await agreementService.sendForSigning(req.user!, req.params.leaseId))

export const list = async (req: Request, res: Response) =>
  res.json(await agreementService.listAgreements(req.user!, req.params.leaseId))

export const requestCode = async (req: Request, res: Response) =>
  res.json(
    await agreementService.requestSigningCode(req.user!, req.params.leaseId),
  )

export const sign = async (req: Request, res: Response) =>
  res.json(
    await agreementService.signAgreement(
      req.user!,
      req.params.leaseId,
      req.body as SignAgreementInput,
      // req.ip is the client's address: 'trust proxy' is set in production
      { ip: req.ip, userAgent: req.get('user-agent') },
    ),
  )

export const requestChanges = async (req: Request, res: Response) =>
  res.json(
    await agreementService.requestChanges(
      req.user!,
      req.params.leaseId,
      (req.body as { message: string }).message,
    ),
  )

export const activateOnPaper = async (req: Request, res: Response) =>
  res.json(
    await agreementService.activateSignedOnPaper(req.user!, req.params.leaseId),
  )

export const verify = async (req: Request, res: Response) =>
  res.json(await agreementService.verify(req.params.code))
