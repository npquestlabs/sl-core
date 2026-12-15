import {
  IdType,
  PaymentMethod,
  Prisma,
  RentFrequency,
} from '../../generated/prisma'

export type Money = Prisma.Decimal | string | number

const dateFmt = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC', // the same date whatever server it runs on
})
const shortDateFmt = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
})
const monthFmt = new Intl.DateTimeFormat('en-GB', {
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
})
const dateTimeFmt = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
})

export const formatDate = (d: Date | string | null | undefined) =>
  d ? dateFmt.format(new Date(d)) : '-'
export const formatShortDate = (d: Date | string | null | undefined) =>
  d ? shortDateFmt.format(new Date(d)) : '-'
export const formatMonth = (d: Date | string) => monthFmt.format(new Date(d))
export const formatDateTime = (d: Date | string) =>
  `${dateTimeFmt.format(new Date(d))} GMT`

/** 1500 -> "1,500.00" */
export const formatAmount = (amount: Money) => {
  const [whole, cents] = new Prisma.Decimal(amount).toFixed(2).split('.')
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${cents}`
}

/** 1500 -> "GHS 1,500.00" */
export const formatMoney = (currency: string, amount: Money) =>
  `${currency} ${formatAmount(amount)}`

/** 1500 -> "GHS 1,500": for headline figures where cents are noise */
export const formatMoneyShort = (currency: string, amount: Money) => {
  const d = new Prisma.Decimal(amount)
  return d.isInteger()
    ? `${currency} ${formatAmount(d).slice(0, -3)}`
    : formatMoney(currency, d)
}

export const PERIOD_NOUN: Record<RentFrequency, string> = {
  MONTHLY: 'month',
  QUARTERLY: 'quarter',
  BIANNUAL: 'six months',
  YEARLY: 'year',
}

export const PER_PERIOD: Record<RentFrequency, string> = {
  MONTHLY: 'monthly',
  QUARTERLY: 'quarterly',
  BIANNUAL: 'every 6 months',
  YEARLY: 'yearly',
}

export const METHOD: Record<PaymentMethod, string> = {
  MOBILE_MONEY: 'Mobile money',
  BANK_TRANSFER: 'Bank transfer',
  CARD: 'Card',
  CASH: 'Cash',
}

export const ID_TYPE: Record<IdType, string> = {
  GH_CARD: 'Ghana Card',
  PASSPORT: 'Passport',
  VOTER_ID: "Voter's ID",
  DRIVER_LICENSE: "Driver's licence",
}

/** "Ama Serwaa Mensah" -> "ASM" */
export const initials = (p: {
  firstName: string
  middleName?: string | null
  lastName: string
}) =>
  [p.firstName, p.middleName, p.lastName]
    .filter(Boolean)
    .map((n) => n!.trim()[0]?.toUpperCase() ?? '')
    .join('')
