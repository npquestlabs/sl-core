/**
 * Where uploaded files' bytes live. The rest of the app only knows a storage
 * key (e.g. "leases/<id>/<uuid>"), never a URL, so files are only reachable
 * through API routes that check permissions on every download.
 *
 * - Cloudinary (production, and dev when configured): files are uploaded as
 *   `private`, so Cloudinary refuses to serve them without a signed request.
 * - Local disk (dev without Cloudinary, and tests). Never in production: an
 *   App Service instance's disk isn't shared between instances.
 */
import fs from 'fs/promises'
import path from 'path'
import cloudinary, { cloudinaryEnabled } from '../configs/cloudinary'
import envConfig from '../configs/environment'
import { AppError } from '../util/error'

export interface FileStorage {
  readonly name: string
  put(key: string, data: Buffer): Promise<void>
  get(key: string): Promise<Buffer>
  remove(key: string): Promise<void>
}

const SAFE_KEY = /^[a-z0-9][a-z0-9/_-]{0,200}$/i

function assertSafeKey(key: string) {
  // Keys are made by the server, but never let one escape its folder
  if (!SAFE_KEY.test(key) || key.includes('..')) {
    throw new AppError('Invalid storage key', 500)
  }
}

export class LocalDiskStorage implements FileStorage {
  readonly name = 'local'
  constructor(private readonly root: string) {}

  private file(key: string) {
    assertSafeKey(key)
    return path.join(path.resolve(this.root), ...key.split('/'))
  }

  async put(key: string, data: Buffer) {
    const file = this.file(key)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, data, { flag: 'wx' }) // never overwrite
  }

  async get(key: string) {
    try {
      return await fs.readFile(this.file(key))
    } catch {
      throw new AppError('File is missing from storage', 404)
    }
  }

  async remove(key: string) {
    await fs.rm(this.file(key), { force: true })
  }
}

const SIGNED_URL_SECONDS = 60

export class CloudinaryStorage implements FileStorage {
  readonly name = 'cloudinary'
  constructor(private readonly folder = 'sl-core') {}

  private publicId(key: string) {
    assertSafeKey(key)
    return `${this.folder}/${key}`
  }

  async put(key: string, data: Buffer) {
    const public_id = this.publicId(key)
    await new Promise<void>((resolve, reject) => {
      cloudinary.uploader
        .upload_stream(
          {
            public_id,
            // raw: store the exact bytes (no image processing, works for PDFs)
            resource_type: 'raw',
            // private: Cloudinary serves it only to signed requests
            type: 'private',
            overwrite: false,
          },
          (error) => (error ? reject(error) : resolve()),
        )
        .end(data)
    }).catch((error) => {
      throw new AppError(
        `File storage rejected the upload: ${error.message ?? error}`,
        502,
      )
    })
  }

  async get(key: string) {
    // A signed link valid for a minute, used once by this server
    const url = cloudinary.utils.private_download_url(this.publicId(key), '', {
      resource_type: 'raw',
      type: 'private',
      expires_at: Math.floor(Date.now() / 1000) + SIGNED_URL_SECONDS,
    })
    const res = await fetch(url)
    if (res.status === 404)
      throw new AppError('File is missing from storage', 404)
    if (!res.ok)
      throw new AppError('File storage is unavailable, try again', 502)
    return Buffer.from(await res.arrayBuffer())
  }

  async remove(key: string) {
    await cloudinary.uploader.destroy(this.publicId(key), {
      resource_type: 'raw',
      type: 'private',
      invalidate: true,
    })
  }
}

function defaultStorage(): FileStorage | null {
  if (cloudinaryEnabled) {
    return new CloudinaryStorage(`sl-core/${envConfig.environment ?? 'dev'}`)
  }
  if (envConfig.isProduction) return null // refuse rather than lose files
  return new LocalDiskStorage(envConfig.uploadDir)
}

let storage: FileStorage | null | undefined

export function getStorage(): FileStorage {
  if (storage === undefined) storage = defaultStorage()
  if (!storage) throw new AppError('File storage is not configured', 503)
  return storage
}

/** For tests: swap the backend (null = not configured, undefined = default). */
export function setStorage(next: FileStorage | null | undefined) {
  storage = next
}
