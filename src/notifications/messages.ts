/**
 * What each notification says, and what makes it unique (its dedupe key).
 *
 * The key is the heart of it: producers may run again, overlap, or retry, and
 * a key that already exists creates nothing. Pick it as "the event, and who
 * hears about it": rent due on this lease for this period, to this person.
 */
import { NotificationKind, Prisma } from '../../generated/prisma'
import config from '../configs/environment'
import { formatDate, formatMoney } from '../documents/format'

export type Recipient = { userId: string | null; email: string | null }

export type Message = {
  kind: NotificationKind
  /** Unique per event; the recipient is added by notify() */
  key: string
  title: string
  paragraphs: string[]
  link?: string
}

type Money = Prisma.Decimal | string | number

type LeaseRef = {
  id: string
  rentCurrency: string
  unit: { label: string; complex: { name: string } }
}

const place = (l: LeaseRef) => `${l.unit.label}, ${l.unit.complex.name}`
const day = (d: Date) => d.toISOString().slice(0, 10)
const tenantLeaseLink = (leaseId: string) =>
  `${config.tenantAppUrl}/leases/${encodeURIComponent(leaseId)}`

export const rentDueSoon = (
  lease: LeaseRef,
  period: { dueDate: Date; outstanding: Money },
): Message => ({
  kind: NotificationKind.RENT_DUE_SOON,
  key: `rent-due:${lease.id}:${day(period.dueDate)}`,
  title: `Rent of ${formatMoney(lease.rentCurrency, period.outstanding)} is due ${formatDate(period.dueDate)}`,
  paragraphs: [
    `Your rent for ${place(lease)} is due on ${formatDate(period.dueDate)}: ${formatMoney(lease.rentCurrency, period.outstanding)}.`,
    'You can pay in the app by mobile money or card, or pay your landlord directly and ask them to record it.',
  ],
  link: tenantLeaseLink(lease.id),
})

export const rentOverdueToTenant = (
  lease: LeaseRef,
  period: { dueDate: Date },
  overdue: Money,
): Message => ({
  kind: NotificationKind.RENT_OVERDUE,
  key: `rent-overdue:${lease.id}:${day(period.dueDate)}`,
  title: `Your rent is overdue: ${formatMoney(lease.rentCurrency, overdue)}`,
  paragraphs: [
    `Rent for ${place(lease)} that was due on ${formatDate(period.dueDate)} has not been paid in full. You now owe ${formatMoney(lease.rentCurrency, overdue)} in overdue rent.`,
    'Please pay as soon as you can, or speak to your landlord if something is wrong.',
  ],
  link: tenantLeaseLink(lease.id),
})

export const rentOverdueToLandlord = (
  lease: LeaseRef,
  tenantName: string,
  period: { dueDate: Date },
  overdue: Money,
): Message => ({
  kind: NotificationKind.RENT_OVERDUE,
  key: `rent-overdue:${lease.id}:${day(period.dueDate)}`,
  title: `${tenantName} is behind on rent at ${place(lease)}`,
  paragraphs: [
    `Rent due on ${formatDate(period.dueDate)} for ${place(lease)} has not been paid in full. ${tenantName} owes ${formatMoney(lease.rentCurrency, overdue)} in overdue rent.`,
    'You can see every lease in arrears in Smart Landlord.',
  ],
})

export const leaseEnding = (
  lease: LeaseRef & { endsAt: Date },
  audience: 'TENANT' | 'LANDLORD',
  tenantName: string,
): Message => ({
  kind: NotificationKind.LEASE_ENDING,
  key: `lease-ending:${lease.id}`,
  title: `The lease for ${place(lease)} ends on ${formatDate(lease.endsAt)}`,
  paragraphs:
    audience === 'TENANT'
      ? [
          `Your lease for ${place(lease)} ends on ${formatDate(lease.endsAt)}.`,
          'If you want to stay, speak to your landlord about renewing. If you are moving out, agree a date for the final inspection.',
        ]
      : [
          `${tenantName}'s lease for ${place(lease)} ends on ${formatDate(lease.endsAt)}.`,
          'Renew it in Smart Landlord, or plan the move-out inspection.',
        ],
  link: audience === 'TENANT' ? tenantLeaseLink(lease.id) : undefined,
})

export const paymentReceived = (
  lease: LeaseRef,
  payment: { id: string; amount: Money; currency: string; paidAt: Date | null },
): Message => ({
  kind: NotificationKind.PAYMENT_RECEIVED,
  key: `payment-received:${payment.id}`,
  title: `Payment received: ${formatMoney(payment.currency, payment.amount)}`,
  paragraphs: [
    `We have recorded your payment of ${formatMoney(payment.currency, payment.amount)} for ${place(lease)}${payment.paidAt ? ` on ${formatDate(payment.paidAt)}` : ''}.`,
    'Your receipt is in the app.',
  ],
  link: tenantLeaseLink(lease.id),
})

export const paymentCanceled = (
  lease: LeaseRef,
  payment: { id: string; amount: Money; currency: string; paidAt: Date | null },
  reason: string,
): Message => ({
  kind: NotificationKind.PAYMENT_CANCELED,
  key: `payment-canceled:${payment.id}`,
  title: `Payment cancelled: ${formatMoney(payment.currency, payment.amount)}`,
  paragraphs: [
    `Your landlord cancelled the payment of ${formatMoney(payment.currency, payment.amount)} for ${place(lease)}${payment.paidAt ? ` recorded for ${formatDate(payment.paidAt)}` : ''}. It no longer counts, and its receipt is no longer valid.`,
    `Their reason: "${reason}"`,
    'If you did pay this, speak to your landlord.',
  ],
  link: tenantLeaseLink(lease.id),
})

type RequestRef = {
  id: string
  description: string
  unit: { label: string; complex: { name: string } }
}

/** First line of what they wrote, cut short: enough to recognise it */
const gist = (text: string) => {
  const line = text.split('\n')[0].trim()
  return line.length > 80 ? `${line.slice(0, 77)}...` : line
}
const unitName = (r: RequestRef) => `${r.unit.label}, ${r.unit.complex.name}`

export const maintenanceRequested = (
  r: RequestRef,
  reporter: string,
): Message => ({
  kind: NotificationKind.MAINTENANCE_REQUESTED,
  key: `maintenance-requested:${r.id}`,
  title: `New maintenance request at ${unitName(r)}`,
  paragraphs: [
    `${reporter} reported a problem at ${unitName(r)}:`,
    `"${gist(r.description)}"`,
  ],
})

export const maintenanceScheduled = (
  r: RequestRef,
  scheduledFor: Date | null,
): Message => ({
  kind: NotificationKind.MAINTENANCE_SCHEDULED,
  // Rescheduling is news too: the date is part of the event
  key: `maintenance-scheduled:${r.id}:${scheduledFor ? scheduledFor.toISOString() : 'unset'}`,
  title: scheduledFor
    ? `Repair scheduled for ${formatDate(scheduledFor)}`
    : 'Your maintenance request was accepted',
  paragraphs: [
    `Your request at ${unitName(r)} ("${gist(r.description)}") ${scheduledFor ? `is scheduled for ${formatDate(scheduledFor)}` : 'has been accepted by a vendor'}.`,
  ],
})

/** To the landlord: the same visit, with what it will cost them */
export const maintenanceQuoted = (
  r: RequestRef,
  vendor: string,
  quote: { scheduledFor: Date; cost: number },
): Message => ({
  kind: NotificationKind.MAINTENANCE_SCHEDULED,
  key: `maintenance-quoted:${r.id}:${quote.scheduledFor.toISOString()}:${quote.cost}`,
  title: `${vendor} will come on ${formatDate(quote.scheduledFor)} for ${formatMoney('GHS', quote.cost)}`,
  paragraphs: [
    `${vendor} answered about the repair at ${unitName(r)} ("${gist(r.description)}").`,
    `Visit: ${formatDate(quote.scheduledFor)}. Price: ${formatMoney('GHS', quote.cost)}.`,
    'If you do not agree, speak to them before the visit, or give the repair to somebody else in Smart Landlord.',
  ],
})

export const maintenanceCompleted = (r: RequestRef): Message => ({
  kind: NotificationKind.MAINTENANCE_COMPLETED,
  key: `maintenance-completed:${r.id}`,
  title: `Maintenance at ${unitName(r)} is done`,
  paragraphs: [
    `The repair at ${unitName(r)} ("${gist(r.description)}") has been marked as completed.`,
    'If the problem is not fixed, report it again in the app.',
  ],
})

export const maintenanceCanceled = (
  r: RequestRef,
  audience: 'REPORTER' | 'VENDOR',
): Message => ({
  kind: NotificationKind.MAINTENANCE_CANCELED,
  key: `maintenance-canceled:${r.id}`,
  title: `The repair at ${unitName(r)} was cancelled`,
  paragraphs: [
    `The request at ${unitName(r)} ("${gist(r.description)}") was cancelled by the landlord.`,
    audience === 'VENDOR'
      ? 'You no longer need to do this job.'
      : 'If the problem is still there, speak to your landlord.',
  ],
})

export const maintenanceAssigned = (
  r: RequestRef,
  assignedAt: Date,
): Message => ({
  kind: NotificationKind.MAINTENANCE_ASSIGNED,
  // Each assignment is news, including being given the same job again later
  key: `maintenance-assigned:${r.id}:${assignedAt.toISOString()}`,
  title: `New job at ${unitName(r)}`,
  paragraphs: [
    `You have been asked to handle a problem at ${unitName(r)}:`,
    `"${gist(r.description)}"`,
    'Open Smart Landlord to schedule a visit and give a cost estimate.',
  ],
  link: `${config.vendorAppUrl}/dashboard/jobs/${encodeURIComponent(r.id)}`,
})
