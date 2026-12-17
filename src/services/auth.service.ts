import bcrypt from 'bcryptjs'
import { AppError, LoginError } from '../util/error'
import * as userService from './user.service'
import { sanitizeUser } from '../util'
import { prisma } from '../configs/prisma'
import { audit } from './audit.service'
import { SignInMethod, startSession } from './session.service'

type Console = 'staff' | 'tenant' | 'vendor' | null

/**
 * Compared against when the email is unknown. Without it, "no such user"
 * answers in 1 ms and "wrong password" in ~80 ms (bcrypt): the delay alone
 * would tell an attacker which emails have accounts.
 */
const DUMMY_HASH = bcrypt.hashSync('no-account-has-this-password', 10)

const wrongDashboard = () =>
  new AppError(
    'Wrong dashboard, kindly visit the correct dashboard to login',
    403,
  )

export const loginUser = async (
  email: string,
  password: string,
  console: Console,
) => {
  const user = await prisma.user.findUnique({
    where: { email },
    include: { staff: true, tenant: true, vendor: true },
  })

  const matches = await bcrypt.compare(password, user?.password ?? DUMMY_HASH)
  if (!user || !user.password || !matches) {
    await audit('auth.login_failed', {
      actorId: user?.id ?? null,
      meta: { email: email.slice(0, 255) },
    })
    throw new LoginError()
  }

  if (console && !user[console]) throw wrongDashboard()

  const sanitizedUser = sanitizeUser(user)
  return {
    message: 'Logged in successfully',
    user: sanitizedUser,
    tokens: await startSession(sanitizedUser, 'password'),
  }
}

/** Log in someone who proved they own the email (link, Google, invite) */
export const loginWithEmail = async (
  email: string,
  console: Console,
  method: SignInMethod,
) => {
  const user = await userService.getUserByEmail(
    email,
    { password: true },
    { staff: true, tenant: true, vendor: true },
  )
  if (!user) {
    throw new AppError('User not found', 404)
  }

  if (console && !user[console]) throw wrongDashboard()

  const sanitizedUser = sanitizeUser(user)
  return {
    message: 'Logged in successfully',
    user: sanitizedUser,
    tokens: await startSession(sanitizedUser, method),
  }
}
