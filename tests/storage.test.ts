import fs from 'fs/promises'
import os from 'os'
import path from 'path'

const uploadStream = jest.fn()
const destroy = jest.fn()
const privateDownloadUrl = jest.fn()

jest.mock('cloudinary', () => ({
  v2: {
    config: jest.fn(),
    uploader: {
      upload_stream: (...args: unknown[]) => uploadStream(...args),
      destroy: (...args: unknown[]) => destroy(...args),
    },
    utils: {
      private_download_url: (...args: unknown[]) => privateDownloadUrl(...args),
    },
  },
}))

import {
  CloudinaryStorage,
  LocalDiskStorage,
} from '../src/services/storage.service'

describe('LocalDiskStorage', () => {
  let dir: string
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sl-core-storage-'))
  })
  afterAll(() => fs.rm(dir, { recursive: true, force: true }))

  it('round-trips bytes, refuses to overwrite, and removes', async () => {
    const s = new LocalDiskStorage(dir)
    await s.put('leases/abc/one', Buffer.from('hello'))
    await expect(s.get('leases/abc/one')).resolves.toEqual(Buffer.from('hello'))
    await expect(
      s.put('leases/abc/one', Buffer.from('changed')),
    ).rejects.toThrow()
    await s.remove('leases/abc/one')
    await expect(s.get('leases/abc/one')).rejects.toMatchObject({
      statusCode: 404,
    })
  })

  it('rejects keys that could escape the storage folder', async () => {
    const s = new LocalDiskStorage(dir)
    for (const key of ['../outside', 'a/../../b', '/etc/passwd', 'C:\\x', '']) {
      await expect(s.put(key, Buffer.from('x'))).rejects.toMatchObject({
        message: 'Invalid storage key',
      })
    }
  })
})

describe('CloudinaryStorage', () => {
  const realFetch = global.fetch
  afterEach(() => {
    global.fetch = realFetch
    jest.clearAllMocks()
  })

  it('uploads as a private raw file that is never overwritten', async () => {
    uploadStream.mockImplementation((_opts, cb) => ({
      end: () => cb(null, {}),
    }))
    await new CloudinaryStorage('sl-core/test').put(
      'leases/l1/f1',
      Buffer.from('x'),
    )
    expect(uploadStream.mock.calls[0][0]).toEqual({
      public_id: 'sl-core/test/leases/l1/f1',
      resource_type: 'raw',
      type: 'private',
      overwrite: false,
    })
  })

  it('reports an upload failure as a 502', async () => {
    uploadStream.mockImplementation((_opts, cb) => ({
      end: () => cb(new Error('quota exceeded')),
    }))
    await expect(
      new CloudinaryStorage().put('k', Buffer.from('x')),
    ).rejects.toMatchObject({ statusCode: 502 })
  })

  it('downloads through a signed link that expires within a minute', async () => {
    privateDownloadUrl.mockReturnValue('https://api.cloudinary.com/signed')
    global.fetch = jest
      .fn()
      .mockResolvedValue(new Response(Buffer.from('bytes')))
    const now = Math.floor(Date.now() / 1000)

    const data = await new CloudinaryStorage('f').get('leases/l1/f1')

    expect(data).toEqual(Buffer.from('bytes'))
    const [publicId, format, opts] = privateDownloadUrl.mock.calls[0]
    expect([publicId, format]).toEqual(['f/leases/l1/f1', ''])
    expect(opts).toMatchObject({ resource_type: 'raw', type: 'private' })
    expect(opts.expires_at).toBeGreaterThan(now)
    expect(opts.expires_at).toBeLessThanOrEqual(now + 61)
    expect(global.fetch).toHaveBeenCalledWith(
      'https://api.cloudinary.com/signed',
    )
  })

  it('maps a missing file to 404 and other failures to 502', async () => {
    privateDownloadUrl.mockReturnValue('https://api.cloudinary.com/signed')
    global.fetch = jest
      .fn()
      .mockResolvedValue(new Response('', { status: 404 }))
    await expect(new CloudinaryStorage().get('k')).rejects.toMatchObject({
      statusCode: 404,
    })
    global.fetch = jest
      .fn()
      .mockResolvedValue(new Response('', { status: 500 }))
    await expect(new CloudinaryStorage().get('k')).rejects.toMatchObject({
      statusCode: 502,
    })
  })
})
