import { Request, Response } from 'express'
import * as leaseService from '../services/lease.service'
import * as rentService from '../services/rent.service'
import {
  CreateLeaseInput,
  MyLeasesQuery,
  RenewLeaseInput,
  UpdateLeaseInput,
} from '../schemas/lease.schema'

/**
 * Handles the creation of a new lease.
 * Requires the user to be an authenticated staff member.
 */
export const createLease = async (req: Request, res: Response) => {
  const user = req.user
  if (!user?.staff) {
    return res
      .status(403)
      .json({ error: 'Permission denied: Staff access required' })
  }

  const input = req.body as CreateLeaseInput
  const lease = await leaseService.createLease(user.staff.id, input)

  return res.status(201).json(lease)
}

/**
 * Handles the renewal of an existing lease.
 * Requires the user to be an authenticated staff member with access to the lease's complex.
 */
/** Edits a draft lease's terms (staff only; 409 once it is no longer a draft) */
export const updateLease = async (req: Request, res: Response) => {
  const lease = await leaseService.updateDraftLease(
    req.params.leaseId,
    req.user!.staff!.id,
    req.body as UpdateLeaseInput,
  )
  return res.status(200).json(lease)
}

export const renewLease = async (req: Request, res: Response) => {
  const user = req.user
  if (!user?.staff) {
    return res
      .status(403)
      .json({ error: 'Permission denied: Staff access required' })
  }

  const { leaseId } = req.params
  const input = req.body as RenewLeaseInput

  const renewedLease = await leaseService.renewLease(
    leaseId,
    user.staff.id,
    input,
  )

  return res.status(200).json(renewedLease)
}

/**
 * Lists all leases for the complexes managed by the authenticated staff member.
 */
export const listStaffLeases = async (req: Request, res: Response) => {
  const user = req.user
  if (!user?.staff) {
    return res
      .status(403)
      .json({ error: 'Permission denied: Staff access required' })
  }

  const leases = await leaseService.listLeasesForStaff(user.staff.id)

  return res.status(200).json(leases)
}

/**
 * Retrieves the details of a single lease.
 * Accessible by the staff member who manages the lease or the tenant of the lease.
 */
export const getLease = async (req: Request, res: Response) => {
  const user = req.user
  if (!user || (!user.staff && !user.tenant)) {
    return res.status(403).json({ error: 'Permission denied' })
  }

  const { leaseId } = req.params

  // Staff assigned to the lease's complex, or the lease's tenant, may view it
  const lease = await leaseService.getLeaseDetails(
    leaseId,
    leaseService.leaseAccessScope(user),
  )

  return res.status(200).json(lease)
}

/**
 * Handles the termination of an active lease.
 * Requires the user to be an authenticated staff member with access to the lease's complex.
 */
export const terminateLease = async (req: Request, res: Response) => {
  const user = req.user
  if (!user?.staff) {
    return res
      .status(403)
      .json({ error: 'Permission denied: Staff access required' })
  }

  const { leaseId } = req.params
  const terminatedLease = await leaseService.terminateLease(
    leaseId,
    user.staff.id,
  )

  return res.status(200).json(terminatedLease)
}

/** Rent schedule and balance for one lease (managing staff or the lease's tenant). */
export const getLeaseBalance = async (req: Request, res: Response) => {
  const balance = await rentService.getLeaseBalance(
    req.user!,
    req.params.leaseId,
  )
  return res.status(200).json(balance)
}

/** Active leases with overdue rent in the landlord's complexes, worst first. */
export const listArrears = async (req: Request, res: Response) => {
  const arrears = await rentService.listArrears(req.user!.staff!.id)
  return res.status(200).json(arrears)
}

/** The logged-in tenant's own leases, current first, with rent due. */
export const listMyLeases = async (req: Request, res: Response) => {
  const leases = await leaseService.listLeasesForTenant(
    req.user!.tenant!.id,
    req.query as MyLeasesQuery,
  )
  return res.status(200).json(leases)
}
