// Shows a document's file: a PDF page by page, a picture, an Office file, or the start of a table or
// a text.

import { fileOf } from "./documents.js"

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4]
const FIT = ZOOMS.indexOf(1)
const MOST_ROWS = 1000
const MOST_COLUMNS = 50
const MOST_TEXT = 500_000
const PAGE_PIXELS = 16_000_000

let open

/** Opens the viewer that's on the page, if it isn't open, and closes one that has gone. */
export function syncViewer(root) {
  const box = root.querySelector("[data-viewer]")
  if (open?.box === box) return
  open?.closing.abort()
  open = undefined
  if (!box) return
  const closing = new AbortController()
  open = { box, closing }
  show(box, closing.signal).catch((error) => {
    if (closing.signal.aborted) return
    console.error(error)
    fail(box, error.message)
  })
}

function fail(box, text) {
  box.querySelector(".viewer-wait").hidden = true
  box.querySelector(".viewer-body").replaceChildren()
  for (const part of box.querySelectorAll("[data-zoom], [data-pages]")) part.hidden = true
  const none = box.querySelector(".viewer-none")
  none.querySelector("p").textContent = text
  none.hidden = false
}

async function show(box, signal) {
  const { viewer: place, format } = box.dataset
  const body = box.querySelector(".viewer-body")
  const kind = { pdf: showPdf, csv: showTable, text: showText, png: showPicture, jpeg: showPicture, gif: showPicture, webp: showPicture, heic: showPicture, tiff: showPicture, word: showWord, sheet: showSheet, slides: showSlides }[format]
  if (!kind) return fail(box, "Preview is not available for this file.")
  const file = await fileOf(place)
  if (signal.aborted) return
  await kind({ box, body, file, signal })
  if (!signal.aborted) box.querySelector(".viewer-wait").hidden = true
}

/** Wires a group of buttons, by what each does. */
function tools(box, group, acts, signal) {
  const part = box.querySelector(`[data-${group}]`)
  part.hidden = false
  part.addEventListener("click", (e) => acts[e.target.closest("[data-view]")?.dataset.view]?.(), { signal })
  return Object.fromEntries([...part.querySelectorAll("[data-view]")].map((b) => [b.dataset.view, b]))
}

/** The zoom buttons, and + − 0 on the keyboard. `apply` gets how many times the width to show. */
function zooming({ box, body, signal }, apply) {
  let level = FIT
  const to = (next) => {
    next = Math.max(0, Math.min(ZOOMS.length - 1, next))
    if (next === level) return
    level = next
    mark()
    apply(ZOOMS[level])
  }
  const buttons = tools(box, "zoom", { in: () => to(level + 1), out: () => to(level - 1), fit: () => to(FIT) }, signal)
  const mark = () => {
    buttons.in.disabled = level === ZOOMS.length - 1
    buttons.out.disabled = level === 0
    buttons.fit.disabled = level === FIT
  }
  mark()
  body.addEventListener("keydown", (e) => {
    const step = { "+": level + 1, "=": level + 1, "-": level - 1, 0: FIT }[e.key]
    if (step === undefined || e.metaKey || e.ctrlKey) return
    e.preventDefault()
    to(step)
  }, { signal })
}

async function showPdf(view) {
  const { box, body, file, signal } = view
  const { drawPage, layText, openPdf } = await import("./pdfs.js")
  const { pdf, close } = await openPdf(file)
  if (signal.aborted) return close()
  signal.addEventListener("abort", close)

  const first = (await pdf.getPage(1)).getViewport({ scale: 1 })
  if (signal.aborted) return
  let zoom = 1
  const width = () => Math.max(120, Math.min(body.clientWidth - 32, 900)) * zoom
  // Every page has its place from the start, as large as the first until it's known better.
  const pages = Array.from({ length: pdf.numPages }, (_, i) => {
    const at = document.createElement("div")
    at.className = "viewer-page"
    at.style.aspectRatio = `${first.width} / ${first.height}`
    return { number: i + 1, at, near: false, drawn: 0, task: null }
  })
  const lay = () => body.style.setProperty("--page", `${width()}px`)
  lay()
  body.replaceChildren(...pages.map((p) => p.at))

  async function draw(p) {
    const wide = width()
    if (!p.near || p.drawn === wide || signal.aborted) return
    p.drawn = wide
    p.task?.cancel()
    try {
      const page = await pdf.getPage(p.number)
      const { width: w, height: h } = page.getViewport({ scale: 1 })
      p.at.style.aspectRatio = `${w} / ${h}`
      if (p.drawn !== wide) return
      const canvas = document.createElement("canvas")
      p.task = drawPage(page, canvas, wide, Math.min(devicePixelRatio || 1, 3), PAGE_PIXELS)
      await p.task.promise
      // The old drawing stays, stretched, until the new one is there.
      if (p.drawn !== wide) return
      p.at.replaceChildren(canvas)
      const words = await layText(page, wide)
      if (p.drawn === wide) p.at.append(words)
    } catch (error) {
      if (signal.aborted || error?.name === "RenderingCancelledException") return
      console.error(error)
      p.at.textContent = `Page ${p.number} can't be shown.`
    }
  }

  // Pages near the window are drawn, and ones far from it give their memory back.
  const watch = new IntersectionObserver((seen) => {
    for (const { target, isIntersecting } of seen) {
      const p = pages.find((x) => x.at === target)
      p.near = isIntersecting
      if (isIntersecting) draw(p)
      else {
        p.task?.cancel()
        p.drawn = 0
        p.at.replaceChildren()
      }
    }
  }, { root: body, rootMargin: "100% 0px" })
  pages.forEach((p) => watch.observe(p.at))

  let current = 0
  const count = box.querySelector("[data-pages] output")
  const go = (n) => {
    // Not scrollIntoView, which scrolls everything around it too.
    if (pages[n]) body.scrollTo({ top: pages[n].at.offsetTop - 16, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" })
  }
  const buttons = tools(box, "pages", { previous: () => go(current - 1), next: () => go(current + 1) }, signal)
  const mark = () => {
    const middle = body.scrollTop + body.clientHeight / 3
    current = Math.max(0, pages.findLastIndex((p) => p.at.offsetTop <= middle))
    // The end of the last page may never reach that line.
    if (body.scrollTop > 0 && body.scrollTop + body.clientHeight >= body.scrollHeight - 2) current = pages.length - 1
    count.textContent = `${current + 1} / ${pages.length}`
    buttons.previous.disabled = current === 0
    buttons.next.disabled = current === pages.length - 1
  }
  mark()
  body.addEventListener("scroll", mark, { signal, passive: true })

  /** Lays the pages out again around the place that's being read. */
  const relay = () => {
    const from = body.scrollTop / (body.scrollHeight || 1)
    lay()
    body.scrollTop = from * body.scrollHeight
    body.scrollLeft = (body.scrollWidth - body.clientWidth) / 2
    mark()
    pages.forEach(draw)
  }
  zooming(view, (z) => {
    zoom = z
    relay()
  })
  let wait
  let was = body.clientWidth
  const resized = new ResizeObserver(() => {
    clearTimeout(wait)
    wait = setTimeout(() => {
      if (signal.aborted || body.clientWidth === was) return
      was = body.clientWidth
      relay()
    }, 120)
  })
  resized.observe(body)
  signal.addEventListener("abort", () => {
    clearTimeout(wait)
    watch.disconnect()
    resized.disconnect()
  })
}

async function showPicture(view) {
  const { body, file, signal } = view
  const url = URL.createObjectURL(file)
  signal.addEventListener("abort", () => URL.revokeObjectURL(url))
  const img = new Image()
  img.alt = ""
  img.src = url
  try {
    await img.decode()
  } catch {
    throw new Error("This picture can't be shown here. Download it to open it.")
  }
  if (signal.aborted) return
  body.classList.add("picture-view")
  body.replaceChildren(img)
  zooming(view, (z) => {
    // At 1 it fits both ways, which the style sheet does.
    img.style.cssText = z === 1 ? "" : `max-width: none; max-height: none; width: ${Math.round(fitted(img, body) * z)}px;`
    body.scrollLeft = (body.scrollWidth - body.clientWidth) / 2
  })
}

const fitted = (img, body) => Math.min(img.naturalWidth, body.clientWidth - 32, ((body.clientHeight - 32) * img.naturalWidth) / img.naturalHeight)

// Office files. Each viewer calls its listener with its state, and `settled` waits for the file to
// be read or refused.

const settled = (viewer, has) =>
  new Promise((resolve, reject) => {
    const look = (state) => {
      if (!state || state.isLoading) return
      if (state.error) reject(state.error)
      else if (has(state)) resolve(state)
    }
    viewer.subscribe(look)
    look(viewer.getController())
  })

async function showOffice(view, kind, make, has, zoom) {
  const { body, signal } = view
  const lib = await (await import("./office/office.js"))[kind]()
  if (signal.aborted) return
  body.replaceChildren()
  body.classList.add("office-view")
  const viewer = make(lib)
  signal.addEventListener("abort", () => viewer.destroy())
  try {
    await settled(viewer, has)
  } catch (error) {
    if (signal.aborted) return
    console.error(error)
    viewer.destroy()
    throw new Error("This file can't be shown here. It may be damaged, protected or too old. Download it to open it.")
  }
  zooming(view, (z) => zoom(viewer.getController(), z))
}

/** Zooms by a share of the width that fits, which only the viewer knows. */
function byWidth() {
  let fit = 100
  return {
    onZoomChange: ({ level, resolvedZoom }) => {
      if (level === "fit-width") fit = resolvedZoom
    },
    zoom: (controller, z) => controller?.setZoom(z === 1 ? "fit-width" : fit * z),
  }
}

function showWord(view) {
  const { zoom, onZoomChange } = byWidth()
  const options = { file: view.file, fileName: view.box.dataset.name, defaultZoom: "fit-width", pageGapBackgroundColor: "transparent", loadingState: "", onZoomChange }
  return showOffice(view, "docx", (lib) => lib.createDocxViewer(view.body, options), (s) => s.hasDocument, zoom)
}

function showSlides(view) {
  const { zoom, onZoomChange } = byWidth()
  const options = { source: view.file, defaultZoom: "fit-width", height: "100%", virtualization: { scrollElement: view.body }, showToolbar: false, showThumbnails: false, loadingState: "", onZoomChange }
  return showOffice(view, "pptx", (lib) => lib.createPptxViewer(view.body, options), (s) => s.hasPresentation, zoom)
}

async function showSheet(view) {
  // The grid scrolls by itself, under headers that stay.
  view.body.classList.add("sheet-view")
  const options = {
    file: await view.file.arrayBuffer(),
    fileName: view.box.dataset.name,
    readOnly: true,
    allowResizeInReadOnly: true,
    height: "100%",
    rounded: false,
    showDefaultToolbar: false,
    loadingState: "",
    isDark: document.documentElement.classList.contains("dark"),
  }
  const zoom = (controller, z) => controller?.setZoomScale(controller.defaultZoomScale * z)
  const make = (lib) => {
    const viewer = lib.createXlsxViewer(view.body, options)
    sheetTabs(view.body, viewer)
    return viewer
  }
  return showOffice(view, "xlsx", make, (s) => s.tabs.length > 0, zoom)
}

/** The workbook's sheets, along the bottom. One that's alone needs no tab. */
function sheetTabs(body, viewer) {
  const row = document.createElement("div")
  row.className = "sheet-tabs"
  row.role = "tablist"
  row.hidden = true
  body.append(row)
  row.addEventListener("click", (e) => {
    const at = [...row.children].indexOf(e.target)
    if (at >= 0) viewer.getController()?.setActiveTabIndex(at)
  })
  let drawn = ""
  viewer.subscribe(({ tabs, activeTabIndex }) => {
    const now = JSON.stringify([activeTabIndex, tabs.map((t) => t.name)])
    if (now === drawn) return
    drawn = now
    row.hidden = tabs.length < 2
    row.replaceChildren(
      ...tabs.map((t, i) => {
        const tab = document.createElement("button")
        tab.type = "button"
        tab.role = "tab"
        tab.ariaSelected = String(i === activeTabIndex)
        tab.textContent = t.name
        return tab
      }),
    )
  })
}

/** The start of a text, in the encoding it's most likely in. */
async function textOf(file) {
  const part = await file.slice(0, MOST_TEXT).arrayBuffer()
  try {
    // `stream` doesn't mind a letter that's cut in half at the end.
    return new TextDecoder("utf-8", { fatal: true }).decode(part, { stream: true })
  } catch {
    return new TextDecoder("windows-1252").decode(part)
  }
}

function note(text) {
  const p = document.createElement("p")
  p.className = "viewer-note"
  p.textContent = text
  return p
}

async function showText({ body, file, signal }) {
  const text = await textOf(file)
  if (signal.aborted) return
  const pre = document.createElement("pre")
  pre.textContent = text
  body.replaceChildren(pre)
  if (file.size > MOST_TEXT) body.append(note("This is only the start of the file. Download it to see the rest."))
}

/** Rows of cells, at most `most`. Quotes hold separators, line ends and doubled quotes. */
export function parseTable(text, most) {
  const line = text.slice(0, text.search(/[\r\n]|$/))
  const [separator] = [",", ";", "\t", "|"].map((s) => [s, line.split(s).length]).reduce((a, b) => (b[1] > a[1] ? b : a))
  const rows = []
  let row = []
  let cell = ""
  let quoted = false
  const endRow = () => {
    row.push(cell)
    cell = ""
    if (row.length > 1 || row[0]) rows.push(row)
    row = []
  }
  for (let i = 0; i < text.length && rows.length < most; i++) {
    const c = text[i]
    if (quoted) {
      if (c !== '"') cell += c
      else if (text[i + 1] === '"') cell += text[++i]
      else quoted = false
    } else if (c === '"' && !cell) quoted = true
    else if (c === separator) {
      row.push(cell)
      cell = ""
    } else if (c === "\n") endRow()
    else if (c !== "\r") cell += c
  }
  if (rows.length < most && (cell || row.length)) endRow()
  return rows
}

async function showTable({ body, file, signal }) {
  const text = await textOf(file)
  if (signal.aborted) return
  const rows = parseTable(text, MOST_ROWS + 2)
  const more = file.size > MOST_TEXT || rows.length > MOST_ROWS + 1
  const columns = rows.reduce((most, r) => Math.max(most, r.length), 0)
  if (!columns) throw new Error("There's nothing in this file.")
  const table = document.createElement("table")
  rows.slice(0, MOST_ROWS + 1).forEach((cells, i) => {
    const row = (i ? (table.tBodies[0] ?? table.createTBody()) : table.createTHead()).insertRow()
    for (let c = 0; c < Math.min(columns, MOST_COLUMNS); c++) {
      const cell = row.appendChild(document.createElement(i ? "td" : "th"))
      cell.textContent = cells[c] ?? ""
      if (/^[-(]?[^\d\s]{0,3}\d[\d,.]*%?\)?$/.test(cell.textContent.trim())) cell.className = "number"
    }
  })
  body.replaceChildren(table)
  if (more || columns > MOST_COLUMNS) body.append(note(`This is only the start of the file${columns > MOST_COLUMNS ? `, and the first ${MOST_COLUMNS} of its ${columns} columns` : ""}. Download it to see the rest.`))
}
