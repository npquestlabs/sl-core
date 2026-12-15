import { Router } from 'express'
import { authenticate, expect } from '../middlewares/auth.middleware'
import {
  validateBody,
  validateParams,
  validateQuery,
} from '../middlewares/validator.middleware'
import {
  AddTenantSchema,
  ListTenantsQuerySchema,
  UpdateMyTenantProfileSchema,
} from '../schemas/tenant.schema'
import { IdParamSchema } from '../schemas/extras.schema'
import * as tenantController from '../controllers/tenant.controller'

const router = Router()

router.use(authenticate)

// The tenant's own details. Before the Staff gate below, which guards the rest
router.patch(
  '/me',
  expect(['Tenant']),
  validateBody(UpdateMyTenantProfileSchema),
  tenantController.updateMyProfile,
)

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
