export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024 // 10 MB: a scanned contract fits easily

/**
 * The types we accept, recognised by their first bytes ("magic numbers").
 * The filename and the client's declared type are ignored: both are just
 * whatever the client says. A .exe renamed to contract.pdf is still an .exe.
 */
const SIGNATURES: { type: string; ext: string; bytes: number[] }[] = [
  {
    type: 'application/pdf',
    ext: 'pdf',
    bytes: [0x25, 0x50, 0x44, 0x46, 0x2d],
  }, // %PDF-
  { type: 'image/jpeg', ext: 'jpg', bytes: [0xff, 0xd8, 0xff] },
  {
    type: 'image/png',
    ext: 'png',
    bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  },
]

export function detectFileType(data: Buffer) {
  return SIGNATURES.find((s) => s.bytes.every((b, i) => data[i] === b)) ?? null
}
