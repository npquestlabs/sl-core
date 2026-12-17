import { Request, Response } from 'express'
import * as photoService from '../services/maintenance-photo.service'

export const addPhoto = async (req: Request, res: Response) =>
  res
    .status(201)
    .json(
      await photoService.addPhoto(req.user!, req.params.id, req.file!.buffer),
    )

export const listPhotos = async (req: Request, res: Response) =>
  res.json(await photoService.listPhotos(req.user!, req.params.id))

export const getPhoto = async (req: Request, res: Response) => {
  const size = (req.query as { size?: 'full' | 'thumb' }).size ?? 'full'
  const data = await photoService.readPhoto(
    req.user!,
    req.params.id,
    req.params.photoId,
    size,
  )
  res
    .status(200)
    .set({
      // Always a JPEG we encoded ourselves, so it's safe to show in place.
      // Still, the browser may treat it as nothing else, and run nothing in it.
      'Content-Type': 'image/jpeg',
      'Content-Length': String(data.length),
      'Content-Disposition': 'inline',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      // A photo never changes under its id; but it's private, so never shared caches
      'Cache-Control': 'private, max-age=3600',
    })
    .end(data)
}

export const removePhoto = async (req: Request, res: Response) => {
  await photoService.removePhoto(req.user!, req.params.id, req.params.photoId)
  res.status(204).end()
}
