import { faker } from '@faker-js/faker'
import { prisma } from '../src/configs/prisma'
import { createOtp, getValidOtp } from '../src/services/otp.service'

const prefix = `otp_testrun_${faker.string.alphanumeric(6).toLowerCase()}`

afterAll(async () => {
  await prisma.otp.deleteMany({ where: { email: { startsWith: prefix } } })
  await prisma.$disconnect()
})

describe('OTP service', () => {
  it('a freshly created code is always valid (no race with deleting old codes)', async () => {
    const lost: number[] = []
    for (let i = 0; i < 40; i++) {
      const email = `${prefix}_${i}@test.local`
      await createOtp(email, '111111') // an older code for the same email
      await createOtp(email, '222222')
      if (!(await getValidOtp(email, '222222'))) lost.push(i)
    }
    expect(lost).toEqual([])
  })

  it('requesting a new code invalidates the old one', async () => {
    const email = `${prefix}_replace@test.local`
    await createOtp(email, '333333')
    await createOtp(email, '444444')
    expect(await getValidOtp(email, '333333')).toBeNull()
    expect(await getValidOtp(email, '444444')).not.toBeNull()
  })
})
