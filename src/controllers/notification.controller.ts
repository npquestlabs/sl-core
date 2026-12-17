import { Request, Response } from 'express'
import * as notificationService from '../services/notification.service'
import { NotificationsQuery } from '../schemas/notification.schema'

export const listMine = async (req: Request, res: Response) => {
  const { unread, page, limit } = req.query as unknown as NotificationsQuery
  res.json(
    await notificationService.listMine(req.user!.id, {
      unread,
      page,
      limit: Math.min(limit, 100),
    }),
  )
}

export const markRead = async (req: Request, res: Response) =>
  res.json(await notificationService.markRead(req.user!.id, req.params.id))

export const markAllRead = async (req: Request, res: Response) =>
  res.json(await notificationService.markAllRead(req.user!.id))
