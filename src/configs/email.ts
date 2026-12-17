import nodemailer, { type Transporter } from 'nodemailer'
import config from './environment'
import { logger } from './logger'

/**
 * Real emails are sent only when it is safe and possible:
 * - never in tests (tests register random addresses that may belong to real people)
 * - outside production, only when Gmail credentials are configured
 * Otherwise emails are logged to the console instead of sent.
 */
export const emailEnabled =
  config.environment !== 'test' &&
  (config.isProduction || Boolean(config.appEmail && config.appEmailPassword))

const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: config.appEmail,
    pass: config.appEmailPassword,
  },
})

/**
 * Whether email works right now: the startup check sets it, then every send
 * updates it (so it recovers by itself once credentials are fixed).
 */
type EmailHealth = {
  status: 'disabled' | 'unchecked' | 'ok' | 'failing'
  /** The last failure, for operators: never shown to API users */
  error?: string
  since: Date
}
let health: EmailHealth = {
  status: emailEnabled ? 'unchecked' : 'disabled',
  since: new Date(),
}

export const emailHealth = (): Readonly<EmailHealth> => health

export function markEmail(ok: boolean, error?: unknown) {
  const status = ok ? 'ok' : 'failing'
  if (status !== health.status) {
    if (ok) logger.info('Email is working again')
    health = { status, since: new Date() }
  }
  if (!ok)
    health.error = String((error as Error)?.message ?? error).slice(0, 200)
}

/**
 * Checks the email login at startup. Never throws: email is one feature, not
 * the whole API. With bad credentials, sign-up codes and reset links fail
 * (with a 500 that says so), notifications wait in the outbox and retry, and
 * everything else (logins, rent, leases, payments) keeps working.
 */
export async function connectEmail({
  verify = () => transporter.verify(),
  enabled = emailEnabled,
  timeoutMs = 15_000,
}: {
  verify?: () => Promise<unknown>
  enabled?: boolean
  timeoutMs?: number
} = {}): Promise<boolean> {
  if (!enabled) {
    logger.warn('Email sending disabled: emails will be logged to the console')
    return false
  }

  let timer: NodeJS.Timeout | undefined
  try {
    // A firewall that drops SMTP makes verify() hang for minutes: give up first
    await Promise.race([
      verify(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`No answer within ${timeoutMs / 1000}s`)),
          timeoutMs,
        )
      }),
    ])
    markEmail(true)
    logger.info('Email login works: ready to send')
    return true
  } catch (error) {
    markEmail(false, error)
    logger.error(
      `Email login FAILED: sign-up codes, reset links and notices will not be delivered until APP_EMAIL / APP_EMAIL_PASS are fixed. The API keeps running. (${health.error})`,
    )
    return false
  } finally {
    clearTimeout(timer)
  }
}

export default { transporter: transporter as Transporter }
