// pdfjs (inside pdf-parse) loads its worker with import(), which Jest's
// module sandbox can't run; Node's own require keeps it outside the sandbox.
const { PDFParse } = process
  .getBuiltinModule('node:module')
  .createRequire(__filename)('pdf-parse') as typeof import('pdf-parse')

/**
 * The visible text of a PDF, whitespace collapsed so a sentence that wraps
 * across lines can still be matched whole. Page markers pdf-parse adds
 * ("-- 1 of 2 --") are removed.
 */
export async function pdfText(pdf: Buffer): Promise<string> {
  const parser = new PDFParse({ data: new Uint8Array(pdf) })
  try {
    const { text } = await parser.getText()
    return text
      .replace(/-- \d+ of \d+ --/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  } finally {
    await parser.destroy()
  }
}

/** Number of pages (each page object is "/Type /Page", the tree is "/Pages"). */
export const pdfPageCount = (pdf: Buffer) =>
  (pdf.toString('latin1').match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length
