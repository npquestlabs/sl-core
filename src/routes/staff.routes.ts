import express from 'express'
import { authenticate, expect } from '../middlewares/auth.middleware'
import * as staffController from '../controllers/staff.controller'
import { validateBody } from '../middlewares/validator.middleware'
import { UpdateStaffSchema } from '../schemas/user.schema'
import { singleFile } from '../middlewares/upload.middleware'

const router = express.Router()
router.use(authenticate)
router.use(expect(['Staff']))

router.patch(
  '/me',
  validateBody(UpdateStaffSchema),
  staffController.updateStaff,
)

router.get('/me', staffController.getCurrentUser)

// The letterhead logo printed on this landlord's documents
router.put('/me/logo', singleFile, staffController.uploadLogo)
router.get('/me/logo', staffController.getLogo)
router.delete('/me/logo', staffController.removeLogo)

router.get('/summary', staffController.getStaffSummary)

export default router
