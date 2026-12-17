import { Router } from 'express'
import { authenticate } from '../middlewares/auth.middleware'
import {
  validateParams,
  validateQuery,
} from '../middlewares/validator.middleware'
import { IdParamSchema } from '../schemas/extras.schema'
import { NotificationsQuerySchema } from '../schemas/notification.schema'
import * as notificationController from '../controllers/notification.controller'

// Everyone signed in has an inbox: landlords, tenants and vendors alike
const router = Router()
router.use(authenticate)

router.get(
  '/',
  validateQuery(NotificationsQuerySchema),
  notificationController.listMine,
)
router.post('/read-all', notificationController.markAllRead)
router.post(
  '/:id/read',
  validateParams(IdParamSchema),
  notificationController.markRead,
)

export default router
