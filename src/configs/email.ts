import nodemailer from 'nodemailer'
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

export async function connectEmail() {
  if (!emailEnabled) {
    logger.warn('Email sending disabled: emails will be logged to the console')
    return true
  }

  const result = await transporter.verify()
  if (result) {
    console.log('Email transporter is ready to send emails')
  } else {
    console.error('Error setting up email transporter')
  }

  return result
}

export default { transporter }
