/**
 * Money in words, as contracts and receipts write it:
 * 1500.5 GHS -> "One thousand five hundred Ghana cedis and fifty pesewas".
 */
import { Prisma } from '../../generated/prisma'

const ONES = [
  '',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
]
const TENS = [
  '',
  '',
  'twenty',
  'thirty',
  'forty',
  'fifty',
  'sixty',
  'seventy',
  'eighty',
  'ninety',
]
const SCALES: [number, string][] = [
  [1e9, 'billion'],
  [1e6, 'million'],
  [1e3, 'thousand'],
]

function underThousand(n: number): string {
  const parts: string[] = []
  if (n >= 100) {
    parts.push(`${ONES[Math.floor(n / 100)]} hundred`)
    n %= 100
    if (n) parts.push('and')
  }
  if (n >= 20) {
    parts.push(TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : ''))
  } else if (n) {
    parts.push(ONES[n])
  }
  return parts.join(' ')
}

/** Whole numbers below a trillion, in British English ("one hundred and five") */
export function numberInWords(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n >= 1e12) {
    throw new RangeError(`Can't write ${n} in words`)
  }
  if (n === 0) return 'zero'
  const parts: string[] = []
  for (const [size, name] of SCALES) {
    if (n >= size) {
      parts.push(`${underThousand(Math.floor(n / size))} ${name}`)
      n %= size
    }
  }
  if (n) {
    // "one thousand and five", but "one thousand two hundred"
    if (parts.length && n < 100) parts.push('and')
    parts.push(underThousand(n))
  }
  return parts.join(' ')
}

const CURRENCIES: Record<string, [string, string]> = {
  GHS: ['Ghana cedis', 'pesewas'],
}

export function amountInWords(
  amount: Prisma.Decimal | string | number,
  currency = 'GHS',
): string {
  const [whole, minor] = new Prisma.Decimal(amount)
    .toFixed(2)
    .split('.')
    .map(Number)
  const [major, sub] = CURRENCIES[currency] ?? [currency, 'cents']
  let text = `${numberInWords(whole)} ${major}`
  if (minor) text += ` and ${numberInWords(minor)} ${sub}`
  return text.charAt(0).toUpperCase() + text.slice(1)
}
