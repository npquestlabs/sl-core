/**
 * Photos from phones, made safe to keep and to show.
 *
 * We never store what was uploaded. Every photo is decoded and re-encoded:
 * - metadata goes: phone photos carry EXIF, often with the GPS position where
 *   they were taken, which for a maintenance photo is the tenant's home;
 * - only real images survive: a file that merely starts like a JPEG, or hides
 *   a script after the image data, doesn't come out the other side;
 * - the rotation the phone recorded is applied first, so nothing ends up sideways;
 * - size is bounded: phones send 12-50 megapixels, a repair needs far fewer.
 */
import sharp from 'sharp'
import { AppError } from './error'

export const PHOTO = {
  /** Longest edge of the stored photo, in pixels */
  maxEdge: 1600,
  thumbEdge: 400,
  quality: 80,
  /**
   * Refuse anything bigger before decoding it: a few kilobytes of PNG can
   * claim to be 100,000 x 100,000 pixels and take the server's memory with it
   */
  maxInputPixels: 50_000_000,
  accepted: ['jpeg', 'png', 'webp'] as const,
}

export type NormalizedPhoto = {
  full: Buffer
  thumb: Buffer
  width: number
  height: number
}

export async function normalizePhoto(input: Buffer): Promise<NormalizedPhoto> {
  let format: string | undefined
  let pixels = 0
  try {
    const meta = await sharp(input, { limitInputPixels: false }).metadata()
    format = meta.format
    pixels = (meta.width ?? 0) * (meta.height ?? 0)
  } catch {
    throw new AppError('This file is not a photo we can read', 415)
  }
  if (!format || !(PHOTO.accepted as readonly string[]).includes(format)) {
    throw new AppError('Only JPEG, PNG and WebP photos are accepted', 415)
  }
  if (pixels > PHOTO.maxInputPixels) {
    throw new AppError(
      'This photo has too many pixels: send a smaller one',
      413,
    )
  }

  const fit = (edge: number) =>
    ({
      width: edge,
      height: edge,
      fit: 'inside',
      withoutEnlargement: true,
    }) as const
  try {
    const source = sharp(input, {
      limitInputPixels: PHOTO.maxInputPixels,
      failOn: 'error', // a corrupt or truncated file is refused, not half-shown
    })
      .rotate() // apply the phone's orientation before the metadata goes
      .flatten({ background: '#ffffff' }) // transparent PNGs: JPEG has no alpha

    // Re-encoding keeps no metadata unless asked to (we never ask)
    const full = await source
      .clone()
      .resize(fit(PHOTO.maxEdge))
      .jpeg({ quality: PHOTO.quality, mozjpeg: true })
      .toBuffer({ resolveWithObject: true })
    const thumb = await source
      .clone()
      .resize(fit(PHOTO.thumbEdge))
      .jpeg({ quality: 70, mozjpeg: true })
      .toBuffer()
    return {
      full: full.data,
      thumb,
      width: full.info.width,
      height: full.info.height,
    }
  } catch {
    throw new AppError('This photo is damaged or incomplete', 415)
  }
}
