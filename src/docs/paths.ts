/**
 * Every route of the API. tests/docs.test.ts fails if a route exists in the
 * app but not here (or the reverse), so add the docs in the same change.
 *
 * Request schemas are imported from src/schemas: the same objects the
 * validators run, so the docs describe exactly what is accepted.
 */
import { z } from 'zod'
import type { ZodOpenApiPathsObject } from 'zod-openapi'
import { binary, fileResponse, op, ok, pathParams } from './op'
import * as S from './schemas'
import { NotificationsQuerySchema } from '../schemas/notification.schema'
import {
  AddVendorSchema,
  AssignVendorSchema,
  ListVendorsQuerySchema,
  UpdateMyVendorProfileSchema,
} from '../schemas/vendor.schema'
import {
  LoginSchema,
  RegisterStageOneSchema,
  RegisterStageTwoSchema,
  UpdateStaffSchema,
  UpdateUserSchema,
} from '../schemas/user.schema'
import {
  ChangePasswordSchema,
  EmailSchema,
  IdParamSchema,
  PaginationSchema,
  RefreshTokenSchema,
  TokenSchema,
} from '../schemas/extras.schema'
import {
  CreateComplexSchema,
  UpdateComplexSchema,
} from '../schemas/complex.schema'
import {
  CreateUnitSchema,
  ListUnitsQuerySchema,
  UpdateUnitSchema,
} from '../schemas/unit.schema'
import {
  CreateLeaseSchema,
  LeaseDocumentParamSchema,
  MyLeasesQuerySchema,
  RenewLeaseSchema,
  UpdateLeaseSchema,
} from '../schemas/lease.schema'
import { LeaseDocumentKind } from '../../generated/prisma'
import {
  RequestChangesSchema,
  SignAgreementSchema,
  VerificationCodeParamSchema,
} from '../schemas/agreement.schema'
import {
  AcceptInviteSchema,
  AddTenantSchema,
  ListTenantsQuerySchema,
  UpdateMyTenantProfileSchema,
} from '../schemas/tenant.schema'
import {
  CancelPaymentSchema,
  CheckoutSchema,
  CreatePaymentSchema,
  GetPaymentsQuerySchema,
  ReferenceParamSchema,
} from '../schemas/payment.schema'
import {
  BankListQuerySchema,
  SetPayoutAccountSchema,
} from '../schemas/payout.schema'
import {
  CompleteMaintenanceSchema,
  CreateMaintenanceRequestSchema,
  ListMaintenanceQuerySchema,
  UpdateMaintenanceRequestSchema,
  VendorResponseSchema,
  PhotoParamSchema,
  PhotoQuerySchema,
} from '../schemas/maintenance.schema'

const xClient = z.object({
  'x-client': z
    .enum(['staff', 'tenant', 'vendor'])
    .describe('Which app is calling; decides the role a new account gets'),
})

// ---- Auth -------------------------------------------------------------------

const auth = (o: Omit<Parameters<typeof op>[0], 'tag'>) =>
  op({ tag: 'Auth', authLimited: true, ...o })

const authPaths: ZodOpenApiPathsObject = {
  '/auth/register/stage-one': {
    post: auth({
      summary: 'Start sign-up: email a 6-digit code',
      description:
        '`email` must equal `user.email`. The code expires in 10 minutes and allows 5 wrong guesses. A new code can be requested once a minute.',
      access: 'public',
      body: RegisterStageOneSchema,
      responses: {
        200: ok(
          'Same answer whether or not the email has an account (an existing owner is emailed instead of sent a code)',
          S.CodeSent,
        ),
      },
      errors: {
        429: 'A code was sent less than a minute ago, or too many requests from this IP',
      },
    }),
  },
  '/auth/register/stage-two': {
    post: auth({
      summary: 'Finish sign-up with the emailed code',
      description:
        'Creates the account and logs in. After 5 wrong codes the code is dead: request a new one.',
      access: 'public',
      body: RegisterStageTwoSchema,
      responses: { 201: ok('Account created and logged in', S.AuthSuccess) },
      errors: {
        400: 'Invalid input, or the code is wrong, expired or used up',
      },
    }),
  },
  '/auth/register/resend-verification': {
    post: auth({
      summary: 'Send a new sign-up code',
      description: 'Replaces the previous code. Once a minute at most.',
      access: 'public',
      body: RegisterStageOneSchema,
      responses: { 200: ok('Code sent', S.CodeSent) },
      errors: { 429: 'A code was sent less than a minute ago' },
    }),
  },
  '/auth/login': {
    post: auth({
      summary: 'Log in with email and password',
      description:
        'Starts a session: `tokens.access` (15 min) and `tokens.refresh` (rotating, see POST /auth/refresh).',
      access: 'public',
      body: LoginSchema,
      responses: { 200: ok('Logged in', S.AuthSuccess) },
      errors: { 401: 'Wrong email or password' },
    }),
  },
  '/auth/forgot-password': {
    post: auth({
      summary: 'Email a password-reset link',
      description:
        "The link opens the app for the user's role (configured URL; the request's Origin is ignored) and carries a token that works once, for 15 minutes. The app exchanges it at `POST /auth/verifications/use`, then calls `POST /auth/reset-password` within those 15 minutes, without the old password. Send `x-client` to pick the app if the user has several roles.",
      access: 'public',
      body: EmailSchema,
      responses: {
        200: ok(
          'Same answer whether or not the email has an account',
          S.EmailLinkSent,
        ),
      },
    }),
  },
  '/auth/verifications/new': {
    post: auth({
      summary: 'Email a one-click login link',
      description: 'The link works once, for 15 minutes.',
      access: 'public',
      body: EmailSchema,
      responses: {
        200: ok(
          'Same answer whether or not the email has an account',
          S.EmailLinkSent,
        ),
      },
    }),
  },
  '/auth/verifications/use': {
    post: auth({
      summary: 'Log in with an emailed link token',
      description:
        'Used by both the login link and the password-reset link. Only email tokens are accepted, not access tokens. Each link works once.',
      access: 'public',
      body: TokenSchema,
      responses: { 200: ok('Logged in', S.AuthSuccess) },
      errors: {
        400: 'Token invalid, expired, already used, or of the wrong kind',
      },
    }),
  },
  '/auth/reset-password': {
    post: auth({
      summary: 'Set a new password',
      description:
        '`currentPassword` is required, except within 15 minutes of signing in from a reset link, or if the account has no password yet (Google sign-up). Every other session is signed out, and the owner is emailed.',
      access: 'any',
      body: ChangePasswordSchema,
      responses: { 200: ok('Password updated', S.MessageResponse) },
      errors: { 400: 'Current password missing or wrong, or same as before' },
    }),
  },
  '/auth/refresh': {
    post: op({
      tag: 'Auth',
      summary: 'Swap a refresh token for a new token pair',
      description:
        "Call before `access` expires (`expiresIn`). The refresh token is single use: store the new one. Sending a used one again (after a 30-second grace for tabs racing) ends the session, because it means a copy exists elsewhere. The new access token carries the user's current roles and names. Sessions end after 14 days unused, or 30 days in all.",
      access: 'public',
      body: RefreshTokenSchema,
      responses: { 200: ok('New tokens', z.object({ tokens: S.Tokens })) },
      errors: {
        401: 'Refresh token unknown, used, expired, or its session ended: sign in again',
      },
    }),
  },
  '/auth/logout': {
    post: op({
      tag: 'Auth',
      summary: 'Sign out this device',
      description:
        'Ends the session the refresh token belongs to. Works with an expired access token. Always 204, even for an unknown token. The access token stays valid until it expires (at most 15 minutes): drop it.',
      access: 'public',
      body: RefreshTokenSchema,
      responses: { 204: { description: 'Signed out' } },
    }),
  },
  '/auth/logout-all': {
    post: op({
      tag: 'Auth',
      summary: 'Sign out every device, this one included',
      access: 'any',
      responses: {
        200: ok('Sessions ended', z.object({ ended: z.number().int() })),
      },
    }),
  },
  '/auth/sessions': {
    get: op({
      tag: 'Auth',
      summary: 'Devices signed in to your account',
      access: 'any',
      responses: {
        200: ok('Active sessions, most recent first', z.array(S.Session)),
      },
    }),
  },
  '/auth/sessions/{id}': {
    delete: op({
      tag: 'Auth',
      summary: 'Sign out one of your devices',
      access: 'any',
      params: IdParamSchema,
      responses: { 204: { description: 'Signed out' } },
      errors: { 404: 'No such session of yours' },
    }),
  },
  '/auth/activity': {
    get: op({
      tag: 'Auth',
      summary: 'Recent security events on your account',
      description:
        'Sign-ins, failed sign-ins, sign-outs, password changes: newest first, the last 50. For a "was this me?" screen.',
      access: 'any',
      responses: { 200: ok('Events', z.array(S.ActivityEvent)) },
    }),
  },
  '/auth/google': {
    post: auth({
      summary: 'Sign in with a Google ID token',
      description:
        'Existing user: logs in (200 with `AuthSuccess`). New user: returns a preview and a `completionToken` for `POST /auth/google/register`.',
      access: 'public',
      headers: xClient,
      body: TokenSchema,
      responses: {
        200: ok(
          'Logged in, or new user preview',
          z.union([S.AuthSuccess, S.GooglePreview]),
        ),
      },
      errors: {
        400: 'Missing x-client header, or Google returned no email',
        401: 'Invalid Google token',
      },
    }),
  },
  '/auth/google/register': {
    post: auth({
      summary: 'Finish a Google sign-up',
      description:
        'Send the `completionToken` from `POST /auth/google` as `token`. The name, email and avatar Google gave become the account.',
      access: 'public',
      headers: xClient,
      body: TokenSchema,
      responses: { 201: ok('Account created and logged in', S.AuthSuccess) },
      errors: { 400: 'Missing x-client header, or invalid completion token' },
    }),
  },
  '/auth/tenant-invites/accept': {
    post: auth({
      summary: 'Accept a landlord’s invite and set a password',
      description:
        'The token comes from the invite email link (valid 7 days). If the tenant already has an account with that email, the profile is linked to it.',
      access: 'public',
      body: AcceptInviteSchema,
      responses: { 200: ok('Account ready and logged in', S.AuthSuccess) },
      errors: {
        400: 'Invalid or expired invite token',
        409: 'The invite was already accepted',
      },
    }),
  },
  '/auth/vendor-invites/accept': {
    post: auth({
      summary: 'Accept a landlord’s vendor invite and set a password',
      description:
        'The token comes from the invite email link (valid 7 days). If the vendor already has a login with that email, the profile is linked to it.',
      access: 'public',
      body: AcceptInviteSchema,
      responses: { 200: ok('Account ready and logged in', S.AuthSuccess) },
      errors: {
        400: 'Invalid or expired invite token',
        409: 'The invite was already accepted',
      },
    }),
  },
  '/auth/me': {
    get: op({
      tag: 'Auth',
      summary: 'Who does this token belong to?',
      description: 'Reads the token only; no database lookup.',
      access: 'any',
      responses: {
        200: ok(
          'The user in the token',
          S.User.omit({ staff: true, tenant: true, vendor: true }).partial(),
        ),
      },
    }),
  },
}

// ---- Users & staff ----------------------------------------------------------

const userPaths: ZodOpenApiPathsObject = {
  '/users/me': {
    get: op({
      tag: 'Users',
      summary: 'My account',
      access: 'any',
      responses: { 200: ok('Current user', S.User) },
    }),
    patch: op({
      tag: 'Users',
      summary: 'Update my account and profile',
      access: 'any',
      body: UpdateUserSchema,
      responses: { 200: ok('Updated user', S.User) },
    }),
  },
  '/staff/me': {
    get: op({
      tag: 'Staff',
      summary: 'My staff profile',
      access: ['Staff'],
      responses: { 200: ok('Staff profile', S.StaffProfile) },
    }),
    patch: op({
      tag: 'Staff',
      summary: 'Update my staff profile',
      access: ['Staff'],
      description:
        'Your legal name, business name, address, ID and document colour are printed on your agreements, rent cards and receipts.',
      body: UpdateStaffSchema,
      responses: { 200: ok('Updated profile', S.StaffProfile) },
    }),
  },
  '/staff/me/logo': {
    put: op({
      tag: 'Staff',
      summary: 'Upload my letterhead logo',
      description:
        'Send `multipart/form-data` with the image in a field named `file`. PNG or JPEG, judged by content, at most 2 MB. Replaces any previous logo.',
      access: ['Staff'],
      bodyContent: {
        'multipart/form-data': {
          schema: {
            type: 'object',
            required: ['file'],
            properties: {
              file: { ...binary, description: 'PNG or JPEG, at most 2 MB' },
            },
          },
        },
      },
      responses: {
        200: ok(
          'Stored',
          z.object({ contentType: z.string(), sizeBytes: z.number().int() }),
        ),
      },
      errors: {
        400: 'No file attached',
        413: 'Larger than 2 MB',
        415: 'Not a PNG or JPEG',
      },
    }),
    get: op({
      tag: 'Staff',
      summary: 'My letterhead logo',
      access: ['Staff'],
      responses: {
        200: fileResponse('The image', ['image/png', 'image/jpeg']),
      },
      errors: { 404: 'No logo uploaded' },
    }),
    delete: op({
      tag: 'Staff',
      summary: 'Remove my letterhead logo',
      access: ['Staff'],
      responses: { 204: { description: 'Removed (or there was none)' } },
    }),
  },
  '/staff/summary': {
    get: op({
      tag: 'Staff',
      summary: 'Dashboard numbers',
      description:
        'Counts across every complex I manage, including rent arrears.',
      access: ['Staff'],
      responses: { 200: ok('Summary', S.StaffSummary) },
    }),
  },
}

// ---- Complexes & units ------------------------------------------------------

const complexId = pathParams('complexId')
const unitId = pathParams('unitId')

const propertyPaths: ZodOpenApiPathsObject = {
  '/complexes': {
    post: op({
      tag: 'Complexes',
      summary: 'Create a complex',
      description: 'The creator becomes its SUPERADMIN.',
      access: ['Staff'],
      body: CreateComplexSchema,
      responses: { 201: ok('Created', S.Complex) },
    }),
    get: op({
      tag: 'Complexes',
      summary: 'Complexes I manage',
      access: ['Staff'],
      query: PaginationSchema,
      responses: { 200: ok('Page of complexes', S.paged(S.Complex)) },
    }),
  },
  '/complexes/{complexId}': {
    get: op({
      tag: 'Complexes',
      summary: 'A complex, with counts, first units and staff',
      access: ['Staff'],
      params: complexId,
      responses: { 200: ok('Complex', S.ComplexDetail) },
      errors: { 404: 'Not found, or not one I manage' },
    }),
    patch: op({
      tag: 'Complexes',
      summary: 'Update a complex',
      access: ['Staff'],
      params: complexId,
      body: UpdateComplexSchema,
      responses: { 200: ok('Updated', S.Complex) },
      errors: { 404: 'Not found, or not one I manage' },
    }),
    delete: op({
      tag: 'Complexes',
      summary: 'Delete a complex (soft delete)',
      access: ['Staff'],
      params: complexId,
      responses: { 200: ok('Deleted', S.Complex) },
      errors: { 404: 'Not found, or not one I manage' },
    }),
  },
  '/complexes/{complexId}/units': {
    get: op({
      tag: 'Units',
      summary: 'Units of a complex',
      access: ['Staff'],
      params: complexId,
      query: PaginationSchema,
      responses: { 200: ok('Page of units', S.paged(S.Unit)) },
      errors: { 404: 'Complex not found, or not one I manage' },
    }),
    post: op({
      tag: 'Units',
      summary: 'Add a unit to a complex',
      access: ['Staff'],
      params: complexId,
      body: CreateUnitSchema,
      responses: { 201: ok('Created', S.Unit) },
      errors: { 404: 'Complex not found, or not one I manage' },
    }),
  },
  '/complexes/{complexId}/units/{unitId}': {
    get: op({
      tag: 'Units',
      summary: 'A unit within a complex',
      access: ['Staff'],
      params: pathParams('complexId', 'unitId'),
      responses: { 200: ok('Unit', S.UnitDetail) },
      errors: { 404: 'Not found, or not one I manage' },
    }),
  },
  '/units': {
    get: op({
      tag: 'Units',
      summary: 'All units I manage, across complexes or in one',
      access: ['Staff'],
      query: ListUnitsQuerySchema,
      responses: { 200: ok('Page of units', S.paged(S.Unit)) },
    }),
  },
  '/units/{unitId}': {
    get: op({
      tag: 'Units',
      summary: 'A unit, with its active lease and latest maintenance',
      description:
        'Staff: units they manage. Tenant: units they actively lease.',
      access: ['Staff', 'Tenant'],
      params: unitId,
      responses: { 200: ok('Unit', S.UnitDetail) },
      errors: { 404: 'Not found, or no access' },
    }),
    patch: op({
      tag: 'Units',
      summary: 'Update a unit',
      access: ['Staff'],
      params: unitId,
      body: UpdateUnitSchema,
      responses: { 200: ok('Updated', S.Unit) },
      errors: { 404: 'Not found, or not one I manage' },
    }),
    delete: op({
      tag: 'Units',
      summary: 'Delete a unit (soft delete)',
      access: ['Staff'],
      params: unitId,
      responses: { 200: ok('Deleted', S.Unit) },
      errors: { 404: 'Not found, or not one I manage' },
    }),
  },
}

// ---- Tenants ----------------------------------------------------------------

const tenantId = IdParamSchema

const tenantPaths: ZodOpenApiPathsObject = {
  '/tenants': {
    post: op({
      tag: 'Tenants',
      summary: 'Add a tenant to my address book',
      description:
        'If a tenant with this email already exists anywhere, that one is reused (200) so a person has one identity across landlords. A new tenant with an email gets an invite to set a password (201).',
      access: ['Staff'],
      body: AddTenantSchema,
      responses: {
        201: ok('New tenant created', S.AddTenantResult),
        200: ok('Existing tenant added to my address book', S.AddTenantResult),
      },
    }),
    get: op({
      tag: 'Tenants',
      summary: 'My tenants',
      access: ['Staff'],
      query: ListTenantsQuerySchema,
      responses: { 200: ok('Page of tenants', S.paged(S.TenantView)) },
    }),
  },
  '/tenants/me': {
    patch: op({
      tag: 'Tenants',
      summary: 'Update my own details (tenant)',
      description:
        'Address, phone and ID, as printed on agreements. Only the tenant can change these once their record exists, because every landlord they rent from shares it.',
      access: ['Tenant'],
      body: UpdateMyTenantProfileSchema,
      responses: {
        200: ok(
          'My details, with my ID number in full',
          S.TenantView.omit({ idNumber: true }).extend({
            idNumber: z.string().nullable(),
          }),
        ),
      },
    }),
  },
  '/tenants/{id}': {
    get: op({
      tag: 'Tenants',
      summary: 'A tenant, with my leases for them',
      access: ['Staff'],
      params: tenantId,
      responses: { 200: ok('Tenant', S.TenantDetail) },
      errors: { 404: 'Not in my address book' },
    }),
  },
  '/tenants/{id}/invite': {
    post: op({
      tag: 'Tenants',
      summary: 'Re-send the invite email',
      access: ['Staff'],
      params: tenantId,
      responses: { 200: ok('Invite sent', S.InviteSent) },
      errors: {
        400: 'The tenant has no email address',
        404: 'Not in my address book',
        409: 'The tenant already has an account',
      },
    }),
  },
}

// ---- Leases & rent ----------------------------------------------------------

const leaseId = pathParams('leaseId')

const leasePaths: ZodOpenApiPathsObject = {
  '/leases': {
    post: op({
      tag: 'Leases',
      summary: 'Create a lease',
      description: [
        'The tenant must be in my address book (`POST /tenants`) and the unit in a complex I manage.',
        '',
        '- `draft: true` starts a DRAFT to edit (`PATCH /leases/{leaseId}`) and send for signing. Left out, the lease is ACTIVE at once (signed on paper).',
        "- Terms left out are copied from the complex's defaults and the unit (deposit = default months x monthly rent). A copy, not a link: later changes to the defaults don't touch this lease.",
        "- Rent defaults to the unit's rent.",
      ].join('\n'),
      access: ['Staff'],
      body: CreateLeaseSchema,
      responses: { 201: ok('Created', S.Lease) },
      errors: {
        400: 'Invalid input, or no rent given and the unit has none',
        404: 'Unit or tenant not found, or no access',
        409: 'The unit is already leased for an overlapping period',
      },
    }),
    get: op({
      tag: 'Leases',
      summary: 'Leases across complexes I manage',
      description:
        'Includes ended leases (terminated, expired, renewed) as history.',
      access: ['Staff'],
      responses: { 200: ok('Leases, newest first', z.array(S.LeaseDetail)) },
    }),
  },
  '/leases/mine': {
    get: op({
      tag: 'Leases',
      summary: 'My leases (tenant home screen)',
      description:
        "Every lease I hold, across all landlords: current first, then upcoming, then history. Each comes with the unit, the landlord's contact details and what I owe next. Terminated leases are included because they can still have arrears.",
      access: ['Tenant'],
      query: MyLeasesQuerySchema,
      responses: { 200: ok('My leases', z.array(S.TenantLease)) },
    }),
  },
  '/leases/arrears': {
    get: op({
      tag: 'Rent',
      summary: 'Leases with overdue rent, worst first',
      description:
        'Active, ended, terminated and renewed leases: a debt stays listed after the lease ends. Rent is overdue 5 days after its due date. Computed from the leases and completed payments on each request.',
      access: ['Staff'],
      responses: { 200: ok('Leases in arrears', S.ArrearsList) },
    }),
  },
  '/leases/{leaseId}': {
    get: op({
      tag: 'Leases',
      summary: 'A lease',
      description:
        'Staff: leases in complexes they manage. Tenant: their own leases.',
      access: ['Staff', 'Tenant'],
      params: leaseId,
      responses: { 200: ok('Lease', S.LeaseDetail) },
      errors: { 404: 'Not found, or no access' },
    }),
    patch: op({
      tag: 'Leases',
      summary: 'Edit a draft lease',
      description:
        "Only while the lease is a DRAFT. Once a lease is active its terms are what both sides agreed, so they can't be edited in place.",
      access: ['Staff'],
      params: leaseId,
      body: UpdateLeaseSchema,
      responses: { 200: ok('Updated lease', S.Lease) },
      errors: {
        400: 'Invalid input',
        404: 'Not found, or no access',
        409: 'The lease is not a draft',
      },
    }),
  },
  '/leases/{leaseId}/balance': {
    get: op({
      tag: 'Rent',
      summary: 'Rent schedule and balance of a lease',
      description:
        'Every rent period with what was paid against it (oldest first), and totals. Only COMPLETED rent payments count.',
      access: ['Staff', 'Tenant'],
      params: leaseId,
      responses: { 200: ok('Balance', S.LeaseBalance) },
      errors: { 404: 'Not found, or no access' },
    }),
  },
  '/leases/{leaseId}/renew': {
    post: op({
      tag: 'Leases',
      summary: 'Renew a lease',
      description:
        'Creates a new lease continuing this one (same unit, tenant, rent and frequency) and marks this one RENEWED.',
      access: ['Staff'],
      params: leaseId,
      body: RenewLeaseSchema,
      responses: { 200: ok('The new lease', S.Lease) },
      errors: {
        400: 'Invalid input, the lease is not renewable in its status, or the new end is not after the current end',
        404: 'Not found, or no access',
      },
    }),
  },
  '/leases/{leaseId}/terminate': {
    put: op({
      tag: 'Leases',
      summary: 'Terminate a lease early',
      description: 'No rent is charged for periods starting after termination.',
      access: ['Staff'],
      params: leaseId,
      responses: { 200: ok('Terminated lease', S.Lease) },
      errors: {
        400: 'Invalid id, or the lease is already terminated',
        404: 'Not found, or no access',
      },
    }),
  },
}

// ---- Lease documents --------------------------------------------------------

const pdf = (what: string) =>
  fileResponse(`${what} (PDF, shown inline)`, ['application/pdf'])

const signingPaths: ZodOpenApiPathsObject = {
  '/leases/{leaseId}/agreement/send': {
    post: op({
      tag: 'Signing',
      summary: 'Send a draft lease for signing',
      description: [
        "Freezes the draft's terms into a new agreement version and emails the tenant.",
        '',
        '- Any version already out for signing is voided',
        '- Editing the draft afterwards voids this version too: send again',
        '- The tenant needs an account (they sign in the app)',
      ].join('\n'),
      access: ['Staff'],
      params: leaseId,
      responses: { 201: ok('Sent', S.Agreement) },
      errors: {
        404: 'Not found, or no access',
        409: 'Not a draft, the tenant has no account, or another active lease overlaps',
      },
    }),
  },
  '/leases/{leaseId}/agreements': {
    get: op({
      tag: 'Signing',
      summary: 'Agreement versions of a lease',
      description: 'Newest first, with who has signed and who signs next.',
      access: ['Staff', 'Tenant'],
      params: leaseId,
      responses: { 200: ok('Versions', z.array(S.Agreement)) },
      errors: { 404: 'Not found, or no access' },
    }),
  },
  '/leases/{leaseId}/agreement/code': {
    post: op({
      tag: 'Signing',
      summary: 'Email me a code to sign',
      description:
        'For the landlord or tenant named in the agreement. The code signs this agreement version only, works once, and expires in 10 minutes. The tenant signs first.',
      access: ['Staff', 'Tenant'],
      params: leaseId,
      responses: { 200: ok('Code sent', S.SigningCodeSent) },
      errors: {
        403: 'You are not a party named in the agreement',
        409: 'Nothing to sign, already signed, or the tenant has not signed yet',
        429: 'A code was sent less than a minute ago',
      },
    }),
  },
  '/leases/{leaseId}/agreement/sign': {
    post: op({
      tag: 'Signing',
      summary: 'Sign the agreement',
      description: [
        'Type your name as it appears in the agreement (middle name optional), give the emailed code, and confirm.',
        '',
        '- When the second party signs, the PDF is rendered once and stored with its SHA-256, and the lease becomes ACTIVE',
        '- Your name, the code, the time, your IP and browser are recorded with the signature',
      ].join('\n'),
      access: ['Staff', 'Tenant'],
      params: leaseId,
      body: SignAgreementSchema,
      responses: { 200: ok('Signed', S.Agreement) },
      errors: {
        400: "Invalid or expired code, the name doesn't match, or no address",
        403: 'You are not a party named in the agreement',
        409: 'Withdrawn, already signed, out of order, or another active lease overlaps',
      },
    }),
  },
  '/leases/{leaseId}/agreement/request-changes': {
    post: op({
      tag: 'Signing',
      summary: 'Ask for changes before signing (tenant)',
      description:
        'Voids the version that was sent and emails the landlord your message. They edit the draft and send again.',
      access: ['Tenant'],
      params: leaseId,
      body: RequestChangesSchema,
      responses: { 200: ok('The voided version', S.Agreement) },
      errors: { 409: 'Nothing to sign, or you already signed' },
    }),
  },
  '/leases/{leaseId}/activate': {
    post: op({
      tag: 'Signing',
      summary: 'Activate a draft signed on paper',
      description:
        'Upload the signed scan first (documents, kind SIGNED_AGREEMENT). Voids any version out for e-signing.',
      access: ['Staff'],
      params: leaseId,
      responses: { 200: ok('The active lease', S.Lease) },
      errors: {
        409: 'Not a draft, no signed scan uploaded, or another active lease overlaps',
      },
    }),
  },
  '/verify/{code}': {
    get: op({
      tag: 'Signing',
      summary: 'Check a signed agreement is genuine',
      description:
        "Public: no login. Compare the PDF's SHA-256 with `sha256`. Rate limited.",
      access: 'public',
      params: VerificationCodeParamSchema,
      responses: { 200: ok('Status', S.AgreementCheck) },
      errors: { 404: 'No agreement has this code' },
    }),
  },
}

const documentPaths: ZodOpenApiPathsObject = {
  '/leases/{leaseId}/agreement': {
    get: op({
      tag: 'Documents',
      summary: 'Tenancy agreement (PDF)',
      description:
        'Generated on request from the lease terms, never stored, so it always matches the lease. Has blank signature lines: print, sign, then upload the signed copy as a SIGNED_AGREEMENT document.',
      access: ['Staff', 'Tenant'],
      params: leaseId,
      responses: { 200: pdf('Tenancy agreement') },
      errors: { 404: 'Not found, or no access' },
    }),
  },
  '/leases/{leaseId}/rent-card': {
    get: op({
      tag: 'Documents',
      summary: 'Rent card (PDF)',
      description:
        'Every completed rent payment on the lease, with totals and the date rent is paid up to. Generated on request.',
      access: ['Staff', 'Tenant'],
      params: leaseId,
      responses: { 200: pdf('Rent card') },
      errors: { 404: 'Not found, or no access' },
    }),
  },
  '/leases/{leaseId}/documents': {
    get: op({
      tag: 'Documents',
      summary: 'Files attached to a lease',
      description: 'Newest first. Removed documents are not listed.',
      access: ['Staff', 'Tenant'],
      params: leaseId,
      responses: { 200: ok('Documents', z.array(S.LeaseDocument)) },
      errors: { 404: 'Not found, or no access' },
    }),
    post: op({
      tag: 'Documents',
      summary: 'Attach a file to a lease',
      description: [
        'Send `multipart/form-data` with the file in a field named `file`.',
        '',
        "- PDF, JPEG or PNG only, judged by the file's content, not its name",
        '- At most 10 MB, and 50 documents per lease',
        "- Stored privately: only this lease's landlord and tenant can download it",
      ].join('\n'),
      access: ['Staff', 'Tenant'],
      params: leaseId,
      bodyContent: {
        'multipart/form-data': {
          schema: {
            type: 'object',
            required: ['file', 'kind'],
            properties: {
              file: {
                ...binary,
                description: 'PDF, JPEG or PNG, at most 10 MB',
              },
              kind: { type: 'string', enum: Object.values(LeaseDocumentKind) },
              title: {
                type: 'string',
                maxLength: 255,
                description: 'Optional label',
              },
            },
          },
        },
      },
      responses: { 201: ok('Attached', S.LeaseDocument) },
      errors: {
        404: 'Lease not found, or no access',
        409: 'The lease already has the maximum number of documents',
        413: 'The file is larger than 10 MB',
        415: 'Not a PDF, JPEG or PNG',
        502: 'File storage failed; safe to retry',
        503: 'File storage is not configured on this server',
      },
    }),
  },
  '/leases/{leaseId}/documents/{documentId}/file': {
    get: op({
      tag: 'Documents',
      summary: 'Download an attached file',
      description:
        'Always sent as a download (Content-Disposition: attachment), never displayed on this domain, because uploaded files can carry scripts.',
      access: ['Staff', 'Tenant'],
      params: LeaseDocumentParamSchema,
      responses: {
        200: fileResponse('The file', [
          'application/pdf',
          'image/jpeg',
          'image/png',
        ]),
      },
      errors: {
        404: 'Not found, removed, or no access',
        502: 'File storage failed; safe to retry',
      },
    }),
  },
  '/leases/{leaseId}/documents/{documentId}': {
    delete: op({
      tag: 'Documents',
      summary: 'Remove a document from a lease',
      description:
        'The landlord can remove any document; a tenant only ones they uploaded. The file is kept on record (it may be evidence) but no longer listed or downloadable.',
      access: ['Staff', 'Tenant'],
      params: LeaseDocumentParamSchema,
      responses: { 204: { description: 'Removed' } },
      errors: {
        403: 'Only the uploader or the landlord can remove this',
        404: 'Not found, or no access',
      },
    }),
  },
}

// ---- Payments & payouts -----------------------------------------------------

const paymentPaths: ZodOpenApiPathsObject = {
  '/payments/checkout': {
    post: op({
      tag: 'Payments',
      summary: 'Start an online payment (Paystack)',
      description: [
        'Flow:',
        '1. Show the tenant `breakdown` (rent + processing fee = total).',
        '2. Redirect them to `authorizationUrl`.',
        '3. When Paystack sends them back, call `GET /payments/verify/{reference}`.',
        '',
        "Money goes straight to the landlord's payout account; the platform never holds it. The tenant pays the processing fee.",
        '',
        'A checkout still unpaid after a day is marked FAILED with failureReason EXPIRED. On a lease that is over (expired, ended early or renewed) the tenant can pay rent they still owe, up to that amount.',
      ].join('\n'),
      access: ['Tenant'],
      body: CheckoutSchema,
      responses: { 201: ok('Checkout started', S.Checkout) },
      errors: {
        404: 'Lease not found, not mine, or still a draft',
        409: "The landlord hasn't set up online payments yet; or the lease has ended and the payment isn't rent, or is more than what is owed",
        502: 'Paystack is unreachable or failed; safe to retry',
        503: 'Online payments are not configured on this server',
      },
    }),
  },
  '/payments/verify/{reference}': {
    get: op({
      tag: 'Payments',
      summary: 'Check an online payment with Paystack',
      description:
        'Call after the tenant returns from Paystack. Safe to repeat. The webhook usually updates the payment first; this is the fallback.',
      access: ['Staff', 'Tenant'],
      params: ReferenceParamSchema,
      responses: { 200: ok('Payment, with its current status', S.Payment) },
      errors: {
        404: 'Not found, or no access',
        502: 'Paystack is unreachable or failed; safe to retry',
        503: 'Online payments are not configured on this server',
      },
    }),
  },
  '/payments/webhooks/paystack': {
    post: op({
      tag: 'Payments',
      summary: 'Paystack webhook (called by Paystack, not by apps)',
      description:
        'Trusted only when the `x-paystack-signature` header (HMAC-SHA512 of the raw body) matches. Idempotent: Paystack retries are harmless.',
      access: 'public',
      responses: {
        200: ok('Received', z.object({ received: z.literal(true) })),
      },
      errors: { 401: 'Bad or missing signature' },
    }),
  },
  '/payments': {
    post: op({
      tag: 'Payments',
      summary: 'Record an offline payment (cash, transfer, MoMo)',
      description:
        'Send a `transactionRef` to make retries safe: the same ref returns the original payment (200) instead of a duplicate.',
      access: ['Staff'],
      body: CreatePaymentSchema,
      responses: {
        201: ok('Recorded', S.Payment),
        200: ok('Already recorded with this transactionRef', S.Payment),
      },
      errors: {
        404: 'Lease not found, or no access',
        409: 'This transactionRef is already used on another lease',
      },
    }),
    get: op({
      tag: 'Payments',
      summary: 'Payments I can see',
      description: 'Staff: payments on leases they manage. Tenant: their own.',
      access: ['Staff', 'Tenant'],
      query: GetPaymentsQuerySchema,
      responses: { 200: ok('Page of payments', S.paged(S.Payment)) },
    }),
  },
  '/payments/{id}': {
    get: op({
      tag: 'Payments',
      summary: 'A payment',
      access: ['Staff', 'Tenant'],
      params: IdParamSchema,
      responses: { 200: ok('Payment', S.Payment) },
      errors: { 404: 'Not found, or no access' },
    }),
  },
  '/payments/{id}/cancel': {
    post: op({
      tag: 'Payments',
      summary: 'Take back a payment recorded by mistake',
      description:
        'It stays on record as CANCELED with the reason, and no longer counts towards rent. The tenant is told, with the reason. Its `transactionRef` is freed, so the payment can be recorded again correctly.',
      access: ['Staff'],
      params: IdParamSchema,
      body: CancelPaymentSchema,
      responses: { 200: ok('Cancelled', S.Payment) },
      errors: {
        404: 'Not found, or no access',
        409: 'Paid online, or not a received payment (already cancelled, pending or failed)',
      },
    }),
  },
  '/payments/{id}/receipt': {
    get: op({
      tag: 'Payments',
      summary: 'Receipt for a payment (PDF)',
      description:
        'Only for completed payments. Shows the amount credited and, for online payments, the processing fee and total paid.',
      access: ['Staff', 'Tenant'],
      params: IdParamSchema,
      responses: { 200: pdf('Receipt') },
      errors: {
        404: 'Not found, or no access',
        409: 'The payment is not completed (pending or failed): no receipt',
      },
    }),
  },
  '/payouts/banks': {
    get: op({
      tag: 'Payouts',
      summary: 'Banks or mobile money providers to pick from',
      access: ['Staff'],
      query: BankListQuerySchema,
      responses: { 200: ok('Providers', z.array(S.Bank)) },
      errors: {
        502: 'Paystack is unreachable or failed; safe to retry',
        503: 'Online payments are not configured on this server',
      },
    }),
  },
  '/payouts/account': {
    get: op({
      tag: 'Payouts',
      summary: 'Where my rent is paid out',
      access: ['Staff'],
      responses: { 200: ok('Payout account', S.PayoutAccount) },
      errors: { 404: 'No payout account set up yet' },
    }),
    put: op({
      tag: 'Payouts',
      summary: 'Set or change where my rent is paid out',
      description:
        'Paystack checks the account and returns its holder name. Until this is set, tenants can only pay offline.',
      access: ['Staff'],
      body: SetPayoutAccountSchema,
      responses: {
        201: ok('Created', S.PayoutAccount),
        200: ok('Updated', S.PayoutAccount),
      },
      errors: {
        400: 'Invalid input, unknown provider, or Paystack rejected the account',
        502: 'Paystack is unreachable or failed; safe to retry',
        503: 'Online payments are not configured on this server',
      },
    }),
  },
}

// ---- Maintenance ------------------------------------------------------------

const maintenancePaths: ZodOpenApiPathsObject = {
  '/maintenance': {
    get: op({
      tag: 'Maintenance',
      summary: 'Requests across complexes I manage',
      description:
        '`filter` matches the description, unit, complex or vendor. `show=open`: waiting, planned or being fixed.',
      access: ['Staff'],
      query: ListMaintenanceQuerySchema,
      responses: {
        200: ok('Page of requests', S.paged(S.MaintenanceListItem)),
      },
    }),
  },
  '/maintenance/units/{unitId}': {
    post: op({
      tag: 'Maintenance',
      summary: 'Report a problem in a unit',
      description:
        'Staff: units they manage. Tenant: units they actively lease.',
      access: ['Staff', 'Tenant'],
      params: unitId,
      body: CreateMaintenanceRequestSchema,
      responses: { 201: ok('Created', S.MaintenanceRequest) },
      errors: { 404: 'Unit not found, or no access' },
    }),
    get: op({
      tag: 'Maintenance',
      summary: 'Requests for a unit',
      description:
        'Staff see every request. A tenant sees only the ones they reported, as in `GET /maintenance/mine`.',
      access: ['Staff', 'Tenant'],
      params: unitId,
      query: PaginationSchema,
      responses: { 200: ok('Page of requests', S.paged(S.MaintenanceRequest)) },
      errors: { 404: 'Unit not found, or no access' },
    }),
  },
  '/maintenance/complexes/{complexId}': {
    get: op({
      tag: 'Maintenance',
      summary: 'Requests for a complex',
      access: ['Staff'],
      params: complexId,
      query: PaginationSchema,
      responses: { 200: ok('Page of requests', S.paged(S.MaintenanceRequest)) },
      errors: { 404: 'Complex not found, or not one I manage' },
    }),
  },
  '/maintenance/mine': {
    get: op({
      tag: 'Maintenance',
      summary: 'Problems I reported (tenant)',
      description:
        'Newest first, also from homes I have left. No prices, and no contact details of the vendor.',
      access: ['Tenant'],
      query: ListMaintenanceQuerySchema,
      responses: { 200: ok('Page of my reports', S.paged(S.MyReport)) },
    }),
  },
  '/maintenance/mine/{id}': {
    get: op({
      tag: 'Maintenance',
      summary: 'A problem I reported (tenant)',
      access: ['Tenant'],
      params: IdParamSchema,
      responses: { 200: ok('My report', S.MyReport) },
      errors: { 404: 'Not found, or somebody else reported it' },
    }),
  },
  '/maintenance/assigned': {
    get: op({
      tag: 'Maintenance',
      summary: 'My jobs (vendor)',
      description:
        "Requests assigned to me, newest first, with the address and the complex's managers to call. No tenant details. `show=open`: not finished; `show=closed`: done or cancelled.",
      access: ['Vendor'],
      query: ListMaintenanceQuerySchema,
      responses: { 200: ok('Page of jobs', S.paged(S.VendorJob)) },
    }),
  },
  '/maintenance/assigned/{id}': {
    get: op({
      tag: 'Maintenance',
      summary: 'One of my jobs (vendor)',
      access: ['Vendor'],
      params: IdParamSchema,
      responses: { 200: ok('Job', S.VendorJob) },
      errors: { 404: 'Not found, or not (or no longer) given to me' },
    }),
  },
  '/maintenance/{id}': {
    get: op({
      tag: 'Maintenance',
      summary: 'A request, with who reported it',
      access: ['Staff'],
      params: IdParamSchema,
      responses: { 200: ok('Request', S.MaintenanceDetail) },
      errors: { 404: 'Not found, or not in a complex I manage' },
    }),
    put: op({
      tag: 'Maintenance',
      summary: 'Update a request (description, status, schedule)',
      description:
        'Only requests in complexes I manage. The person who reported it is told when it is planned, done or cancelled (the vendor too, when cancelled). To give it to a vendor use `POST /maintenance/{id}/assign`.',
      access: ['Staff'],
      params: IdParamSchema,
      body: UpdateMaintenanceRequestSchema,
      responses: { 200: ok('Updated', S.MaintenanceRequest) },
      errors: {
        404: 'Not found, or not in a complex I manage',
        409: 'Already completed or cancelled: its status and date are final',
      },
    }),
  },
  '/maintenance/{id}/assign': {
    post: op({
      tag: 'Maintenance',
      summary: 'Assign a vendor from my list',
      description:
        "The vendor is emailed. Reassigning starts over: the previous vendor's response, date and estimate are cleared. Assigning the same vendor again changes nothing.",
      access: ['Staff'],
      params: IdParamSchema,
      body: AssignVendorSchema,
      responses: { 200: ok('Assigned', S.MaintenanceRequest) },
      errors: {
        404: 'Request not found or not in a complex I manage; or the vendor is not in my list',
        409: 'The request is already completed or cancelled',
      },
    }),
    delete: op({
      tag: 'Maintenance',
      summary: 'Take the request back from its vendor',
      access: ['Staff'],
      params: IdParamSchema,
      responses: { 200: ok('Unassigned', S.MaintenanceRequest) },
      errors: {
        404: 'Not found, or not in a complex I manage',
        409: 'The request is already completed or cancelled',
      },
    }),
  },
  '/maintenance/{id}/photos': {
    post: op({
      tag: 'Maintenance',
      summary: 'Add a photo to a request',
      description: [
        'Send `multipart/form-data` with the photo in a field named `file`.',
        '',
        '- JPEG, PNG or WebP, at most 10 MB and 50 megapixels',
        '- Re-encoded before it is stored: location and other metadata are removed, and it is resized to at most 1600 px',
        '- At most 6 photos per request',
        '- The reporter, the landlords managing the complex and the assigned vendor can add and see them',
      ].join('\n'),
      access: ['Staff', 'Tenant', 'Vendor'],
      params: IdParamSchema,
      bodyContent: {
        'multipart/form-data': {
          schema: {
            type: 'object',
            required: ['file'],
            properties: {
              file: {
                ...binary,
                description: 'JPEG, PNG or WebP, at most 10 MB',
              },
            },
          },
        },
      },
      responses: { 201: ok('Added', S.MaintenancePhoto) },
      errors: {
        404: 'Not found, or not involved in this request',
        409: 'The request was cancelled, or already has 6 photos',
        413: 'Larger than 10 MB, or more than 50 megapixels',
        415: 'Not a JPEG, PNG or WebP photo, or damaged',
        502: 'File storage failed; safe to retry',
      },
    }),
    get: op({
      tag: 'Maintenance',
      summary: "A request's photos, oldest first",
      access: ['Staff', 'Tenant', 'Vendor'],
      params: IdParamSchema,
      responses: { 200: ok('Photos', z.array(S.MaintenancePhoto)) },
      errors: { 404: 'Not found, or not involved in this request' },
    }),
  },
  '/maintenance/{id}/photos/{photoId}': {
    get: op({
      tag: 'Maintenance',
      summary: 'The photo itself (JPEG)',
      description:
        'Shown inline. `size=thumb` gives a 400 px preview for lists. Send the access token like any other call, and display the bytes (e.g. as a blob URL).',
      access: ['Staff', 'Tenant', 'Vendor'],
      params: PhotoParamSchema,
      query: PhotoQuerySchema,
      responses: { 200: fileResponse('The photo', ['image/jpeg']) },
      errors: { 404: 'Not found, or not involved in this request' },
    }),
    delete: op({
      tag: 'Maintenance',
      summary: 'Remove a photo',
      description:
        'Whoever took it, or a landlord managing the complex. The image is erased, not just hidden.',
      access: ['Staff', 'Tenant', 'Vendor'],
      params: PhotoParamSchema,
      responses: { 204: { description: 'Removed' } },
      errors: {
        403: 'Only whoever took it, or the landlord, can remove it',
        404: 'Not found, or not involved in this request',
      },
    }),
  },
  '/maintenance/{id}/vendor-response': {
    post: op({
      tag: 'Maintenance',
      summary: 'Vendor schedules a job, with an estimate',
      description:
        'For a new (PENDING) or already scheduled job: sending it again reschedules. The person who reported it is told the day, and the landlord the day and the price.',
      access: ['Vendor'],
      params: IdParamSchema,
      body: VendorResponseSchema,
      responses: { 200: ok('Scheduled', S.MaintenanceRequest) },
      errors: {
        404: 'Not found, or not assigned to me',
        409: 'In progress, done or cancelled: can no longer be scheduled',
      },
    }),
  },
  '/maintenance/{id}/complete': {
    post: op({
      tag: 'Maintenance',
      summary: 'Vendor marks a job done',
      access: ['Vendor'],
      params: IdParamSchema,
      body: CompleteMaintenanceSchema,
      responses: { 200: ok('Completed', S.MaintenanceRequest) },
      errors: {
        404: 'Not found, or not assigned to me',
        409: 'Not scheduled yet, or already done or cancelled',
      },
    }),
  },
}

const vendorId = IdParamSchema

const vendorPaths: ZodOpenApiPathsObject = {
  '/vendors': {
    post: op({
      tag: 'Vendors',
      summary: 'Add a vendor to my list',
      description:
        'One vendor per email address, shared by every landlord who uses them: if the email is known, that vendor is added to my list as they are (their details are theirs to change). A new vendor with an email gets an invite to set a password.',
      access: ['Staff'],
      body: AddVendorSchema,
      responses: {
        201: ok('New vendor created and added', S.AddVendorResult),
        200: ok('Existing vendor added', S.AddVendorResult),
      },
    }),
    get: op({
      tag: 'Vendors',
      summary: 'My vendors',
      description: '`filter` matches name, specialty, email or phone.',
      access: ['Staff'],
      query: ListVendorsQuerySchema,
      responses: { 200: ok('Page of vendors', S.paged(S.VendorView)) },
    }),
  },
  '/vendors/me': {
    patch: op({
      tag: 'Vendors',
      summary: 'Update my vendor profile',
      access: ['Vendor'],
      body: UpdateMyVendorProfileSchema,
      responses: { 200: ok('Updated', S.VendorView) },
    }),
  },
  '/vendors/{id}': {
    get: op({
      tag: 'Vendors',
      summary: 'A vendor, with the work they did in my complexes',
      access: ['Staff'],
      params: vendorId,
      responses: { 200: ok('Vendor', S.VendorDetail) },
      errors: { 404: 'Not in my list' },
    }),
    delete: op({
      tag: 'Vendors',
      summary: 'Remove a vendor from my list',
      description: 'Their record and past work stay.',
      access: ['Staff'],
      params: vendorId,
      responses: { 200: ok('Removed', S.MessageResponse) },
      errors: {
        404: 'Not in my list',
        409: 'They still have unfinished jobs in my complexes',
      },
    }),
  },
  '/vendors/{id}/invite': {
    post: op({
      tag: 'Vendors',
      summary: 'Send the invite email again',
      access: ['Staff'],
      params: vendorId,
      responses: { 200: ok('Sent', S.InviteSent) },
      errors: {
        400: 'They have no email address',
        404: 'Not in my list',
        409: 'They already have an account',
      },
    }),
  },
}

const notificationPaths: ZodOpenApiPathsObject = {
  '/notifications': {
    get: op({
      tag: 'Notifications',
      summary: 'My notifications, newest first',
      description:
        'Rent reminders, overdue notices, leases ending, payments received and maintenance updates. The same messages are emailed; `meta.unread` is for the badge.',
      access: 'any',
      query: NotificationsQuerySchema,
      responses: { 200: ok('My notifications', S.NotificationList) },
    }),
  },
  '/notifications/{id}/read': {
    post: op({
      tag: 'Notifications',
      summary: 'Mark one as read',
      description:
        'Marking it again changes nothing and returns the same notification.',
      access: 'any',
      params: IdParamSchema,
      responses: { 200: ok('The notification', S.Notification) },
      errors: { 404: "Not found, or someone else's" },
    }),
  },
  '/notifications/read-all': {
    post: op({
      tag: 'Notifications',
      summary: 'Mark all as read',
      access: 'any',
      responses: {
        200: ok('How many were marked', z.object({ marked: z.number().int() })),
      },
    }),
  },
}

const healthPaths: ZodOpenApiPathsObject = {
  '/': {
    get: op({
      tag: 'Health',
      summary: 'Is the API up?',
      access: 'public',
      responses: { 200: ok('Up', S.MessageResponse) },
    }),
  },
  '/health': {
    get: op({
      tag: 'Health',
      summary: 'Health probe: database and email',
      description:
        'For the hosting platform and for operators. Needs no token, Origin or x-client. 503 only when the database is unreachable (restart or replace the instance). A failing email login is `degraded` but still 200: a restart would not fix a wrong password. Error details go to the logs, never here.',
      access: 'public',
      responses: {
        200: ok(
          'Up (ok or degraded)',
          z.object({
            status: z.enum(['ok', 'degraded']),
            database: z.literal('up'),
            email: z.enum(['ok', 'failing', 'unchecked', 'disabled']),
          }),
        ),
        503: ok(
          'Database unreachable',
          z.object({ status: z.literal('down'), database: z.literal('down') }),
        ),
      },
    }),
  },
}

export const paths: ZodOpenApiPathsObject = {
  ...healthPaths,
  ...authPaths,
  ...userPaths,
  ...propertyPaths,
  ...tenantPaths,
  ...leasePaths,
  ...signingPaths,
  ...documentPaths,
  ...paymentPaths,
  ...maintenancePaths,
  ...notificationPaths,
  ...vendorPaths,
}
