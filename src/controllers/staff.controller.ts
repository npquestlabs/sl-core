import { Request, Response } from 'express'
import * as staffService from '../services/staff.service'
import { logger } from '../configs/logger'

export const updateStaff = async (req: Request, res: Response) => {
  try {
    const user = req.user
    if (!user) {
      return res.status(401).json({ error: 'Unauthorized' })
    }

    if (!user.staff) {
      return res.status(403).json({ error: 'Permission denied' })
    }
    const staff = await staffService.updateStaff(user.staff.id, req.body)
    res.status(200).json(staff)
  } catch (error) {
    logger.error('Error updating staff:', error)
    res.status(500).json({ error: 'Failed to update staff' })
  }
}

export const getStaffSummary = async (req: Request, res: Response) => {
  try {
    const user = req.user
    if (!user) {
      return res.status(401).json({ error: 'Unauthorized' })
    }

    if (!user.staff) {
      return res.status(403).json({ error: 'Permission denied' })
    }
    const summary = await staffService.getSummary(user.staff.id)
    res.json(summary)
  } catch (error) {
    logger.error('Error fetching staff summary:', error)
    res.status(500).json({ error: 'Failed to fetch summary' })
  }
}

export const getCurrentUser = async (req: Request, res: Response) => {
  try {
    const user = req.user
    if (!user) {
      return res.status(401).json({ error: 'Unauthorized' })
    }

    if (!user.staff) {
      return res.status(403).json({ error: 'Permission denied' })
    }
    const staff = await staffService.getStaffWithPopulatedUser(user.staff.id)
    res.status(200).json(staff)
  } catch (error) {
    logger.error('Error getting current staff user:', error)
    res.status(500).json({ error: 'Failed to get current user' })
  }
}

/** PUT /staff/me/logo: multipart field "file", PNG or JPEG up to 2 MB */
export const uploadLogo = async (req: Request, res: Response) => {
  const result = await staffService.setLogo(
    req.user!.staff!.id,
    req.file!.buffer,
  )
  res.status(200).json(result)
}

export const getLogo = async (req: Request, res: Response) => {
  const { data, contentType } = await staffService.getLogo(req.user!.staff!.id)
  res
    .status(200)
    .set({
      'Content-Type': contentType,
      'Content-Length': String(data.length),
      // The type came from the bytes; stop browsers second-guessing it
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    })
    .end(data)
}

export const removeLogo = async (req: Request, res: Response) => {
  await staffService.removeLogo(req.user!.staff!.id)
  res.status(204).end()
}
