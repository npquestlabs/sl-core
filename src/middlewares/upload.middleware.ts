import { NextFunction, Request, Response } from 'express'
import multer from 'multer'
import { detectFileType, MAX_UPLOAD_BYTES } from '../util/file-type'

const parser = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 10 },
}).single('file')

/** Parses one multipart file field named `file`, size-limited, onto req.file */
function oneFile(
  req: Request,
  res: Response,
  next: NextFunction,
  check: (file: Express.Multer.File) => string | null,
) {
  parser(req, res, (error: unknown) => {
    if (error instanceof multer.MulterError) {
      if (error.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          error: `File is too large (max ${MAX_UPLOAD_BYTES / 1024 / 1024} MB)`,
        })
      }
      return res.status(400).json({ error: `Upload error: ${error.message}` })
    }
    if (error) return next(error)

    if (!req.file || req.file.size === 0) {
      return res
        .status(400)
        .json({ error: 'Attach the file as multipart form field "file"' })
    }
    const problem = check(req.file)
    if (problem) return res.status(415).json({ error: problem })
    return next()
  })
}

/** A document: PDF, JPEG or PNG, recognised by its bytes */
export function singleFile(req: Request, res: Response, next: NextFunction) {
  oneFile(req, res, next, (file) => {
    const detected = detectFileType(file.buffer)
    if (!detected) return 'Only PDF, JPEG and PNG files are accepted'
    file.mimetype = detected.type // trust the bytes, not the client
    return null
  })
}

/**
 * A photo. Its type is decided by actually decoding it (see util/image), which
 * is a stronger check than its first bytes, so nothing more is done here.
 */
export function singleImage(req: Request, res: Response, next: NextFunction) {
  oneFile(req, res, next, () => null)
}
