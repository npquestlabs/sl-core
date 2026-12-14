import { Router } from 'express'
import { authenticate, expect } from '../middlewares/auth.middleware'
import {
  validateBody,
  validateParams,
} from '../middlewares/validator.middleware'
import { z } from 'zod'
import { CreateLeaseSchema, RenewLeaseSchema } from '../schemas/lease.schema'
import * as leaseController from '../controllers/lease.controller'

const router = Router()

const LeaseIdParam = validateParams(
  z.object({ leaseId: z.string().uuid('Invalid lease ID format') }),
)

router.use(authenticate)

router.post(
  '/',
  expect(['Staff']),
  validateBody(CreateLeaseSchema),
  leaseController.createLease,
)

router.get('/', expect(['Staff']), leaseController.listStaffLeases)

// Must come before '/:leaseId' so 'arrears' isn't read as a lease id
router.get('/arrears', expect(['Staff']), leaseController.listArrears)

router.get(
  '/:leaseId',
  expect(['Staff', 'Tenant']),
  LeaseIdParam,
  leaseController.getLease,
)

router.get(
  '/:leaseId/balance',
  expect(['Staff', 'Tenant']),
  LeaseIdParam,
  leaseController.getLeaseBalance,
)

router.post(
  '/:leaseId/renew',
  expect(['Staff']),
  LeaseIdParam,
  validateBody(RenewLeaseSchema),
  leaseController.renewLease,
)

router.put(
  '/:leaseId/terminate',
  expect(['Staff']),
  LeaseIdParam,
  leaseController.terminateLease,
)

export default router
