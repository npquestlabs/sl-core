import { Router } from 'express'
import { authenticate, expect } from '../middlewares/auth.middleware'
import * as maintenanceRequestsController from '../controllers/maintenance.controller'
import {
  validateBody,
  validateParams,
  validateQuery,
} from '../middlewares/validator.middleware'
import { AssignVendorSchema } from '../schemas/vendor.schema'
import { singleImage } from '../middlewares/upload.middleware'
import * as photoController from '../controllers/maintenance-photo.controller'
import { IdParamSchema, PaginationSchema } from '../schemas/extras.schema'
import {
  CreateMaintenanceRequestSchema,
  ListMaintenanceQuerySchema,
  PhotoParamSchema,
  PhotoQuerySchema,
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
  validateQuery(ListMaintenanceQuerySchema),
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

// Photos: the reporter, the complex's landlords and the assigned vendor
router.post(
  '/:id/photos',
  validateParams(IdParamSchema),
  singleImage,
  photoController.addPhoto,
)
router.get(
  '/:id/photos',
  validateParams(IdParamSchema),
  photoController.listPhotos,
)
router.get(
  '/:id/photos/:photoId',
  validateParams(PhotoParamSchema),
  validateQuery(PhotoQuerySchema),
  photoController.getPhoto,
)
router.delete(
  '/:id/photos/:photoId',
  validateParams(PhotoParamSchema),
  photoController.removePhoto,
)

// A tenant follows the problems they reported
router.get(
  '/mine',
  expect(['Tenant']),
  validateQuery(ListMaintenanceQuerySchema),
  maintenanceRequestsController.listMyReports,
)
router.get(
  '/mine/:id',
  expect(['Tenant']),
  validateParams(IdParamSchema),
  maintenanceRequestsController.getMyReport,
)

// Vendor-specific Routes
router.get(
  '/assigned',
  expect(['Vendor']),
  validateQuery(ListMaintenanceQuerySchema),
  maintenanceRequestsController.listMyJobs,
)
router.get(
  '/assigned/:id',
  expect(['Vendor']),
  validateParams(IdParamSchema),
  maintenanceRequestsController.getMyJob,
)
router.post(
  '/:id/vendor-response',
  maintenanceRequestsController.submitVendorResponse,
)
router.post(
  '/:id/complete',
  maintenanceRequestsController.completeMaintenanceRequest,
)

// Last: "/assigned" and "/mine" above must not be read as an id
router.get(
  '/:id',
  expect(['Staff']),
  validateParams(IdParamSchema),
  maintenanceRequestsController.getMaintenanceRequest,
)

export default router
