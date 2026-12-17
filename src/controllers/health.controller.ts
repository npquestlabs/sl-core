import type { Request, Response } from 'express'
import { prisma } from '../configs/prisma'
import { emailHealth } from '../configs/email'

/**
 * For the platform's health probe and for people. 503 only when the database
 * is unreachable (restart or replace this instance). A broken email login is
 * "degraded": restarting wouldn't fix a wrong password, so it stays 200.
 */
export async function health(_req: Request, res: Response) {
  const database = await prisma.$queryRaw`SELECT 1`.then(
    () => 'up' as const,
    () => 'down' as const,
  )
  const email = emailHealth().status
  const status =
    database === 'down' ? 'down' : email === 'failing' ? 'degraded' : 'ok'
  res
    .status(database === 'down' ? 503 : 200)
    .set('Cache-Control', 'no-store')
    .json({ status, database, email })
}
