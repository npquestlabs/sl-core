import { prisma } from '../configs/prisma'
import bcrypt from 'bcryptjs'
import { AppError, ServerError } from '../util/error'
import { z } from 'zod'
import { BaseUserSchema, UpdateUserSchema } from '../schemas/user.schema'
import { Prisma } from '../../generated/prisma'
import { sanitizeUser } from '../util'
import { LINK_TOKEN_MINUTES } from '../util/token'
import { sendPasswordChangedEmail } from '../util/email'
import { audit } from './audit.service'
import { endOtherSessions, SignInMethod, startSession } from './session.service'

export const createUser = async (
  data: z.infer<typeof BaseUserSchema>,
  method: SignInMethod = 'signup',
) => {
  if (data.password) {
    data.password = await bcrypt.hash(data.password, 10)
  }
  const { staff, tenant, vendor, ...userData } = data

  // A landlord may already have added this person as a tenant (no login yet):
  // claim that record so they see the leases already attached to it.
  const unclaimedTenant = tenant
    ? await prisma.tenant.findFirst({
        where: {
          userId: null,
          deletedAt: null,
          email: { equals: data.email, mode: 'insensitive' },
        },
        orderBy: { createdAt: 'asc' },
      })
    : null

  const createdUser = await prisma.user.create({
    data: {
      ...userData,

      staff: {
        ...(staff && {
          create: {
            ...staff,
          },
        }),
      },
      tenant: {
        ...(tenant &&
          (unclaimedTenant
            ? { connect: { id: unclaimedTenant.id } }
            : { create: { ...tenant, email: data.email } })),
      },
      vendor: {
        ...(vendor && {
          create: {
            ...vendor,
          },
        }),
      },
    },
    omit: {
      password: true,
    },
    include: {
      staff: true,
      tenant: true,
      vendor: true,
    },
  })

  if (!createdUser) {
    throw new ServerError('Unable to create user')
  }

  const sanitizedUser = sanitizeUser(createdUser)

  return {
    message: 'Registered successfully',
    user: sanitizedUser,
    tokens: await startSession(sanitizedUser, method),
  }
}

export const updateUser = async (
  id: string,
  data: z.infer<typeof UpdateUserSchema>,
) => {
  const user = await prisma.user.update({
    where: { id },
    data: {
      ...data,
    },
    omit: {
      password: true,
    },
  })

  return user ?? null
}

export const getUserWithPopulatedData = async (id: string) => {
  const user = await prisma.user.findUnique({
    where: { id },
    omit: {
      password: true,
    },
    include: {
      staff: {
        omit: {
          userId: true,
        },
      },
      tenant: {
        omit: {
          userId: true,
        },
      },
      vendor: {
        omit: {
          userId: true,
        },
      },
    },
  })

  return user ?? null
}

export const getUserById = async (id: string) => {
  const user = await prisma.user.findUnique({
    where: { id },
    omit: {
      password: true,
    },
  })

  return user ?? null
}

export const getUserByEmail = async (
  email: string,
  omit: Prisma.UserOmit = {},
  include: Prisma.UserInclude = {},
) => {
  const user = await prisma.user.findUnique({
    where: { email },
    omit: {
      ...omit,
      password: true,
    },
    include,
  })

  return user ?? null
}

/**
 * Changing a password proves you know the current one. A stolen access token
 * alone must not be enough to lock the owner out. Exceptions: no password yet
 * (Google sign-up), or a session that was just opened from an emailed link
 * (that is the "forgot password" flow; owning the inbox is the proof).
 */
async function mayChangePassword(
  user: { password: string | null },
  currentPassword: string | undefined,
  session: { id?: string; method?: string },
) {
  if (!user.password) return
  if (session.method === 'email_link' && session.id) {
    const s = await prisma.session.findUnique({ where: { id: session.id } })
    const fresh =
      Date.now() - (s?.createdAt.getTime() ?? 0) < LINK_TOKEN_MINUTES * 60_000
    if (s && !s.revokedAt && fresh) return
  }
  if (!currentPassword) {
    throw new AppError('Enter your current password', 400)
  }
  if (!(await bcrypt.compare(currentPassword, user.password))) {
    throw new AppError('Current password is incorrect', 400)
  }
}

export const updateUserPassword = async (
  userId: string,
  password: string,
  opts: {
    currentPassword?: string
    sessionId?: string
    method?: string
  } = {},
) => {
  const updatedUser = await prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({
      where: { id: userId },
    })

    if (!user) {
      throw new AppError('User not found', 404)
    }

    await mayChangePassword(user, opts.currentPassword, {
      id: opts.sessionId,
      method: opts.method,
    })

    if (user.password && (await bcrypt.compare(password, user.password))) {
      throw new AppError(
        'New password cannot be the same as the old password',
        400,
      )
    }

    password = await bcrypt.hash(password, 10)

    const updated = await tx.user.update({
      where: { id: userId },
      data: {
        password,
      },
      omit: {
        password: true,
      },
    })

    // Whoever else is signed in (perhaps the reason for the change) is out
    await endOtherSessions(userId, opts.sessionId, tx)
    await audit('auth.password_changed', { actorId: userId }, tx)

    return updated
  })

  await sendPasswordChangedEmail(updatedUser.email)
  return updatedUser
}
