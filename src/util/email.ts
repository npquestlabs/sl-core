import type { SendMailOptions } from 'nodemailer'
import { AppError } from './error'
import config from '../configs/environment'
import emailConfig, { emailEnabled, markEmail } from '../configs/email'
import { logger } from '../configs/logger'
import { LINK_TOKEN_MINUTES } from './token'

const generateBaseHtml = (subject: string, contentHtml: string) => {
  return `
      <!DOCTYPE html>
      <html>
      <head>
        <title>${subject}</title>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <style>
          body {
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol";
            line-height: 1.6;
            color: #333;
            margin: 0;
            padding: 0;
            background-color: #f4f4f4;
          }
          .container {
            margin: 20px auto;
            padding: 20px;
            border: 1px solid #ddd;
            border-radius: 8px;
            max-width: 600px;
            background-color: #fff;
            box-shadow: 0 2px 4px rgba(0,0,0,0.1);
          }
          h2 {
            color: #555;
            border-bottom: 1px solid #eee;
            padding-bottom: 10px;
            margin-top: 0;
          }
          p {
            margin-bottom: 15px;
          }
          a {
            color: #007bff;
            text-decoration: none;
          }
          a:hover {
            text-decoration: underline;
          }
          .button {
            display: inline-block;
            background-color: #007bff;
            color: white !important; /* !important for email clients */
            padding: 10px 20px;
            text-decoration: none;
            border-radius: 5px;
            font-weight: bold;
          }
           .button:hover {
               background-color: #0056b3;
           }
          .footer {
            margin-top: 20px;
            font-size: 0.9em;
            color: #777;
            border-top: 1px solid #eee;
            padding-top: 10px;
            text-align: center;
          }
          .warning {
              color: #c0392b;
              font-weight: bold;
          }
        </style>
      </head>
      <body>
        <div class="container">
          <h2>${subject}</h2>
          ${contentHtml}
          <div class="footer">
            <p>This email was sent from ${config.appName}.</p>
             ${
               config.appName
                 ? `<p>&copy; ${new Date().getFullYear()} ${
                     config.appName
                   }. All rights reserved.</p>`
                 : ''
             }
          </div>
        </div>
      </body>
      </html>
    `
}

type Captured = Pick<SendMailOptions, 'to' | 'subject' | 'text' | 'html'>
let sink: ((mail: Captured) => void) | undefined

/** Tests: receive every email instead of sending it. Pass nothing to stop. */
export function captureEmails(fn?: (mail: Captured) => void) {
  sink = fn
}

const sendEmail = async (mailOptions: SendMailOptions) => {
  if (sink) {
    sink(mailOptions)
    return { success: true, messageId: 'captured' }
  }
  if (!emailEnabled) {
    logger.info(
      `[email disabled] to: ${mailOptions.to} | subject: ${mailOptions.subject}`,
    )
    return { success: true, messageId: 'email-disabled' }
  }

  try {
    const info = await emailConfig.transporter.sendMail(mailOptions)
    markEmail(true)

    logger.info('Message sent: %s', info.messageId)

    return { success: true, messageId: info.messageId }
  } catch (error) {
    markEmail(false, error)
    logger.error('Error sending email:', error)
    throw new AppError(`Failed to send email`, 500)
  }
}

export type AppName = 'staff' | 'tenant' | 'vendor'

/**
 * Where emailed links point: the configured app for that kind of user. Never
 * the request's Origin header, which any script can set: a reset link built
 * from it would deliver a working login token to whoever sent the request.
 */
export function appUrl(app: AppName): string {
  // Production refuses to start without these (env.schema)
  return {
    staff: config.staffAppUrl,
    tenant: config.tenantAppUrl,
    vendor: config.vendorAppUrl,
  }[app]
}

const linkTo = (app: AppName, path: string, token: string) =>
  `${appUrl(app)}${path}?verification=${encodeURIComponent(token)}`

/** A sign-in link (the "email me a link" option) */
export const sendVerificationEmail = (
  email: string,
  user: { firstName: string },
  token: string,
  app: AppName,
) =>
  sendSimple(
    email,
    `Sign in to ${config.appName}`,
    [
      `Hi ${user.firstName},`,
      `Use the button below to sign in. The link works once and expires in ${LINK_TOKEN_MINUTES} minutes.`,
      'If you did not ask for this, ignore this email: nobody can sign in without the link.',
    ],
    { href: linkTo(app, '/signup', token), label: 'Sign in' },
  )

export const sendPasswordResetEmail = (
  email: string,
  token: string,
  app: AppName,
) =>
  sendSimple(
    email,
    'Reset your password',
    [
      'You asked to reset the password for your account.',
      `The link works once and expires in ${LINK_TOKEN_MINUTES} minutes.`,
      'If you did not ask for this, ignore this email. Your password stays the same.',
    ],
    {
      href: linkTo(app, '/reset-password', token),
      label: 'Reset your password',
    },
  )

/**
 * Someone tried to sign up with an address that already has an account. The
 * API answers them exactly as for a new address; only the owner learns more.
 */
export const sendAccountExistsEmail = (email: string) =>
  sendSimple(email, `You already have a ${config.appName} account`, [
    'Someone, probably you, tried to create an account with this email address. You already have one.',
    'Sign in instead, or use "Forgot password" if you can\'t remember it.',
    "If this wasn't you, you can ignore this email: no account was changed.",
  ])

export const sendPasswordChangedEmail = (email: string) =>
  sendSimple(email, 'Your password was changed', [
    `The password for your ${config.appName} account was just changed, and your other devices were signed out.`,
    "If this wasn't you, reset your password now and contact support.",
  ])

export const sendOtpEmail = async (email: string, otp: string) => {
  const subject = 'Your Verification Code'
  const expirationMinutes = 10
  const textBody = `
    Your verification code is: ${otp}

    This code is valid for the next ${expirationMinutes} minutes.
    If you did not request this, please ignore this email.
    ${config.appName}
  `
  const htmlContent = `
    <p>Your verification code is:</p>
    <p style="font-size:2em; font-weight:bold; text-align:center;">${otp}</p>
    <p>This code is valid for the next ${expirationMinutes} minutes.</p>
    <p>If you did not request this, please ignore this email.</p>
    <p>Sincerely,<br>${config.appName}</p>
  `
  const htmlBody = generateBaseHtml(subject, htmlContent)
  const mailOptions: SendMailOptions = {
    from: `"${config.appName}" <${config.appEmail}>`,
    to: email,
    subject: subject,
    text: textBody,
    html: htmlBody,
  }
  return sendEmail(mailOptions)
}

/** A landlord added a tenant who has no account yet (names escaped by sendSimple) */
export const sendTenantInviteEmail = (
  email: string,
  tenant: { firstName: string },
  landlordName: string,
  token: string,
) =>
  sendSimple(
    email,
    `${landlordName} invited you to ${config.appName}`,
    [
      `Hi ${tenant.firstName},`,
      `${landlordName} has added you as a tenant on ${config.appName}. Set a password to see your lease, pay rent and report maintenance issues.`,
      'This link expires in 7 days. If you were not expecting this, you can ignore this email.',
    ],
    {
      href: `${appUrl('tenant')}/accept-invite?token=${encodeURIComponent(token)}`,
      label: 'Accept invitation',
    },
  )

// ---- Tenancy agreement signing ------------------------------------------------

/** Names and messages come from users: never put them into HTML raw */
const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ]!,
  )

function sendSimple(
  to: string,
  subject: string,
  paragraphs: string[],
  link?: { href: string; label: string },
) {
  const text = [
    ...paragraphs,
    link ? `${link.label}: ${link.href}` : '',
    config.appName,
  ]
    .filter(Boolean)
    .join('\n\n')
  const html = generateBaseHtml(
    esc(subject),
    paragraphs.map((p) => `<p>${esc(p)}</p>`).join('') +
      (link
        ? `<p style="text-align: center;"><a href="${esc(link.href)}" class="button">${esc(link.label)}</a></p>`
        : '') +
      `<p>${esc(config.appName)}</p>`,
  )
  return sendEmail({
    from: `"${config.appName}" <${config.appEmail}>`,
    to,
    subject,
    text,
    html,
  })
}

const signLink = (leaseId: string) =>
  `${appUrl('tenant')}/leases/${encodeURIComponent(leaseId)}/agreement`

export const sendAgreementToSignEmail = (
  to: string,
  tenantFirstName: string,
  landlordName: string,
  premises: string,
  leaseId: string,
) =>
  sendSimple(
    to,
    `${landlordName} sent you a tenancy agreement to sign`,
    [
      `Hi ${tenantFirstName},`,
      `${landlordName} has sent you the tenancy agreement for ${premises}. Read it, then sign it in the app with a code we email you, or ask for changes.`,
    ],
    { href: signLink(leaseId), label: 'Read and sign' },
  )

export const sendSigningCodeEmail = (
  to: string,
  code: string,
  premises: string,
) =>
  sendSimple(to, 'Your code to sign the tenancy agreement', [
    `Your code to sign the tenancy agreement for ${premises} is ${code}.`,
    'It works once, for this agreement only, and expires in 10 minutes. If you did not ask to sign anything, ignore this email and tell your landlord.',
  ])

export const sendAgreementSignedByTenantEmail = (
  to: string,
  tenantName: string,
  premises: string,
) =>
  sendSimple(to, `${tenantName} signed the tenancy agreement`, [
    `${tenantName} has signed the tenancy agreement for ${premises}.`,
    'Countersign it in Smart Landlord to make the lease active.',
  ])

export const sendAgreementCompletedEmail = (
  to: string,
  premises: string,
  leaseId: string,
) =>
  sendSimple(
    to,
    'Your tenancy agreement is signed',
    [
      `Both parties have signed the tenancy agreement for ${premises}. The lease is now active.`,
      'Download your copy any time. It carries a code anyone can use to check it is genuine.',
    ],
    { href: signLink(leaseId), label: 'View the agreement' },
  )

export const sendChangesRequestedEmail = (
  to: string,
  tenantName: string,
  premises: string,
  message: string,
) =>
  sendSimple(to, `${tenantName} asked for changes to the tenancy agreement`, [
    `${tenantName} asked for changes to the tenancy agreement for ${premises} before signing:`,
    `"${message}"`,
    'The agreement they were sent is now void. Edit the draft lease and send it again.',
  ])

/** Notifications from the outbox (see notification.service); text is escaped here */
export const sendNotificationEmail = (
  to: string,
  subject: string,
  paragraphs: string[],
  link?: { href: string; label: string },
) => sendSimple(to, subject, paragraphs, link)

/** A landlord added a vendor who has no account yet (names escaped by sendSimple) */
export const sendVendorInviteEmail = (
  to: string,
  firstName: string,
  landlordName: string,
  token: string,
) =>
  sendSimple(
    to,
    `${landlordName} added you as a vendor on ${config.appName}`,
    [
      `Hi ${firstName},`,
      `${landlordName} has added you to their list of vendors on ${config.appName}. Set a password to see the jobs they send you, schedule visits and mark work as done.`,
      'This link expires in 7 days. If you were not expecting this, you can ignore this email.',
    ],
    {
      href: `${appUrl('vendor')}/accept-invite?token=${encodeURIComponent(token)}`,
      label: 'Accept invitation',
    },
  )
