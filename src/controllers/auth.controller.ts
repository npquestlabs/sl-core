import { Request, Response } from 'express'
import * as authService from '../services/auth.service'
import * as userService from '../services/user.service'
import {
  AppName,
  sendAccountExistsEmail,
  sendOtpEmail,
  sendPasswordResetEmail,
  sendVerificationEmail,
} from '../util/email'
import { AppError } from '../util/error'
import { generateLinkToken, generateToken, useLinkToken } from '../util/token'
import * as sessionService from '../services/session.service'
import { audit, myActivity } from '../services/audit.service'
import envConfig from '../configs/environment'
import {
  OAuthUserSchema,
  RegisterStageOneSchema,
  RegisterStageTwoSchema,
} from '../schemas/user.schema'
import { z } from 'zod'
import { createOtp, verifyOtp } from '../services/otp.service'
import { logger } from '../configs/logger'
import googleAuthConfig from '../configs/google'
import {
  ChangePasswordSchema,
  RefreshTokenSchema,
  TokenSchema,
} from '../schemas/extras.schema'
import { randomInt } from 'crypto'

// 6-digit code from a cryptographically secure source
const generateOtp = () => randomInt(100000, 1000000).toString()

/**
 * The same answer whether or not the email has an account: otherwise sign-up
 * is a free "does X use Smart Landlord?" lookup. An existing owner gets an
 * email saying so instead of a code.
 */
async function sendSignupCode(email: string) {
  const result: { message: string; otp?: string } = {
    message: 'Verification code sent to email.',
  }
  if (await userService.getUserByEmail(email)) {
    await sendAccountExistsEmail(email)
    return result
  }
  const otp = generateOtp()
  await Promise.all([createOtp(email, otp, 10), sendOtpEmail(email, otp)])
  // Dev and tests only, so sign-up can be finished without an inbox
  if (!envConfig.isProduction) result.otp = otp
  return result
}

/** Which app an emailed link opens: the one asked for, if the user has that role */
function appFor(
  user: { staff?: unknown; tenant?: unknown; vendor?: unknown },
  asked: unknown,
): AppName {
  const roles = (['staff', 'tenant', 'vendor'] as const).filter((r) => user[r])
  return roles.find((r) => r === asked) ?? roles[0] ?? 'staff'
}

const LINK_SENT = 'If an account exists for this email, we sent it a link.'

// Stage One: Accept email, send OTP
export const registerStageOne = async (req: Request, res: Response) => {
  try {
    const { email } = req.body as z.infer<typeof RegisterStageOneSchema>
    return res.status(200).json(await sendSignupCode(email))
  } catch (error) {
    logger.error('Error in registerStageOne:', error)
    if (error instanceof AppError) {
      return res.status(error.statusCode).json({ error: error.message })
    }
    throw error
  }
}

export async function resendVerificationCode(req: Request, res: Response) {
  try {
    const { email } = req.body as z.infer<typeof RegisterStageOneSchema>
    res.status(200).json(await sendSignupCode(email))
  } catch (error) {
    if (error instanceof AppError) {
      logger.error('Error in resendVerificationCode:', error)
      return res.status(error.statusCode).json({ error: error.message })
    }
    throw error
  }
}

// Stage Two: Accept OTP and user data, create user
export const registerStageTwo = async (req: Request, res: Response) => {
  try {
    const { otp, user } = req.body as z.infer<typeof RegisterStageTwoSchema>
    // Checks and consumes the code; wrong guesses are counted and capped
    if (!(await verifyOtp(user.email, otp))) {
      return res
        .status(400)
        .json({ error: 'Invalid or expired verification code' })
    }
    // Create user
    const result = await userService.createUser(user)
    if (!result) {
      throw new AppError('Failed to add user', 500)
    }
    return res.status(201).json(result)
  } catch (error) {
    if (error instanceof AppError) {
      logger.error('Error in registerStageTwo:', error)
      return res.status(error.statusCode).json({ error: error.message })
    }
    throw error
  }
}

export const login = async (req: Request, res: Response) => {
  const { email, password } = req.body
  const console = req.headers['x-client'] ?? null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const result = await authService.loginUser(email, password, console as any)
  res.status(200).json(result)
}

export const forgotPassword = async (req: Request, res: Response) => {
  const { email } = req.body
  const result: { message: string; emailToken?: string } = { message: LINK_SENT }
  const user = await userService.getUserByEmail(
    email,
    {},
    { staff: true, tenant: true, vendor: true },
  )
  if (user) {
    const token = generateLinkToken(user.email)
    await sendPasswordResetEmail(user.email, token, appFor(user, req.headers['x-client']))
    await audit('auth.password_reset_requested', { actorId: user.id })
    if (!envConfig.isProduction) result.emailToken = token
  }
  return res.status(200).json(result)
}

export const updatePassword = async (req: Request, res: Response) => {
  const { password, currentPassword } = req.body as z.infer<
    typeof ChangePasswordSchema
  >
  const userId = req.user?.id
  if (!userId) {
    return res.status(401).json({ error: 'Unauthorized' })
  }
  await userService.updateUserPassword(userId, password, {
    currentPassword,
    sessionId: req.user?.sid,
    method: req.user?.amr,
  })
  return res
    .status(200)
    .json({ message: 'Password updated! Your other devices were signed out.' })
}

export const googleAuth = async (req: Request, res: Response) => {
  const { token: code } = req.body as z.infer<typeof TokenSchema>
  const console = req.headers['x-client'] as 'staff' | 'tenant' | 'vendor'

  // Only the configured origins have a Google client (redirect URI)
  const client = googleAuthConfig.getClient(String(req.get('origin')))
  if (!client) {
    return res.status(400).json({ error: 'Unknown app origin' })
  }

  if (!console) {
    return res.status(400).json({ error: 'x-client header is required' })
  }

  try {
    const { tokens } = await client.getToken(code)
    const idToken = tokens.id_token

    if (!idToken) {
      throw new AppError('Failed to retrieve ID token from Google', 401)
    }

    // Verify the ID token to get user details
    const ticket = await client.verifyIdToken(idToken)

    const payload = ticket.getPayload()

    if (!payload) {
      return res.status(401).json({ error: 'Invalid Google token.' })
    }

    const { email, name, picture: avatarUrl } = payload

    if (!email) {
      return res.status(400).json({ error: 'Email not available from Google' })
    }

    const user = await userService.getUserByEmail(email, {
      avatarUrl: true,
      password: true,
    })

    if (user) {
      const result = await authService.loginWithEmail(email, console, 'google')
      if (!result) {
        res.status(500).json({ error: 'Failed to log in user' })
      }
      return res.status(200).json(result)
    }

    const nameParts = name ? name.split(' ') : []
    const firstName = nameParts[0] || ''
    const lastName = nameParts.length > 1 ? nameParts[nameParts.length - 1] : ''
    const middleName = nameParts.slice(1, -1).join(' ') || undefined

    const newUserInput = OAuthUserSchema.parse({
      email,
      avatarUrl,
      [console]: {
        firstName,
        lastName,
        middleName,
      },
    })

    const token = generateToken('oauth_completion', newUserInput, {
      expiresIn: '24h',
    })

    const result = {
      userPreview: {
        email,
        firstName,
        lastName,
        middleName,
        avatarUrl,
      },
      completionToken: token,
    }

    return res.status(200).json(result)
  } catch (error) {
    logger.error('Error in googleAuth:', error)
    if (error instanceof z.ZodError) {
      return res
        .status(400)
        .json({ error: 'Failed to authenticate with Google' })
    }
    if (error instanceof AppError) {
      return res.status(error.statusCode).json({ error: error.message })
    }
    return res
      .status(500)
      .json({
        error: 'An unexpected error occurred during Google authentication',
      })
  }
}

export const googleAuthCompleteRegistration = async (
  req: Request,
  res: Response,
) => {
  const user = req.body as z.infer<typeof OAuthUserSchema>
  const console = req.headers['x-client'] as 'staff' | 'tenant' | 'vendor'

  if (!console) {
    return res.status(400).json({ error: 'x-client header is required' })
  }

  try {
    const result = await userService.createUser(user, 'google')
    return res.status(201).json(result)
  } catch (error) {
    logger.error('Error in googleAuth:', error)
    if (error instanceof AppError) {
      return res.status(error.statusCode).json({ error: error.message })
    }
    return res
      .status(500)
      .json({ error: 'Error while completing registration' })
  }
}

export const loginWithEmail = async (req: Request, res: Response) => {
  const { token } = req.body as z.infer<typeof TokenSchema>
  const email = await useLinkToken(token)
  const console = req.headers['x-client'] ?? null
  const result = await authService.loginWithEmail(
    email,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    console as any,
    'email_link',
  )
  res.status(200).json(result)
}

export const sendVerificationLink = async (req: Request, res: Response) => {
  const { email } = req.body
  const result: { message: string; emailToken?: string } = { message: LINK_SENT }
  const user = await userService.getUserByEmail(
    email,
    {},
    { staff: true, tenant: true, vendor: true },
  )
  const profile = user && (user.staff ?? user.tenant ?? user.vendor)
  if (user && profile) {
    const token = generateLinkToken(user.email)
    await sendVerificationEmail(
      user.email,
      profile,
      token,
      appFor(user, req.headers['x-client']),
    )
    if (!envConfig.isProduction) result.emailToken = token
  }
  return res.status(200).json(result)
}

// ---- Sessions -------------------------------------------------------------------

export const refresh = async (req: Request, res: Response) => {
  const { refreshToken } = req.body as z.infer<typeof RefreshTokenSchema>
  res.status(200).json(await sessionService.refreshSession(refreshToken))
}

/** Works with an expired access token: the refresh token is the proof */
export const logout = async (req: Request, res: Response) => {
  const { refreshToken } = req.body as z.infer<typeof RefreshTokenSchema>
  await sessionService.logout(refreshToken)
  res.status(204).end()
}

export const logoutAll = async (req: Request, res: Response) => {
  const ended = await sessionService.logoutAll(req.user!.id)
  res.status(200).json({ ended })
}

export const listSessions = async (req: Request, res: Response) => {
  res
    .status(200)
    .json(await sessionService.listSessions(req.user!.id, req.user!.sid))
}

export const revokeSession = async (req: Request, res: Response) => {
  await sessionService.revokeSession(req.user!.id, req.params.id)
  res.status(204).end()
}

export const activity = async (req: Request, res: Response) => {
  res.status(200).json(await myActivity(req.user!.id))
}
