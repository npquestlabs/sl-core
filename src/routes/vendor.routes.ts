import { Router } from 'express'
import { authenticate, expect } from '../middlewares/auth.middleware'
import {
  validateBody,
  validateParams,
  validateQuery,
} from '../middlewares/validator.middleware'
import {
  AddVendorSchema,
  ListVendorsQuerySchema,
  UpdateMyVendorProfileSchema,
} from '../schemas/vendor.schema'
import { IdParamSchema } from '../schemas/extras.schema'
import * as vendorController from '../controllers/vendor.controller'

const router = Router()
router.use(authenticate)

// The vendor's own details. Before the Staff gate below, which guards the rest
router.patch(
  '/me',
  expect(['Vendor']),
  validateBody(UpdateMyVendorProfileSchema),
  vendorController.updateMyProfile,
)

// A landlord's address book of vendors
router.use(expect(['Staff']))
router.post('/', validateBody(AddVendorSchema), vendorController.addVendor)
router.get(
  '/',
  validateQuery(ListVendorsQuerySchema),
  vendorController.listVendors,
)
router.get('/:id', validateParams(IdParamSchema), vendorController.getVendor)
router.delete(
  '/:id',
  validateParams(IdParamSchema),
  vendorController.removeVendor,
)
router.post(
  '/:id/invite',
  validateParams(IdParamSchema),
  vendorController.resendInvite,
)

export default router
