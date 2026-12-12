import { Router } from 'express'
import { authenticate, expect } from '../middlewares/auth.middleware'
import { validateBody } from '../middlewares/validator.middleware'
import { CreateLeaseSchema, RenewLeaseSchema } from '../schemas/lease.schema'
import * as leaseController from '../controllers/lease.controller'

const router = Router()

router.use(authenticate)

router.post(
  '/',
  expect(['Staff']),
  validateBody(CreateLeaseSchema),
  leaseController.createLease,
)

router.get('/', expect(['Staff']), leaseController.listStaffLeases)

router.get('/:leaseId', expect(['Staff', 'Tenant']), leaseController.getLease)

router.post(
  '/:leaseId/renew',
  expect(['Staff']),
  validateBody(RenewLeaseSchema),
  leaseController.renewLease,
)

router.put(
  '/:leaseId/terminate',
  expect(['Staff']),
  leaseController.terminateLease,
)

export default router
