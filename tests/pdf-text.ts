/**
 * Pulls the visible text out of a PDF made by our generator. Under test the
 * generator writes uncompressed streams, and pdfkit writes text with the
 * built-in fonts as TJ arrays of hex strings (split for kerning):
 *   [<5465> 30 <6e616e6379>] TJ  ->  "Tenancy"
 * Each TJ becomes one line; good enough to assert what a document says.
 */
export function pdfText(pdf: Buffer): string {
  const raw = pdf.toString('latin1')
  const lines: string[] = []
  for (const tj of raw.matchAll(/\[((?:<[0-9a-fA-F]*>|[\s\d.-])*)\]\s*TJ/g)) {
    let line = ''
    for (const hex of tj[1].matchAll(/<([0-9a-fA-F]*)>/g)) {
      line += Buffer.from(hex[1], 'hex').toString('latin1')
    }
    lines.push(line)
  }
  return lines.join('\n')
}

/** Number of pages (each page object is "/Type /Page", the tree is "/Pages"). */
export const pdfPageCount = (pdf: Buffer) =>
  (pdf.toString('latin1').match(/\/Type \/Page\b(?!s)/g) ?? []).length
