// The vault's files. The app only knows what's written about a document; this file has the
// documents themselves, and moves them between the disk, this browser and the account.

import { reach, saveFile } from "./net.js"
import { drawPage, openPdf, pdfText } from "./pdfs.js"
import { MOST_TEXT, textOf } from "./texts.js"
import { all, changeDocuments, dayOf, documentFile, documentText, dropDocuments, findDocuments, putDocument } from "./store.js"

// From `core/vault.blood`, by way of the page: how many of a file's first bytes tell what it is, and
// the biggest file that can be kept. A bigger one is refused, so it isn't read.
const { fileHead, maxFile } = document.getElementById("app").dataset
const HEAD = Number(fileHead)
const MAX_FILE = Number(maxFile)
const AT_ONCE = 3
/** The size of a document's picture. */
const THUMB_WIDTH = 480
const THUMB_PIXELS = 480 * 1600
/** How long drawing a file, or reading it, may hold up its upload. */
const LOOK_MS = 10_000

/** Files that were chosen and aren't stored yet, by their document's id. */
const held = new Map()

const own = (place) => {
  const cut = place.indexOf("/")
  return { local: place.slice(0, cut) === "local", id: place.slice(cut + 1) }
}
const dated = (d) => ({ ...d, createdDay: dayOf(d.createdAt) })
const json = (method, value) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(value) })
const bytes = (method, body) => ({ method, headers: { "Content-Type": "application/octet-stream" }, body })
const asText = (text) => json("PUT", { text: text.toWellFormed() })
const answer = async (response) => dated(await (await response).json())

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
// Few at a time, because each file is fetched and opened whole.
const readings = lane(2)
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

/** What was pasted. Browsers call every screenshot `image.png`, so those are named by the time. */
export const pasted = (transfer) =>
  [...transfer.files].map((file) => {
    if (file.name !== "image.png") return { file }
    const now = new Date()
    const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map((n) => String(n).padStart(2, "0")).join(".")
    return { file: new File([file], `Pasted ${dayOf(now)} at ${time}.png`, { type: file.type }) }
  })

// Pictures of first pages, and texts

/** `file`, or for a PDF its first page, as a small picture. */
async function thumbnail(file, page) {
  const canvas = document.createElement("canvas")
  if (page) {
    await drawPage(page, canvas, THUMB_WIDTH, 1, THUMB_PIXELS).promise
  } else {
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
  }
  const save = (type) => new Promise((done) => canvas.toBlob(done, type, 0.8))
  const small = await save("image/webp")
  // Safari can't write WebP, and gives a PNG that may be several times the size.
  return small?.type === "image/webp" ? small : save("image/jpeg")
}

/** What `work` gives, or null when it fails or takes too long. A document does without. */
const soon = (work) =>
  Promise.race([work, new Promise((done) => setTimeout(done, LOOK_MS, null))]).catch((error) => {
    console.warn(error)
    return null
  })

/** What a file is shown and found by: a picture of its first page, and its text. Null for what it doesn't have. */
async function look(file, format) {
  if (["png", "jpeg", "gif", "webp", "heic", "tiff"].includes(format)) return { thumb: await soon(thumbnail(file)), text: null }
  if (format === "csv" || format === "text") return { thumb: null, text: await soon(textOf(file, format)) }
  if (format !== "pdf") return { thumb: null, text: null }
  const open = await openPdf(file)
  try {
    return { thumb: await soon(open.pdf.getPage(1).then((page) => thumbnail(file, page))), text: await soon(pdfText(open.pdf, MOST_TEXT)) }
  } finally {
    open.close()
  }
}

/** A document that can't be looked into is kept all the same. */
const seen = (file, format) =>
  look(file, format).catch((error) => {
    console.warn(`Could not look into ${file.name}:`, error)
    return { thumb: null, text: error.unreadable ? "" : null }
  })

const shown = new Map()

function forgetThumb(id) {
  if (shown.has(id)) shown.get(id).then(URL.revokeObjectURL)
  shown.delete(id)
}

/** Lets go of the pictures of all of them. */
export const forgetThumbs = () => [...shown.keys()].forEach(forgetThumb)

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

/** Sends a file to the account, with its picture and its text. */
async function upload(id, name, file, looking) {
  const query = new URLSearchParams({ id, name })
  let saved = await answer(reach(`/api/documents?${query}`, bytes("POST", file)))
  const { thumb, text } = await looking
  // The account had this file already, and the answer is that document. It has these.
  if (saved.id !== id) return saved
  // The document is safe, and does without what fails here.
  const add = async (part, options) => (saved = await answer(reach(`/api/documents/${id}/${part}`, options)).catch((error) => (console.warn(error), saved)))
  if (thumb && !saved.thumb) await add("thumb", bytes("PUT", thumb))
  if (text !== null && !saved.read) await add("text", asText(text))
  return saved
}

async function send(d) {
  const file = held.get(d.id)
  if (!file) throw new Error("The file is gone. Choose it again.")
  const looking = seen(file, d.format)
  let saved
  if (d.storage === "local") {
    const { thumb, text } = await looking
    saved = { ...d, thumb: thumb !== null, read: text !== null }
    await putDocument(saved, { id: d.id, file, thumb }, text).catch((error) => {
      throw error?.name === "QuotaExceededError" ? new Error("This browser has no room left. Delete some documents, or log in to keep them in your account.") : error
    })
    // Without this, a browser that's short of room may delete what's kept here. It may also say no.
    navigator.storage?.persist?.().catch(() => {})
  } else saved = await upload(d.id, d.fileName, file, looking)
  held.delete(d.id)
  return JSON.stringify(dated(saved))
}

/** The bytes of a document, wherever it is. */
export async function fileOf(place) {
  const { local, id } = own(place)
  if (!local) return (await reach(`/api/documents/${id}/file`)).blob()
  const found = await documentFile(id)
  if (!found) throw new Error("This file is no longer in this browser.")
  return found.file
}

/** The ids in `places` that are in the account, and those that are here. */
function sorted(places) {
  const all = places.map(own)
  return { there: all.filter((p) => !p.local).map((p) => p.id), here: all.filter((p) => p.local).map((p) => p.id) }
}

/** Makes one change to several documents, and gives them as they are after it. */
async function edit(places, change) {
  const { there, here } = sorted(places)
  const changed = there.length ? await (await reach("/api/documents", json("PUT", { ids: there, edit: change }))).json() : []
  if (here.length) changed.push(...(await changeDocuments(here, change)))
  return changed.map(dated)
}

/** The text of a document. One that hasn't been read yet is read now, and its text is stored. */
async function readDocument({ storage, id, format, read }) {
  const local = storage === "local"
  if (read) return local ? ((await documentText(id)) ?? "") : (await (await reach(`/api/documents/${id}/text`)).json()).text
  const text = await textOf(await fileOf(`${storage}/${id}`), format)
  if (local) await changeDocuments([id], { read: true }, text)
  else await answer(reach(`/api/documents/${id}/text`, asText(text)))
  return text
}

/** The documents that match one of `searches`, each a list of words. */
async function search(searches, signedIn) {
  const found = (await findDocuments(searches)).map((id) => `local/${id}`)
  if (!signedIn) return found
  const lists = await Promise.all(searches.map(async (words) => (await reach(`/api/documents/search?${new URLSearchParams({ q: words.join(" ") })}`)).json()))
  return [...found, ...new Set(lists.flatMap(({ ids }) => ids.map((id) => `server/${id}`)))]
}

/** The copy here goes last, so that a failure on the way loses nothing. */
async function move(d) {
  const found = await documentFile(d.id)
  if (!found) throw new Error("This file is no longer in this browser.")
  const text = (await documentText(d.id)) ?? null
  const there = await upload(d.id, d.fileName, found.file, Promise.resolve({ thumb: found.thumb, text }))
  // The account may have this file already. What's written there stays, and what isn't is added.
  const change = {}
  for (const field of ["title", "summary", "category", "day", "party", "amount", "invoice"]) if (d[field] && (there.id === d.id || !there[field])) change[field] = d[field]
  // An amount is only right with its own currency.
  if (change.amount || !there.amount) change.currency = d.currency
  const [saved] = await edit([`server/${there.id}`], change)
  await dropDocuments([d.id])
  forgetThumb(d.id)
  return JSON.stringify(saved)
}

async function drop(places) {
  const { there, here } = sorted(places)
  if (there.length) await reach("/api/documents/delete", json("POST", { ids: there }))
  if (here.length) await dropDocuments(here)
  here.forEach(forgetThumb)
}

const fetched = (list) => {
  const fetching = lane(4)
  return Promise.all(list.map(({ place, name }) => fetching(async () => ({ name, blob: await fileOf(place) }))))
}

async function saveZip(files, name) {
  const { zip } = await import("./zip.js")
  saveFile(await zip(files), name)
}

async function download(list, zipName) {
  if (list.length === 1) return saveFile(await fileOf(list[0].place), list[0].name)
  await saveZip(await fetched(list), zipName)
}

/** Saves an invoice, as the PDF `file`, in one zip with the documents that go with it. */
export async function saveBundle(file, list, zipName) {
  await saveZip([{ name: file.name, blob: file }, ...(await fetched(list))], zipName)
}

export const documentCommands = {
  "docs.list": async ({ key }) => {
    const rows = key === "local" ? await all("inv_documents") : await (await reach("/api/documents")).json()
    return JSON.stringify(rows.map(dated))
  },
  "docs.send": ({ value }) => uploads(() => send(JSON.parse(value))),
  "docs.forget": ({ key }) => void held.delete(key),
  "docs.edit": ({ key, value }) => edits(async () => JSON.stringify(await edit(key.split(" "), JSON.parse(value)))),
  "docs.read": ({ value }) => readings(async () => JSON.stringify(await readDocument(JSON.parse(value)))),
  // The key says whether someone's logged in, and has documents in an account.
  "docs.search": async ({ key, value }) => JSON.stringify(await search(JSON.parse(value), key === "server")),
  "docs.move": ({ value }) => uploads(() => move(JSON.parse(value))),
  "docs.delete": async ({ value }) => (await drop(value.split(" ")), ""),
  "docs.fetch": async ({ key, value }) => (await download(JSON.parse(value), key), ""),
}
