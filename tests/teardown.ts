import { disconnectPrisma, prisma } from '../src/configs/prisma'

export default async () => {
  console.log('\n Jest Global Teardown: Starting...')
  try {
    // Audit records have no foreign key to users (they must outlive them), so
    // deleting test users leaves them behind: remove those of users that no
    // longer exist. Test database only.
    if (process.env.NODE_ENV === 'test') {
      await prisma.$executeRaw`
        DELETE FROM audit_logs a
        WHERE a.actor_id IS NULL
           OR NOT EXISTS (SELECT 1 FROM users u WHERE u.id = a.actor_id)`
      await prisma.usedLinkToken.deleteMany({})
    }
    await disconnectPrisma()
    console.log(' Jest Global Teardown: Completed Successfully.')
  } catch (error) {
    console.error(' Jest Global Teardown: Failed:', error)
    process.exit(1)
  }
}
