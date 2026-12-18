import { app, port } from './configs/server'
import { connectPrisma, prisma } from './configs/prisma'
import config from './configs/environment'
import { logger } from './configs/logger'
import { connectEmail } from './configs/email'
import { checkPdfRenderer } from './documents/renderer'
import { JobRunner } from './jobs/runner'
import { JOBS } from './jobs/jobs'

const jobs = new JobRunner(JOBS)

// Without the database nothing works: stop, so the platform restarts us.
// Email is one feature: a bad password is logged loudly (and shown on
// /api/v1/health) but must not take logins, rent and payments down with it.
connectPrisma()
  .then(() => {
    logger.info('Connected to the database')
    if (config.jobsEnabled) {
      jobs
        .start()
        .catch((e) => logger.error('Background jobs did not start', e))
    }
  })
  .catch((error) => {
    logger.error('Cannot reach the database, stopping:', error)
    process.exit(1)
  })
void connectEmail()
void checkPdfRenderer()

const server = app.listen(port, () => {
  logger.info(`Server is running on ${config.port}`)
  logger.info(
    `Documentation is live on http://localhost:${config.port}/api/v1/docs`,
  )
})

process.on('exit', () => {
  logger.info('Exiting Server...')
  return prisma.$disconnect()
})

server.on('error', (error) => {
  logger.error('Express server error:', error.message)

  prisma.$disconnect()

  process.exit(1)
})
;['SIGINT', 'SIGTERM'].forEach((signal) => {
  process.on(signal, () => {
    logger.info(`Received ${signal}. Shutting down gracefully...`)

    // No new job runs from now; one already running finishes before the
    // database goes (cut off, its claim would hold the job for minutes)
    const jobsStopped = jobs.stop()
    server.close(() => {
      logger.info('Express server closed')

      void jobsStopped.finally(() => {
        prisma.$disconnect()

        process.exit(0)
      })
    })
  })
})
