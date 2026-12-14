import { Router } from 'express'
import { authenticate, expect } from '../middlewares/auth.middleware'
import {
  validateBody,
  validateParams,
  validateQuery,
} from '../middlewares/validator.middleware'
import { AddTenantSchema, ListTenantsQuerySchema } from '../schemas/tenant.schema'
import { IdParamSchema } from '../schemas/extras.schema'
import * as tenantController from '../controllers/tenant.controller'

const router = Router()

router.use(authenticate)
router.use(expect(['Staff']))

router.post('/', validateBody(AddTenantSchema), tenantController.addTenant)

router.get(
  '/',
  validateQuery(ListTenantsQuerySchema),
  tenantController.listTenants,
)

router.get('/:id', validateParams(IdParamSchema), tenantController.getTenant)

router.post(
  '/:id/invite',
  validateParams(IdParamSchema),
  tenantController.resendInvite,
)

export default router
