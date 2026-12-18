import type { Request, Response } from 'express'
import { prisma } from '../configs/prisma'
import { emailHealth } from '../configs/email'
import { pdfHealth } from '../documents/renderer'

/**
 * For the platform's health probe and for people. 503 only when the database
 * is unreachable (restart or replace this instance). A broken email login or
 * PDF renderer is "degraded": a restart wouldn't fix a wrong password or a
 * missing setting, so it stays 200 and the rest of the API keeps serving.
 */
export async function health(_req: Request, res: Response) {
  const database = await prisma.$queryRaw`SELECT 1`.then(
    () => 'up' as const,
    () => 'down' as const,
  )
  const email = emailHealth().status
  const pdf = pdfHealth().status
  const broken = email === 'failing' || pdf === 'failing' || pdf === 'missing'
  const status = database === 'down' ? 'down' : broken ? 'degraded' : 'ok'
  res
    .status(database === 'down' ? 503 : 200)
    .set('Cache-Control', 'no-store')
    .json({ status, database, email, pdf })
}
