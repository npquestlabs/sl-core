import nodemailer from 'nodemailer'
import { AppError } from './error'
import config from '../configs/environment'
import emailConfig, { emailEnabled } from '../configs/email'
import { logger } from '../configs/logger'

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

const sendEmail = async (mailOptions: nodemailer.SendMailOptions) => {
  if (!emailEnabled) {
    logger.info(
      `[email disabled] to: ${mailOptions.to} | subject: ${mailOptions.subject}`,
    )
    return { success: true, messageId: 'email-disabled' }
  }

  try {
    const info = await emailConfig.transporter.sendMail(mailOptions)

    logger.info('Message sent: %s', info.messageId)

    return { success: true, messageId: info.messageId }
  } catch (error) {
    logger.error('Error sending email:', error)
    throw new AppError(`Failed to send email`, 500)
  }
}

export const sendVerificationEmail = async (
  email: string,
  user: { firstName: string; lastName: string },
  token: string,
  origin: string,
) => {
  const subject = 'Verify Your Email Address'
  const verificationLink = `${origin}/signup?verification=${token}`

  const textBody = `
    Hi ${user.firstName} ${user.lastName},

    Thank you for signing up!

    To activate your account, please verify your email address by clicking on the link below:

    ${verificationLink}

    If you did not create an account, please ignore this email.

    ${config.appName}
  `

  const htmlContent = `
    <p>Hi ${user.firstName} ${user.lastName},</p>
    <p>Thank you for signing up!</p>
    <p>To activate your account, please verify your email address by clicking on the button below:</p>
    <p style="text-align: center;"><a href="${verificationLink}" class="button">Verify Email Address</a></p>
    <p>If the button above doesn't work, you can also copy and paste this link into your web browser:</p>
    <p><a href="${verificationLink}">${verificationLink}</a></p>
    <p>If you did not create an account, please ignore this email.</p>
    <p>Sincerely,<br>${config.appName}</p>
  `

  const htmlBody = generateBaseHtml(subject, htmlContent)

  const mailOptions: nodemailer.SendMailOptions = {
    from: `"${config.appName}" <${config.appEmail}>`,
    to: email,
    subject: subject,
    text: textBody,
    html: htmlBody,
  }

  return sendEmail(mailOptions)
}

export const sendPasswordResetEmail = async (
  email: string,
  token: string,
  origin: string,
) => {
  const subject = 'Password Reset Request'
  const resetLink = `${origin}/reset-password?verification=${token}`
  const expirationMinutes = 10

  const textBody = `
    Hi there,

    You recently requested to reset the password for your account.

    Please click on the link below to reset your password:

    ${resetLink}

    This link is valid for the next ${expirationMinutes} minutes.

    If you did not request a password reset, please ignore this email. Your password will remain unchanged.

    ${config.appName}
  `

  const htmlContent = `
    <p>Hi there,</p>
    <p>You recently requested to reset the password for your account.</p>
    <p>Please click on the button below to reset your password:</p>
     <p style="text-align: center;"><a href="${resetLink}" class="button">Reset Your Password</a></p>
    <p>If the button above doesn't work, you can also copy and paste this link into your web browser:</p>
    <p><a href="${resetLink}">${resetLink}</a></p>
    <p class="warning">Please note: This link is valid for the next ${expirationMinutes} minutes.</p>
    <p>If you did not request a password reset, please ignore this email. Your password will remain unchanged.</p>
    <p>Sincerely,<br>${config.appName}</p>
  `

  const htmlBody = generateBaseHtml(subject, htmlContent)

  const mailOptions: nodemailer.SendMailOptions = {
    from: `"${config.appName}" <${config.appEmail}>`,
    to: email,
    subject: subject,
    text: textBody,
    html: htmlBody,
  }

  return sendEmail(mailOptions)
}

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
  const mailOptions: nodemailer.SendMailOptions = {
    from: `"${config.appName}" <${config.appEmail}>`,
    to: email,
    subject: subject,
    text: textBody,
    html: htmlBody,
  }
  return sendEmail(mailOptions)
}

export const sendTenantInviteEmail = async (
  email: string,
  tenant: { firstName: string },
  landlordName: string,
  token: string,
) => {
  const subject = `${landlordName} invited you to ${config.appName}`
  const inviteLink = `${config.tenantAppUrl}/accept-invite?token=${encodeURIComponent(token)}`

  const textBody = `
    Hi ${tenant.firstName},

    ${landlordName} has added you as a tenant on ${config.appName}.
    Set a password to see your lease, pay rent and report maintenance issues:

    ${inviteLink}

    This link expires in 7 days. If you were not expecting this, you can ignore this email.

    ${config.appName}
  `

  const htmlContent = `
    <p>Hi ${tenant.firstName},</p>
    <p><strong>${landlordName}</strong> has added you as a tenant on ${config.appName}.</p>
    <p>Set a password to see your lease, pay rent and report maintenance issues:</p>
    <p style="text-align: center;"><a href="${inviteLink}" class="button">Accept invitation</a></p>
    <p>If the button above doesn't work, copy and paste this link into your browser:</p>
    <p><a href="${inviteLink}">${inviteLink}</a></p>
    <p>This link expires in 7 days. If you were not expecting this, you can ignore this email.</p>
    <p>Sincerely,<br>${config.appName}</p>
  `

  return sendEmail({
    from: `"${config.appName}" <${config.appEmail}>`,
    to: email,
    subject,
    text: textBody,
    html: generateBaseHtml(subject, htmlContent),
  })
}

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
  `${config.tenantAppUrl}/leases/${encodeURIComponent(leaseId)}/agreement`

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
      href: `${config.vendorAppUrl}/accept-invite?token=${encodeURIComponent(token)}`,
      label: 'Accept invitation',
    },
  )
