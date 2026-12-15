import { Request, Response } from 'express'
import z from 'zod'
import * as tenantService from '../services/tenant.service'
import {
  AcceptInviteInput,
  AddTenantInput,
  UpdateMyTenantProfileInput,
} from '../schemas/tenant.schema'
import { PaginationSchema } from '../schemas/extras.schema'

export const addTenant = async (req: Request, res: Response) => {
  const result = await tenantService.addTenant(
    req.user!.staff!.id,
    req.body as AddTenantInput,
  )
  // 201 when a new tenant record was created, 200 when an existing person was added
  return res.status(result.created ? 201 : 200).json(result)
}

export const listTenants = async (req: Request, res: Response) => {
  const result = await tenantService.listTenants(
    req.user!.staff!.id,
    req.query as unknown as z.infer<typeof PaginationSchema>,
  )
  return res.status(200).json(result)
}

export const getTenant = async (req: Request, res: Response) => {
  const tenant = await tenantService.getTenantForStaff(
    req.user!.staff!.id,
    req.params.id,
  )
  return res.status(200).json(tenant)
}

export const resendInvite = async (req: Request, res: Response) => {
  const result = await tenantService.resendInvite(
    req.user!.staff!.id,
    req.params.id,
  )
  return res.status(200).json(result)
}

export const acceptInvite = async (req: Request, res: Response) => {
  const result = await tenantService.acceptInvite(req.body as AcceptInviteInput)
  return res.status(200).json(result)
}

export const updateMyProfile = async (req: Request, res: Response) => {
  const tenant = await tenantService.updateMyProfile(
    req.user!.tenant!.id,
    req.body as UpdateMyTenantProfileInput,
  )
  return res.status(200).json(tenant)
}
