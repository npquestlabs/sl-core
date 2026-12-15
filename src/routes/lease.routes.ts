import { Router } from 'express'
import { authenticate, expect } from '../middlewares/auth.middleware'
import {
  validateBody,
  validateParams,
  validateQuery,
} from '../middlewares/validator.middleware'
import {
  CreateLeaseSchema,
  LeaseDocumentParamSchema,
  LeaseIdParamSchema,
  MyLeasesQuerySchema,
  RenewLeaseSchema,
  UpdateLeaseSchema,
  UploadLeaseDocumentSchema,
} from '../schemas/lease.schema'
import * as agreementController from '../controllers/agreement.controller'
import {
  RequestChangesSchema,
  SignAgreementSchema,
} from '../schemas/agreement.schema'
import * as leaseController from '../controllers/lease.controller'
import * as documentController from '../controllers/document.controller'
import { singleFile } from '../middlewares/upload.middleware'

const router = Router()

const LeaseIdParam = validateParams(LeaseIdParamSchema)
const DocumentParam = validateParams(LeaseDocumentParamSchema)
const StaffOrTenant = expect(['Staff', 'Tenant'])

router.use(authenticate)

router.post(
  '/',
  expect(['Staff']),
  validateBody(CreateLeaseSchema),
  leaseController.createLease,
)

router.get('/', expect(['Staff']), leaseController.listStaffLeases)

// '/arrears' and '/mine' must come before '/:leaseId', or they'd be read as ids
router.get(
  '/mine',
  expect(['Tenant']),
  validateQuery(MyLeasesQuerySchema),
  leaseController.listMyLeases,
)
router.get('/arrears', expect(['Staff']), leaseController.listArrears)

router.get(
  '/:leaseId',
  expect(['Staff', 'Tenant']),
  LeaseIdParam,
  leaseController.getLease,
)

router.patch(
  '/:leaseId',
  expect(['Staff']),
  LeaseIdParam,
  validateBody(UpdateLeaseSchema),
  leaseController.updateLease,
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

// ---- Signing the agreement -----------------------------------------------------

router.post(
  '/:leaseId/agreement/send',
  expect(['Staff']),
  LeaseIdParam,
  agreementController.send,
)
router.get(
  '/:leaseId/agreements',
  StaffOrTenant,
  LeaseIdParam,
  agreementController.list,
)
router.post(
  '/:leaseId/agreement/code',
  StaffOrTenant,
  LeaseIdParam,
  agreementController.requestCode,
)
router.post(
  '/:leaseId/agreement/sign',
  StaffOrTenant,
  LeaseIdParam,
  validateBody(SignAgreementSchema),
  agreementController.sign,
)
router.post(
  '/:leaseId/agreement/request-changes',
  expect(['Tenant']),
  LeaseIdParam,
  validateBody(RequestChangesSchema),
  agreementController.requestChanges,
)
router.post(
  '/:leaseId/activate',
  expect(['Staff']),
  LeaseIdParam,
  agreementController.activateOnPaper,
)

// ---- Documents: generated PDFs and uploaded files ----------------------------

router.get(
  '/:leaseId/agreement',
  StaffOrTenant,
  LeaseIdParam,
  documentController.leaseAgreement,
)
router.get(
  '/:leaseId/rent-card',
  StaffOrTenant,
  LeaseIdParam,
  documentController.rentCard,
)

router.get(
  '/:leaseId/documents',
  StaffOrTenant,
  LeaseIdParam,
  documentController.listLeaseDocuments,
)
// Auth runs before the body is read, so strangers can't make us buffer 10 MB
router.post(
  '/:leaseId/documents',
  StaffOrTenant,
  LeaseIdParam,
  singleFile,
  validateBody(UploadLeaseDocumentSchema),
  documentController.uploadLeaseDocument,
)
router.get(
  '/:leaseId/documents/:documentId/file',
  StaffOrTenant,
  DocumentParam,
  documentController.downloadLeaseDocument,
)
router.delete(
  '/:leaseId/documents/:documentId',
  StaffOrTenant,
  DocumentParam,
  documentController.removeLeaseDocument,
)

export default router
