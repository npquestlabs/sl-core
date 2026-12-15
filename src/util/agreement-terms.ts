/**
 * Everything a tenancy agreement says, in one plain JSON shape.
 *
 * When an agreement is sent for signing, this is computed from the lease and
 * stored on the LeaseAgreement row, frozen. Both parties sign *this*; later
 * edits to the lease, the unit, the complex or anyone's profile don't change
 * it. The draft preview is rendered from the same shape, computed live, so the
 * preview and the signed document can never disagree on layout or wording.
 */
import {
  EarlyTermination,
  IdType,
  Prisma,
  RenewalOption,
  RentFrequency,
  UnitType,
} from '../../generated/prisma'

export type AgreementParty = {
  firstName: string
  middleName: string | null
  lastName: string
  businessName?: string | null
  /** The landlord's document colour when sent (older snapshots don't have it) */
  brandColor?: string | null
  address: string | null
  idType: IdType | null
  idNumber: string | null
  phone: string | null
  email: string | null
}

export type AgreementTerms = {
  leaseId: string
  landlord: AgreementParty
  tenant: AgreementParty
  premises: {
    unitLabel: string
    unitType: UnitType | null
    bedrooms: number | null
    bathrooms: number | null
    features: string[]
    complexName: string
    address: string | null
    cityName: string
  }
  startedAt: string // ISO
  endsAt: string // ISO
  rentAmount: string // decimal as text: JSON numbers can't be trusted with money
  rentCurrency: string
  rentFrequency: RentFrequency
  advanceMonths: number
  noticePeriodDays: number
  depositAmount: string | null
  depositRefundDays: number | null
  lateFeeAmount: string | null
  lateFeeCap: string | null
  maxOccupants: number | null
  utilities: { item: string; payer: 'TENANT' | 'LANDLORD' }[]
  houseRules: string[]
  specialTerms: string | null
  renewal: RenewalOption | null
  earlyTermination: EarlyTermination | null
  inspectionNoticeHours: number | null
}

/** What termsFromLease needs loaded */
export const agreementLeaseInclude = {
  unit: { include: { complex: true } },
  staff: { include: { user: { select: { email: true } } } },
  tenant: { include: { user: { select: { email: true } } } },
} satisfies Prisma.LeaseInclude

export type AgreementLease = Prisma.LeaseGetPayload<{
  include: typeof agreementLeaseInclude
}>

const money = (d: Prisma.Decimal | null) => (d == null ? null : d.toFixed(2))

export function termsFromLease(lease: AgreementLease): AgreementTerms {
  const { staff, tenant, unit } = lease
  return {
    leaseId: lease.id,
    landlord: {
      firstName: staff.firstName,
      middleName: staff.middleName,
      lastName: staff.lastName,
      businessName: staff.businessName,
      brandColor: staff.brandColor,
      address: staff.address,
      idType: staff.idType,
      idNumber: staff.idNumber,
      phone: staff.phone,
      email: staff.user.email,
    },
    tenant: {
      firstName: tenant.firstName,
      middleName: tenant.middleName,
      lastName: tenant.lastName,
      address: tenant.address,
      idType: tenant.idType,
      idNumber: tenant.idNumber,
      phone: tenant.phone,
      // Tenants added by a landlord may have no login yet: use their profile email
      email: tenant.user?.email ?? tenant.email,
    },
    premises: {
      unitLabel: unit.label,
      unitType: unit.type,
      bedrooms: unit.bedrooms,
      bathrooms: unit.bathrooms,
      features: unit.features,
      complexName: unit.complex.name,
      address: unit.complex.address,
      cityName: unit.complex.cityName,
    },
    startedAt: lease.startedAt.toISOString(),
    endsAt: lease.endsAt.toISOString(),
    rentAmount: lease.rentAmount.toFixed(2),
    rentCurrency: lease.rentCurrency,
    rentFrequency: lease.rentFrequency,
    advanceMonths: lease.advanceMonths,
    noticePeriodDays: lease.noticePeriod ?? 30,
    depositAmount: money(lease.depositAmount),
    depositRefundDays: lease.depositRefundDays,
    lateFeeAmount: money(lease.lateFeeAmount),
    lateFeeCap: money(lease.lateFeeCap),
    maxOccupants: lease.maxOccupants,
    utilities: (lease.utilities as AgreementTerms['utilities'] | null) ?? [],
    houseRules: lease.houseRules,
    specialTerms: lease.specialTerms,
    renewal: lease.renewal,
    earlyTermination: lease.earlyTermination,
    inspectionNoticeHours: lease.inspectionNoticeHours,
  }
}

export const partyName = (
  p: Pick<AgreementParty, 'firstName' | 'middleName' | 'lastName'>,
) => [p.firstName, p.middleName, p.lastName].filter(Boolean).join(' ')

const normalise = (s: string) =>
  s.toLowerCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim()

/**
 * Does a typed signature match the party's name? Case, spacing and dots don't
 * matter, and the middle name may be left out. "kofi boateng" signs for
 * "Kofi Yaw Boateng"; "K. Boateng" or someone else's name doesn't.
 */
export function typedNameMatches(typed: string, p: AgreementParty) {
  const t = normalise(typed)
  return (
    t === normalise(partyName(p)) ||
    t === normalise(`${p.firstName} ${p.lastName}`)
  )
}
