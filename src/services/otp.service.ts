import { addMinutes } from 'date-fns'
import { prisma } from '../configs/prisma'

export async function createOtp(
  email: string,
  otp: string,
  expiresInMinutes = 10,
) {
  const expiresAt = addMinutes(new Date(), expiresInMinutes)
  // Old codes must be gone *before* the new one exists: run in order, atomically
  const [, created] = await prisma.$transaction([
    prisma.otp.deleteMany({ where: { email } }),
    prisma.otp.create({ data: { email, otp, expiresAt } }),
  ])
  return created
}

export async function getValidOtp(email: string, otp: string) {
  return prisma.otp.findFirst({
    where: {
      email,
      otp,
      used: false,
      expiresAt: {
        gt: new Date(),
      },
    },
  })
}

export async function markOtpUsed(id: string) {
  return prisma.otp.update({
    where: { id },
    data: { used: true },
  })
}
