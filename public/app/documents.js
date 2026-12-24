// The vault's files. The app only knows what's written about a document; this file has the
// documents themselves, and moves them between the disk, this browser and the account.

import { checked, reach, saveFile } from "./net.js"
import { all, changeDocument, dayOf, documentFile, dropDocuments, putDocument } from "./store.js"

// From `core/vault.blood`, by way of the page: how many of a file's first bytes tell what it is, and
// the biggest file that can be kept. A bigger one is refused, so it isn't read.
const { fileHead, maxFile } = document.getElementById("app").dataset
const HEAD = Number(fileHead)
const MAX_FILE = Number(maxFile)
const AT_ONCE = 3
/** The size of a document's picture, and how long making one may hold up its upload. */
const THUMB_WIDTH = 480
const THUMB_PIXELS = 480 * 1600
const THUMB_MS = 10_000

/** Files that were chosen and aren't stored yet, by their document's id. */
const held = new Map()

const own = (place) => {
  const cut = place.indexOf("/")
  return { local: place.slice(0, cut) === "local", id: place.slice(cut + 1) }
}
const dated = (d) => ({ ...d, createdDay: dayOf(d.createdAt) })
const json = (method, value) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) })
const bytes = (method, body) => ({ method, headers: { "Content-Type": "application/octet-stream" }, body })
const answer = async (response) => dated(await (await checked(await response)).json())

/** Lets `AT_ONCE` pieces of work go on at a time, first come first served. */
function lane(size) {
  const waiting = []
  let going = 0
  const next = () => {
    if (going >= size || !waiting.length) return
    going++
    waiting.shift()().finally(() => {
      going--
      next()
    })
  }
  return (work) =>
    new Promise((resolve, reject) => {
      waiting.push(() => work().then(resolve, reject))
      next()
    })
}

const uploads = lane(AT_ONCE)
// One after the other, so that the last thing typed is the last thing saved.
const edits = lane(1)

// Choosing files

// Few at a time, because each is in memory while it's read.
const hashing = lane(2)

async function hashOf(file) {
  const sum = await crypto.subtle.digest("SHA-256", await file.arrayBuffer())
  return Array.from(new Uint8Array(sum), (b) => b.toString(16).padStart(2, "0")).join("")
}

/** Describes chosen files to the app, which decides what to do with each. */
export async function describe(files) {
  return JSON.stringify(
    await Promise.all(
      files.map(async ({ file, folder }) => {
        const id = crypto.randomUUID()
        let head = ""
        let hash = ""
        try {
          head = btoa(String.fromCharCode(...new Uint8Array(await file.slice(0, HEAD).arrayBuffer())))
          if (!folder && file.size <= MAX_FILE) hash = await hashing(() => hashOf(file))
        } catch {
          // Only a folder looks like a file and can't be read, where the browser doesn't say so.
          folder = true
        }
        if (!folder) held.set(id, file)
        return { id, name: file.name, size: file.size, head, hash, folder }
      }),
    ),
  )
}

/** What was dropped. Has to be read before the event is over. */
export const dropped = (transfer) =>
  [...transfer.items]
    .filter((item) => item.kind === "file")
    .map((item) => ({ file: item.getAsFile(), folder: item.webkitGetAsEntry?.()?.isDirectory ?? false }))
    .filter(({ file }) => file)

// Pictures of first pages

async function thumbnail(file, format) {
  const canvas = document.createElement("canvas")
  if (format === "pdf") {
    const { drawPage, openPdf } = await import("./pdfs.js")
    const { pdf, close } = await openPdf(file)
    try {
      await drawPage(await pdf.getPage(1), canvas, THUMB_WIDTH, 1, THUMB_PIXELS).promise
    } finally {
      close()
    }
  } else if (["png", "jpeg", "gif", "webp", "heic", "tiff"].includes(format)) {
    const picture = await createImageBitmap(file)
    const scale = Math.min(1, THUMB_WIDTH / picture.width, Math.sqrt(THUMB_PIXELS / (picture.width * picture.height)))
    canvas.width = Math.max(1, Math.round(picture.width * scale))
    canvas.height = Math.max(1, Math.round(picture.height * scale))
    const pen = canvas.getContext("2d")
    pen.fillStyle = "white"
    pen.fillRect(0, 0, canvas.width, canvas.height)
    pen.imageSmoothingQuality = "high"
    pen.drawImage(picture, 0, 0, canvas.width, canvas.height)
    picture.close()
  } else return null
  const save = (type) => new Promise((done) => canvas.toBlob(done, type, 0.8))
  const small = await save("image/webp")
  // Safari can't write WebP, and gives a PNG that may be several times the size.
  return small?.type === "image/webp" ? small : save("image/jpeg")
}

/** A document does without its picture when it can't be made, or not soon. */
const picture = (file, format) =>
  Promise.race([thumbnail(file, format), new Promise((done) => setTimeout(done, THUMB_MS, null))]).catch((error) => {
    console.warn(`No picture of ${file.name}:`, error)
    return null
  })

const shown = new Map()

function forgetThumb(id) {
  if (shown.has(id)) shown.get(id).then(URL.revokeObjectURL)
  shown.delete(id)
}

/** Fills in the pictures of this browser's documents, which have no address of their own. */
export function showThumbs(root) {
  for (const img of root.querySelectorAll("img[data-thumb]:not([src])")) {
    const id = img.dataset.thumb
    if (!shown.has(id)) shown.set(id, documentFile(id).then((f) => (f?.thumb ? URL.createObjectURL(f.thumb) : "")))
    shown.get(id).then((url) => url && (img.src = url), console.error)
  }
  for (const img of root.querySelectorAll(".paper-face img:not(.shown, [data-watched])")) {
    img.dataset.watched = ""
    const show = () => img.classList.add("shown")
    if (img.complete && img.naturalWidth) show()
    else img.addEventListener("load", show, { once: true })
  }
}

// Files

/** Sends a file to the account, with its picture. */
async function upload(id, name, file, making) {
  const query = new URLSearchParams({ id, name })
  const saved = await answer(reach(`/api/documents?${query}`, bytes("POST", file)))
  const thumb = await making
  // The account had this file already, and the answer is that document. It has its picture.
  if (!thumb || saved.thumb || saved.id !== id) return saved
  // The document is safe. It only looks plainer without this.
  return answer(reach(`/api/documents/${id}/thumb`, bytes("PUT", thumb))).catch((error) => (console.warn(error), saved))
}

async function send(d) {
  const file = held.get(d.id)
  if (!file) throw new Error("The file is gone. Choose it again.")
  const making = picture(file, d.format)
  let saved
  if (d.storage === "local") {
    const thumb = await making
    saved = { ...d, thumb: thumb !== null }
    await putDocument(saved, { id: d.id, file, thumb }).catch((error) => {
      throw error?.name === "QuotaExceededError" ? new Error("This browser has no room left. Delete some documents, or log in to keep them in your account.") : error
    })
    // Without this, a browser that's short of room may delete what's kept here. It may also say no.
    navigator.storage?.persist?.().catch(() => {})
  } else saved = await upload(d.id, d.fileName, file, making)
  held.delete(d.id)
  return JSON.stringify(dated(saved))
}

/** The bytes of a document, wherever it is. */
export async function fileOf(place) {
  const { local, id } = own(place)
  if (!local) return (await checked(await reach(`/api/documents/${id}/file`))).blob()
  const found = await documentFile(id)
  if (!found) throw new Error("This file is no longer in this browser.")
  return found.file
}

async function edit(place, change) {
  const { local, id } = own(place)
  return JSON.stringify(local ? dated(await changeDocument(id, change)) : await answer(reach(`/api/documents/${id}`, json("PUT", change))))
}

/** The copy here goes last, so that a failure on the way loses nothing. */
async function move(d) {
  const found = await documentFile(d.id)
  if (!found) throw new Error("This file is no longer in this browser.")
  const there = await upload(d.id, d.fileName, found.file, Promise.resolve(found.thumb))
  // The account may have this file already. What's written there stays, and what isn't is added.
  const change = {}
  for (const field of ["title", "summary", "category"]) if (d[field] && (there.id === d.id || !there[field])) change[field] = d[field]
  const saved = await edit(`server/${there.id}`, change)
  await dropDocuments([d.id])
  forgetThumb(d.id)
  return saved
}

async function drop(places) {
  const all = places.map(own)
  const there = all.filter((p) => !p.local).map((p) => p.id)
  const here = all.filter((p) => p.local).map((p) => p.id)
  if (there.length) await checked(await reach("/api/documents/delete", json("POST", { ids: there })))
  if (here.length) await dropDocuments(here)
  here.forEach(forgetThumb)
}

async function download(list, zipName) {
  if (list.length === 1) return saveFile(await fileOf(list[0].place), list[0].name)
  const fetching = lane(4)
  const files = await Promise.all(list.map(({ place, name }) => fetching(async () => ({ name, blob: await fileOf(place) }))))
  const { zip } = await import("./zip.js")
  saveFile(await zip(files), zipName)
}

export const documentCommands = {
  "docs.list": async ({ key }) => {
    const rows = key === "local" ? await all("inv_documents") : await (await checked(await reach("/api/documents"))).json()
    return JSON.stringify(rows.map(dated))
  },
  "docs.send": ({ value }) => uploads(() => send(JSON.parse(value))),
  "docs.forget": ({ key }) => void held.delete(key),
  "docs.edit": ({ key, value }) => edits(() => edit(key, JSON.parse(value))),
  "docs.move": ({ value }) => uploads(() => move(JSON.parse(value))),
  "docs.delete": async ({ value }) => (await drop(value.split(" ")), ""),
  "docs.fetch": async ({ key, value }) => (await download(JSON.parse(value), key), ""),
}
