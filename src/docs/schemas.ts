/**
 * Response shapes for the API docs.
 *
 * Request bodies, params and queries are NOT defined here: the docs use the
 * exact Zod schemas the validators use (src/schemas), so they can't drift.
 * Responses come from Prisma and services, which have no Zod schema, so they
 * are described here by hand. Keep them in step when a response changes.
 */
import { z } from 'zod'
import {
  AgreementStatus,
  EarlyTermination,
  IdType,
  SigningParty,
  LeaseDocumentKind,
  LeaseStatus,
  MaintenanceStatus,
  NotificationKind,
  PaymentFailureReason,
  PaymentMethod,
  PaymentStatus,
  PaymentType,
  PayoutAccountType,
  RenewalOption,
  RentFrequency,
  StaffRole,
  UnitType,
} from '../../generated/prisma'

// ---- primitives -------------------------------------------------------------

const id = z.string().uuid()
const date = z.string().datetime().describe('ISO 8601 date-time (UTC)')
const money = z
  .string()
  .describe('Money as a decimal string, never a float, e.g. "1500.00"')
const currency = z.string().length(3).describe('ISO 4217 code, e.g. GHS')
const timestamps = {
  createdAt: date.nullable(),
  updatedAt: date.nullable(),
}

export const ErrorResponse = z
  .object({ error: z.string() })
  .describe('Every error response has this shape')

export const MessageResponse = z.object({ message: z.string() })

export const PageMeta = z.object({
  page: z.number().int(),
  limit: z.number().int(),
  total: z.number().int().describe('Total rows across all pages'),
})

export const paged = <T extends z.ZodType>(item: T) =>
  z.object({ data: z.array(item), meta: PageMeta })

// ---- people -----------------------------------------------------------------

const person = {
  id,
  firstName: z.string(),
  lastName: z.string(),
  middleName: z.string().nullable(),
  phone: z.string().nullable(),
}

const Utilities = z
  .array(z.object({ item: z.string(), payer: z.enum(['TENANT', 'LANDLORD']) }))
  .describe('Who pays for each utility')

export const StaffProfile = z.object({
  ...person,
  businessName: z.string().nullable(),
  address: z.string().nullable(),
  idType: z.nativeEnum(IdType).nullable(),
  idNumber: z.string().nullable().describe('In full: this is your own profile'),
  brandColor: z
    .string()
    .nullable()
    .describe('Accent colour for your documents, #RRGGBB'),
  hasLogo: z.boolean().describe('Fetch it from GET /staff/me/logo'),
  ...timestamps,
})
export const TenantProfile = z.object({
  ...person,
  email: z.string().email().nullable(),
  ...timestamps,
})
export const VendorProfile = z.object({
  ...person,
  email: z.string().email().nullable(),
  specialty: z.string().nullable(),
  ...timestamps,
})

export const User = z
  .object({
    id,
    email: z.string().email(),
    avatarUrl: z.string().url().nullable(),
    staff: StaffProfile.nullable(),
    tenant: TenantProfile.nullable(),
    vendor: VendorProfile.nullable(),
  })
  .describe('A login. Exactly one of staff / tenant / vendor is set')

export const Tokens = z
  .object({
    access: z
      .string()
      .describe(
        'JWT, valid 15 minutes. Send as `Authorization: Bearer <token>`',
      ),
    refresh: z
      .string()
      .describe(
        'Exchange at POST /auth/refresh for a new pair before `access` expires. Single use: every refresh returns a new one. Keep it out of URLs and logs.',
      ),
    expiresIn: z.number().int().describe('Seconds until `access` expires'),
  })
  .describe('A signed-in session')

export const AuthSuccess = z.object({
  user: User,
  tokens: Tokens,
})

export const Session = z.object({
  id,
  method: z
    .string()
    .describe(
      'How it was signed in: password, email_link, google, invite, signup',
    ),
  createdAt: date,
  lastUsedAt: date.describe('Last refresh'),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  current: z.boolean().describe('The session making this request'),
})

export const ActivityEvent = z.object({
  id,
  createdAt: date,
  action: z
    .string()
    .describe(
      'auth.login, auth.login_failed, auth.logout, auth.logout_all, auth.session_revoked, auth.refresh_reuse, auth.password_changed, auth.password_reset_requested, auth.signup',
    ),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
})

export const CodeSent = z.object({
  message: z.string(),
  otp: z
    .string()
    .optional()
    .describe('Outside production only, so dev and tests can finish sign-up'),
})

export const EmailLinkSent = z.object({
  message: z.string(),
  emailToken: z
    .string()
    .optional()
    .describe('Outside production only: the token the emailed link carries'),
})

export const GooglePreview = z
  .object({
    userPreview: z.object({
      email: z.string().email(),
      firstName: z.string(),
      lastName: z.string(),
      middleName: z.string().optional(),
      avatarUrl: z.string().optional(),
    }),
    completionToken: z
      .string()
      .describe('Send to POST /auth/google/register within 24h'),
  })
  .describe('New Google user: confirm details, then complete registration')

// ---- property ---------------------------------------------------------------

export const Complex = z.object({
  id,
  name: z.string(),
  countryCode: z.string(),
  cityName: z.string(),
  address: z.string().nullable(),
  description: z.string().nullable(),
  notes: z.string().nullable(),
  defaultHouseRules: z.array(z.string()),
  defaultUtilities: Utilities.nullable(),
  defaultDepositMonths: z.number().int().nullable(),
  defaultDepositRefundDays: z.number().int().nullable(),
  defaultLateFeeAmount: money.nullable(),
  defaultLateFeeCap: money.nullable(),
  defaultNoticeDays: z.number().int().nullable(),
  defaultInspectionNoticeHours: z.number().int().nullable(),
  ...timestamps,
})

export const Unit = z.object({
  id,
  complexId: id,
  label: z.string(),
  type: z.nativeEnum(UnitType).nullable(),
  description: z.string().nullable(),
  notes: z.string().nullable(),
  rentAmount: money.nullable(),
  rentCurrency: currency.nullable(),
  rentDuration: z.number().int().nullable(),
  bedrooms: z.number().int().nullable(),
  bathrooms: z.number().int().nullable(),
  features: z.array(z.string()),
  maxOccupants: z.number().int().nullable(),
  ...timestamps,
})

const UnitPreview = z.object({
  id,
  label: z.string(),
  type: z.nativeEnum(UnitType).nullable(),
  rentAmount: money.nullable(),
  rentCurrency: currency.nullable(),
  complex: z.object({ id, name: z.string() }),
  leaseStatus: z
    .nativeEnum(LeaseStatus)
    .nullable()
    .describe("Status of the unit's latest lease; null if never leased"),
  _count: z.object({ maintenanceRequests: z.number().int() }),
})

export const ComplexDetail = Complex.omit({ notes: true }).extend({
  notes: z.string().nullable(),
  _count: z.object({
    units: z.number().int(),
    assignments: z.number().int().describe('Staff assigned'),
  }),
  units: z.array(UnitPreview).describe('First 3 units; page through the rest'),
  assignments: z.array(
    z.object({
      role: z.nativeEnum(StaffRole),
      staff: z.object({
        id,
        firstName: z.string(),
        lastName: z.string(),
        user: z.object({ avatarUrl: z.string().nullable() }),
      }),
    }),
  ),
})

export const UnitDetail = Unit.omit({ complexId: true }).extend({
  rentUnit: z.string().nullable(),
  complex: z.object({ id, name: z.string(), address: z.string().nullable() }),
  activeLease: z
    .object({
      id,
      startedAt: date,
      endsAt: date,
      status: z.nativeEnum(LeaseStatus).nullable(),
      tenant: z.object({
        id,
        firstName: z.string(),
        lastName: z.string(),
        email: z.string().nullable(),
        phone: z.string().nullable(),
        user: z.object({ avatarUrl: z.string().nullable() }).nullable(),
      }),
    })
    .nullable(),
  maintenanceRequests: z
    .array(
      z.object({
        id,
        description: z.string(),
        status: z.nativeEnum(MaintenanceStatus).nullable(),
        createdAt: date.nullable(),
      }),
    )
    .describe('Latest 3'),
})

export const ComplexAssignment = z.object({
  id,
  staffId: id,
  complexId: id,
  role: z.nativeEnum(StaffRole),
})

export const Lease = z.object({
  id,
  unitId: id,
  tenantId: id,
  staffId: id,
  startedAt: date,
  endsAt: date,
  rentAmount: money,
  rentCurrency: currency,
  rentFrequency: z.nativeEnum(RentFrequency),
  advanceMonths: z
    .number()
    .int()
    .describe('Months of rent paid up front at signing'),
  documentUrl: z.string().nullable(),
  status: z
    .nativeEnum(LeaseStatus)
    .nullable()
    .describe('DRAFT: being prepared, editable, invisible to the tenant'),
  noticePeriod: z
    .number()
    .int()
    .nullable()
    .describe('Days of notice the tenant gives to leave'),
  depositAmount: money.nullable(),
  depositRefundDays: z.number().int().nullable(),
  lateFeeAmount: money.nullable(),
  lateFeeCap: money.nullable(),
  maxOccupants: z.number().int().nullable(),
  utilities: Utilities.nullable(),
  houseRules: z.array(z.string()),
  specialTerms: z.string().nullable(),
  renewal: z.nativeEnum(RenewalOption).nullable(),
  earlyTermination: z.nativeEnum(EarlyTermination).nullable(),
  inspectionNoticeHours: z.number().int().nullable(),
  rentControlRegisteredAt: date.nullable(),
  rentControlRef: z.string().nullable(),
  parentLeaseId: id.nullable().describe('Set when this lease renews another'),
  terminatedAt: date
    .nullable()
    .describe('Set when ended early; terminated leases are kept, not deleted'),
  ...timestamps,
})

export const LeaseDetail = Lease.extend({
  unit: Unit.extend({ complex: Complex }),
  tenant: TenantProfile,
})

export const LeaseBalance = z
  .object({
    leaseId: id,
    status: z.nativeEnum(LeaseStatus).nullable(),
    currency,
    rentAmount: money.describe('Rent per period'),
    rentFrequency: z.nativeEnum(RentFrequency),
    graceDays: z
      .number()
      .int()
      .describe('Days after the due date before rent counts as overdue'),
    chargedToDate: money.describe('Rent for every period already due'),
    paid: money.describe('Completed rent payments'),
    balance: money.describe('chargedToDate − paid. Negative means credit'),
    dueNow: money.describe('Unpaid rent on periods already due'),
    overdue: money.describe('Unpaid rent past the grace period'),
    creditBeyondLease: money.describe('Paid beyond the whole lease'),
    paidThrough: date.nullable().describe('Rent is fully paid up to here'),
    nextPayment: z
      .object({ dueDate: date, amount: money })
      .nullable()
      .describe('First period not fully paid; null when all paid'),
    periods: z.array(
      z.object({
        index: z.number().int(),
        dueDate: date,
        periodEnd: date.describe('Exclusive'),
        amount: money,
        paid: money,
        outstanding: money,
        status: z.enum(['PAID', 'UPCOMING', 'DUE', 'OVERDUE']),
      }),
    ),
  })
  .describe(
    'Derived on every request from the lease terms and completed payments; never stored',
  )

export const RentSummary = z.object({
  currency,
  balance: money.describe('Charged so far − paid. Negative means credit'),
  dueNow: money.describe('Unpaid rent on periods already due'),
  overdue: money.describe('Unpaid rent past the grace period'),
  paidThrough: date.nullable().describe('Rent is fully paid up to here'),
  nextPayment: z
    .object({ dueDate: date, amount: money })
    .nullable()
    .describe('First period not fully paid; null when all paid'),
})

export const TenantLease = Lease.omit({ staffId: true }).extend({
  unit: z.object({
    id,
    label: z.string(),
    type: z.nativeEnum(UnitType).nullable(),
    complex: z.object({
      id,
      name: z.string(),
      address: z.string().nullable(),
      cityName: z.string(),
    }),
  }),
  landlord: z
    .object({
      firstName: z.string(),
      lastName: z.string(),
      phone: z.string().nullable(),
      email: z.string().email(),
    })
    .describe('Who manages this lease: contact details only'),
  rent: RentSummary.describe(
    'Headline figures; per-period detail is at GET /leases/{leaseId}/balance',
  ),
  canPayOnline: z
    .boolean()
    .describe(
      'Whether the landlord can be paid online. If not, the tenant pays them directly',
    ),
})

export const ArrearsList = z.object({
  data: z.array(
    z.object({
      leaseId: id,
      leaseStatus: z
        .nativeEnum(LeaseStatus)
        .nullable()
        .describe('Old leases are listed too, while rent is owed on them'),
      tenant: TenantProfile.pick({
        id: true,
        firstName: true,
        lastName: true,
        phone: true,
      }),
      unit: z.object({ id, label: z.string() }),
      complex: Complex.pick({ id: true, name: true }),
      currency,
      overdue: money,
      dueNow: money,
      overdueSince: date.describe('Due date of the oldest overdue period'),
      overduePeriods: z.number().int(),
    }),
  ),
  total: z.object({ leases: z.number().int(), overdue: money }),
})

export const LeaseDocument = z
  .object({
    id,
    leaseId: id,
    kind: z.nativeEnum(LeaseDocumentKind),
    title: z.string().nullable(),
    fileName: z.string(),
    contentType: z.enum(['application/pdf', 'image/jpeg', 'image/png']),
    sizeBytes: z.number().int(),
    sha256: z
      .string()
      .length(64)
      .describe('Fingerprint of the exact bytes: proves the file is unchanged'),
    createdAt: date,
    uploadedBy: z.object({
      id,
      name: z.string().nullable(),
      role: z.enum(['Staff', 'Tenant']).nullable(),
    }),
  })
  .describe('A file attached to a lease. Download it from .../file')

// ---- agreements (signing) -------------------------------------------------------

const AgreementPartyTerms = z.object({
  firstName: z.string(),
  middleName: z.string().nullable(),
  lastName: z.string(),
  businessName: z.string().nullable().optional(),
  address: z.string().nullable(),
  idType: z.nativeEnum(IdType).nullable(),
  idNumber: z.string().nullable().describe('Masked'),
  phone: z.string().nullable(),
  email: z.string().nullable(),
})

export const Agreement = z
  .object({
    id,
    leaseId: id,
    version: z.number().int(),
    status: z
      .nativeEnum(AgreementStatus)
      .describe(
        'SENT: out for signing. SIGNED: complete. VOID: withdrawn or replaced',
      ),
    awaiting: z
      .nativeEnum(SigningParty)
      .nullable()
      .describe('Who signs next: the tenant first, then the landlord'),
    verificationCode: z
      .string()
      .describe('Printed on the signed PDF; check at /verify/{code}'),
    sha256: z.string().nullable().describe('Fingerprint of the signed PDF'),
    sentAt: date,
    signedAt: date.nullable(),
    voidedAt: date.nullable(),
    voidReason: z.string().nullable(),
    signatures: z.array(
      z.object({
        party: z.nativeEnum(SigningParty),
        typedName: z.string(),
        signedAt: date,
        otpSentTo: z.string().describe('Masked email the code went to'),
        witnessName: z.string().nullable(),
      }),
    ),
    terms: z
      .object({
        leaseId: id,
        landlord: AgreementPartyTerms,
        tenant: AgreementPartyTerms,
        premises: z.object({
          unitLabel: z.string(),
          unitType: z.nativeEnum(UnitType).nullable(),
          bedrooms: z.number().int().nullable(),
          bathrooms: z.number().int().nullable(),
          features: z.array(z.string()),
          complexName: z.string(),
          address: z.string().nullable(),
          cityName: z.string(),
        }),
        startedAt: date,
        endsAt: date,
        rentAmount: money,
        rentCurrency: currency,
        rentFrequency: z.nativeEnum(RentFrequency),
        advanceMonths: z.number().int(),
        noticePeriodDays: z.number().int(),
        depositAmount: money.nullable(),
        depositRefundDays: z.number().int().nullable(),
        lateFeeAmount: money.nullable(),
        lateFeeCap: money.nullable(),
        maxOccupants: z.number().int().nullable(),
        utilities: Utilities,
        houseRules: z.array(z.string()),
        specialTerms: z.string().nullable(),
        renewal: z.nativeEnum(RenewalOption).nullable(),
        earlyTermination: z.nativeEnum(EarlyTermination).nullable(),
        inspectionNoticeHours: z.number().int().nullable(),
      })
      .describe('Frozen when sent: exactly what is being signed'),
  })
  .describe("One version of a lease's agreement")

export const SigningCodeSent = z.object({
  sentTo: z.string().describe('Masked email'),
  expiresInMinutes: z.number().int(),
  code: z.string().optional().describe('Only outside production, for testing'),
})

export const AgreementCheck = z
  .object({
    verificationCode: z.string(),
    version: z.number().int(),
    status: z.nativeEnum(AgreementStatus),
    sentAt: date,
    signedAt: date.nullable(),
    voidedAt: date.nullable(),
    sha256: z
      .string()
      .nullable()
      .describe("A genuine copy's SHA-256 equals this"),
  })
  .describe('Deliberately no names or terms')

// ---- tenants (a landlord's address book) -------------------------------------

export const TenantView = z.object({
  id,
  firstName: z.string(),
  lastName: z.string(),
  middleName: z.string().nullable(),
  email: z.string().email().nullable(),
  phone: z.string().nullable(),
  address: z.string().nullable(),
  idType: z.nativeEnum(IdType).nullable(),
  idNumber: z
    .string()
    .nullable()
    .describe('Masked, e.g. GHA-1234•••••-0. Only the tenant sees it in full'),
  hasAccount: z.boolean().describe('Whether the tenant can log in yet'),
})

export const TenantDetail = TenantView.extend({
  leases: z.array(Lease).describe("Only this landlord's leases"),
})

export const AddTenantResult = z.object({
  tenant: TenantView,
  created: z
    .boolean()
    .describe('false: a tenant with this email already existed and was reused'),
  invited: z.boolean().describe('An invite email was sent'),
  inviteToken: z.string().optional().describe('Outside production only'),
})

export const InviteSent = z.object({
  message: z.string(),
  inviteToken: z.string().optional().describe('Outside production only'),
})

// ---- money ------------------------------------------------------------------

export const Payment = z.object({
  id,
  leaseId: id,
  amount: money.describe("Credited to the lease (excludes the tenant's fee)"),
  currency,
  type: z.nativeEnum(PaymentType),
  dueDate: date,
  paidAt: date.nullable(),
  method: z.nativeEnum(PaymentMethod).nullable(),
  paymentStatus: z.nativeEnum(PaymentStatus).nullable(),
  failureReason: z
    .nativeEnum(PaymentFailureReason)
    .nullable()
    .describe(
      'Why it FAILED. EXPIRED: still unpaid a day after checkout. Only an EXPIRED payment can still become COMPLETED, if Paystack reports the money arrived late.',
    ),
  canceledAt: date.nullable(),
  cancelReason: z
    .string()
    .nullable()
    .describe('Why the landlord took it back, if CANCELED'),
  transactionRef: z.string().nullable(),
  feeAmount: money.nullable(),
  tenantFee: money.nullable().describe('Processing fee the tenant paid on top'),
  receiptUrl: z.string().nullable(),
  ...timestamps,
  lease: z.object({
    id,
    status: z.nativeEnum(LeaseStatus).nullable(),
    unit: z.object({
      id,
      label: z.string(),
      complexId: id,
      complex: Complex.pick({ name: true }),
    }),
    tenant: TenantProfile.pick({ id: true, firstName: true, lastName: true }),
  }),
})

export const Checkout = z.object({
  paymentId: id,
  reference: z.string().describe('Use with GET /payments/verify/{reference}'),
  authorizationUrl: z
    .string()
    .url()
    .describe('Send the tenant here to pay on Paystack'),
  breakdown: z
    .object({
      currency,
      amount: money.describe('Credited to the lease'),
      fee: money.describe('Processing fee, paid by the tenant'),
      total: money.describe('What the tenant is charged'),
    })
    .describe('Show this to the tenant before redirecting'),
})

export const PayoutAccount = z.object({
  id,
  type: z.nativeEnum(PayoutAccountType),
  bankCode: z.string(),
  bankName: z.string(),
  accountNumberLast4: z
    .string()
    .describe('Only the last 4 digits are ever stored'),
  accountName: z.string().nullable(),
  currency,
  createdAt: date,
  updatedAt: date,
})

export const Bank = z.object({
  name: z.string(),
  code: z.string().describe('Send as bankCode when setting a payout account'),
  type: z.string(),
})

// ---- staff dashboard --------------------------------------------------------

export const StaffSummary = z.object({
  totalComplexes: z.number().int(),
  totalUnits: z.number().int(),
  activeTenants: z.number().int(),
  unitsWithExpiredLeases: z.number().int(),
  pendingMaintenanceRequests: z.number().int(),
  leasesInArrears: z.number().int(),
  totalArrears: money,
})

// ---- maintenance ------------------------------------------------------------

const PhotoRef = z.object({
  id,
  width: z.number().int(),
  height: z.number().int(),
})

const MyPhotoRef = PhotoRef.extend({
  mine: z.boolean().describe('Whether I added it, so I can remove it'),
})

export const MaintenanceRequest = z.object({
  id,
  unitId: id,
  creatorId: id,
  description: z.string(),
  photoUrl: z
    .string()
    .nullable()
    .describe('Legacy link from before uploads; new photos are in `photos`'),
  photos: z
    .array(PhotoRef)
    .optional()
    .describe(
      'Oldest first. Fetch each from GET /maintenance/{id}/photos/{photoId}',
    ),
  status: z.nativeEnum(MaintenanceStatus).nullable(),
  vendorId: id.nullable(),
  vendorResponse: z.string().nullable(),
  scheduledFor: date.nullable(),
  completedAt: date.nullable(),
  cost: money.nullable(),
  costCurrency: currency.nullable(),
  ...timestamps,
})

// ---- vendors ------------------------------------------------------------------

export const VendorView = z.object({
  id,
  firstName: z.string(),
  lastName: z.string(),
  middleName: z.string().nullable(),
  email: z.string().email().nullable(),
  phone: z.string().nullable(),
  specialty: z.string().nullable(),
  hasAccount: z.boolean().describe('Whether the vendor can log in yet'),
})

const RequestPlace = z.object({
  id,
  label: z.string(),
  complex: z.object({ id, name: z.string() }),
})

export const MaintenanceListItem = MaintenanceRequest.extend({
  unit: RequestPlace,
  vendor: VendorView.pick({
    id: true,
    firstName: true,
    lastName: true,
    phone: true,
  }).nullable(),
})

export const MaintenanceDetail = MaintenanceRequest.extend({
  photos: z.array(PhotoRef),
  unit: RequestPlace,
  vendor: VendorView.nullable(),
  reporter: z
    .object({
      firstName: z.string(),
      lastName: z.string(),
      phone: z.string().nullable(),
      role: z.enum(['Staff', 'Tenant', 'Vendor']),
    })
    .nullable(),
})

export const MyReport = z.object({
  id,
  description: z.string(),
  status: z.nativeEnum(MaintenanceStatus).nullable(),
  scheduledFor: date.nullable(),
  completedAt: date.nullable(),
  ...timestamps,
  unit: RequestPlace,
  vendor: VendorView.pick({
    firstName: true,
    lastName: true,
    specialty: true,
  })
    .nullable()
    .describe('Who will come to fix it'),
  photos: z.array(MyPhotoRef),
})

export const VendorDetail = VendorView.extend({
  jobs: z
    .array(
      z.object({
        id,
        description: z.string(),
        status: z.nativeEnum(MaintenanceStatus).nullable(),
        scheduledFor: date.nullable(),
        completedAt: date.nullable(),
        cost: money.nullable(),
        costCurrency: currency.nullable(),
        createdAt: date,
        unit: z.object({
          id,
          label: z.string(),
          complex: z.object({ id, name: z.string() }),
        }),
      }),
    )
    .describe('Their work in my complexes only, newest first (up to 50)'),
})

export const AddVendorResult = z.object({
  vendor: VendorView,
  created: z
    .boolean()
    .describe(
      'false: a vendor with this email already existed and was added to my list',
    ),
  invited: z.boolean().describe('An invite email was sent'),
  inviteToken: z.string().optional().describe('Outside production only'),
})

export const VendorJob = z.object({
  id,
  description: z.string(),
  photos: z.array(MyPhotoRef),
  status: z.nativeEnum(MaintenanceStatus).nullable(),
  vendorResponse: z.string().nullable(),
  scheduledFor: date.nullable(),
  completedAt: date.nullable(),
  cost: money.nullable(),
  costCurrency: currency.nullable(),
  createdAt: date,
  unit: z.object({ label: z.string() }),
  complex: z.object({
    name: z.string(),
    address: z.string().nullable(),
    cityName: z.string(),
  }),
  contacts: z
    .array(
      z.object({
        role: z.nativeEnum(StaffRole),
        firstName: z.string(),
        lastName: z.string(),
        phone: z.string().nullable(),
      }),
    )
    .describe("The complex's managers, to arrange access"),
})

export const MaintenancePhoto = z.object({
  id,
  width: z.number().int(),
  height: z.number().int(),
  sizeBytes: z.number().int(),
  createdAt: date,
  uploadedBy: z.object({
    id,
    name: z.string().nullable(),
    role: z.enum(['Staff', 'Tenant', 'Vendor']).nullable(),
  }),
})

/** Named components: these show up as models in Swagger UI. */
// ---- notifications ------------------------------------------------------------

export const Notification = z.object({
  id,
  kind: z.nativeEnum(NotificationKind),
  title: z.string(),
  body: z
    .string()
    .describe(
      'Plain text, paragraphs separated by a blank line. Show it as text, never as HTML.',
    ),
  link: z
    .string()
    .nullable()
    .describe('Where to go in the tenant app, if anywhere'),
  readAt: date.nullable(),
  createdAt: date,
})

export const NotificationList = z.object({
  data: z.array(Notification),
  meta: PageMeta.extend({
    unread: z
      .number()
      .int()
      .describe('Unread notifications in total, for the badge'),
  }),
})

export const responseComponents = {
  ErrorResponse,
  MessageResponse,
  PageMeta,
  User,
  AuthSuccess,
  StaffProfile,
  TenantProfile,
  VendorProfile,
  Complex,
  ComplexDetail,
  Unit,
  UnitDetail,
  Lease,
  LeaseDetail,
  LeaseBalance,
  RentSummary,
  TenantLease,
  LeaseDocument,
  ArrearsList,
  TenantView,
  TenantDetail,
  AddTenantResult,
  Payment,
  Checkout,
  PayoutAccount,
  Bank,
  StaffSummary,
  MaintenanceRequest,
  MaintenanceListItem,
  MaintenanceDetail,
  MyReport,
  Notification,
  NotificationList,
  VendorView,
  VendorDetail,
  AddVendorResult,
  VendorJob,
  MaintenancePhoto,
}
