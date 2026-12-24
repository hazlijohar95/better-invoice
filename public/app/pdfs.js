// pdf.js, which is large, so it's only fetched once there's a PDF to show.

const HOME = "/app/pdf/"
let library

async function load() {
  library ??= import(`${HOME}pdf.min.mjs`).catch((error) => {
    library = undefined
    throw error
  })
  const pdfjs = await library
  pdfjs.GlobalWorkerOptions.workerSrc = `${HOME}pdf.worker.min.mjs`
  return pdfjs
}

/** Opens a PDF. `close` stops everything that's still being done with it. */
export async function openPdf(file) {
  const pdfjs = await load()
  const task = pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    cMapUrl: `${HOME}cmaps/`,
    standardFontDataUrl: `${HOME}standard_fonts/`,
    wasmUrl: `${HOME}wasm/`,
    iccUrl: `${HOME}iccs/`,
  })
  try {
    return { pdf: await task.promise, close: () => task.destroy() }
  } catch (error) {
    task.destroy()
    const reason = error?.name === "PasswordException" ? "This PDF is protected with a password. Download it to open it." : "This PDF can't be shown. It may be damaged."
    // It will be the same next time, unlike a failure to fetch the library.
    throw Object.assign(new Error(reason), { unreadable: true })
  }
}

/** A PDF's words, line by line, until there are `most` characters. A scan has none. */
export async function pdfText(pdf, most) {
  let text = ""
  for (let n = 1; n <= pdf.numPages && text.length < most; n++) {
    const page = await pdf.getPage(n)
    const { items } = await page.getTextContent()
    text += `${items.map((item) => (item.str ?? "") + (item.hasEOL ? "\n" : "")).join("")}\n`
    page.cleanup()
  }
  return text.trim().slice(0, most)
}

/** Lays a page's own words over its drawing, unseen, so that they can be selected and copied. */
export async function layText(page, width) {
  const { TextLayer } = await load()
  const words = document.createElement("div")
  words.className = "textLayer"
  const scale = width / page.getViewport({ scale: 1 }).width
  words.style.setProperty("--total-scale-factor", scale)
  await new TextLayer({ textContentSource: page.streamTextContent(), container: words, viewport: page.getViewport({ scale }) }).render()
  return words
}

/** Draws a page `width` CSS pixels wide. The canvas has more pixels on a sharp screen. */
export function drawPage(page, canvas, width, sharpness, most) {
  const plain = page.getViewport({ scale: 1 })
  let scale = (width / plain.width) * sharpness
  // Browsers show nothing at all in a canvas that's too large.
  scale = Math.min(scale, Math.sqrt(most / (plain.width * plain.height)))
  const viewport = page.getViewport({ scale })
  canvas.width = Math.max(1, Math.floor(viewport.width))
  canvas.height = Math.max(1, Math.floor(viewport.height))
  return page.render({ canvas, viewport, background: "white" })
}
