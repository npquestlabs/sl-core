import { NextFunction, Request, Response } from 'express'
import multer from 'multer'
import { detectFileType, MAX_UPLOAD_BYTES } from '../util/file-type'

const parser = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 10 },
}).single('file')

/** Parses one multipart file field named `file`, sized and typed, onto req.file. */
export function singleFile(req: Request, res: Response, next: NextFunction) {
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
    const detected = detectFileType(req.file.buffer)
    if (!detected) {
      return res
        .status(415)
        .json({ error: 'Only PDF, JPEG and PNG files are accepted' })
    }
    req.file.mimetype = detected.type // trust the bytes, not the client
    return next()
  })
}
