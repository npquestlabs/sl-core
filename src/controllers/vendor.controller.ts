import { Request, Response } from 'express'
import z from 'zod'
import * as vendorService from '../services/vendor.service'
import {
  AddVendorInput,
  UpdateMyVendorProfileInput,
} from '../schemas/vendor.schema'
import { AcceptInviteInput } from '../schemas/tenant.schema'
import { PaginationSchema } from '../schemas/extras.schema'

export const addVendor = async (req: Request, res: Response) => {
  const result = await vendorService.addVendor(
    req.user!.staff!.id,
    req.body as AddVendorInput,
  )
  res.status(result.created ? 201 : 200).json(result)
}

export const listVendors = async (req: Request, res: Response) =>
  res.json(
    await vendorService.listVendors(
      req.user!.staff!.id,
      req.query as unknown as z.infer<typeof PaginationSchema>,
    ),
  )

export const getVendor = async (req: Request, res: Response) =>
  res.json(
    await vendorService.getVendorForStaff(req.user!.staff!.id, req.params.id),
  )

export const removeVendor = async (req: Request, res: Response) =>
  res.json(await vendorService.removeVendor(req.user!.staff!.id, req.params.id))

export const resendInvite = async (req: Request, res: Response) =>
  res.json(await vendorService.resendInvite(req.user!.staff!.id, req.params.id))

export const updateMyProfile = async (req: Request, res: Response) =>
  res.json(
    await vendorService.updateMyProfile(
      req.user!.vendor!.id,
      req.body as UpdateMyVendorProfileInput,
    ),
  )

export const acceptInvite = async (req: Request, res: Response) =>
  res.json(await vendorService.acceptInvite(req.body as AcceptInviteInput))
