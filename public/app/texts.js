// The words in a file, for finding it and reading what it says. It's all done here in the browser.

import { openPdf, pdfText } from "./pdfs.js"

/** The most of a file that's read: the server keeps `invoice.MAX_TEXT` bytes of its text. */
export const MOST_TEXT = 50_000

/** The first `most` bytes of a text file, in the encoding they're most likely in. */
export async function decoded(file, most) {
  const part = await file.slice(0, most).arrayBuffer()
  try {
    // `stream` doesn't mind a letter that's cut in half at the end.
    return new TextDecoder("utf-8", { fatal: true }).decode(part, { stream: true })
  } catch {
    return new TextDecoder("windows-1252").decode(part)
  }
}

/** The text of a file whose format is `readable` in `core/vault.blood`. "" when it has none, or can't be opened. */
export async function textOf(file, format) {
  if (format !== "pdf") return decoded(file, MOST_TEXT)
  let open
  try {
    open = await openPdf(file)
  } catch (error) {
    if (error.unreadable) return ""
    throw error
  }
  try {
    return await pdfText(open.pdf, MOST_TEXT)
  } finally {
    open.close()
  }
}
