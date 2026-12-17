import { Router } from 'express'
import { authenticate, expect } from '../middlewares/auth.middleware'
import * as maintenanceRequestsController from '../controllers/maintenance.controller'
import {
  validateBody,
  validateParams,
  validateQuery,
} from '../middlewares/validator.middleware'
import { AssignVendorSchema } from '../schemas/vendor.schema'
import { IdParamSchema, PaginationSchema } from '../schemas/extras.schema'
import {
  CreateMaintenanceRequestSchema,
  UpdateMaintenanceRequestSchema,
} from '../schemas/maintenance.schema'

const router = Router()
router.use(authenticate)

// Maintenance Request Routes
router.post(
  '/units/:unitId',
  validateBody(CreateMaintenanceRequestSchema),
  maintenanceRequestsController.createMaintenanceRequest,
)
router.get(
  '/',
  validateQuery(PaginationSchema),
  maintenanceRequestsController.getMaintenanceRequests,
)
router.put(
  '/:id',
  validateBody(UpdateMaintenanceRequestSchema),
  maintenanceRequestsController.updateMaintenanceRequest,
)
router.get(
  '/units/:unitId',
  validateQuery(PaginationSchema),
  maintenanceRequestsController.getMaintenanceRequestsOfUnit,
)
router.get(
  '/complexes/:complexId',
  validateQuery(PaginationSchema),
  maintenanceRequestsController.getMaintenanceRequestsOfComplex,
)

// Landlords hand a request to a vendor from their own list, or take it back
router.post(
  '/:id/assign',
  expect(['Staff']),
  validateParams(IdParamSchema),
  validateBody(AssignVendorSchema),
  maintenanceRequestsController.assignVendor,
)
router.delete(
  '/:id/assign',
  expect(['Staff']),
  validateParams(IdParamSchema),
  maintenanceRequestsController.unassignVendor,
)

// Vendor-specific Routes
router.get(
  '/assigned',
  expect(['Vendor']),
  validateQuery(PaginationSchema),
  maintenanceRequestsController.listMyJobs,
)
router.post(
  '/:id/vendor-response',
  maintenanceRequestsController.submitVendorResponse,
)
router.post(
  '/:id/complete',
  maintenanceRequestsController.completeMaintenanceRequest,
)

export default router
