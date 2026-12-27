// Runs the app, which is written in Blood and built to app.wasm. The app holds all the state and
// writes all the HTML; this file sends it what happened and carries out what it asks for.

import { describe, documentCommands, dropped, forgetThumbs, pasted, saveBundle, showThumbs } from "./documents.js"
import { morphChildren } from "./morph.js"
import { checked, reach, saveFile } from "./net.js"
import { all, changeEvents, clear, closeMonths, dayOf, everything, lines, put, remove, reopenMonths, save, withDays } from "./store.js"
import { syncViewer } from "./viewer.js"

const root = document.getElementById("app")
document.documentElement.classList.toggle("mac", /Mac|iPhone|iPad/.test(navigator.platform))
const REPLY = 0
const FILE = 1

const { instance } = await WebAssembly.instantiateStreaming(fetch("/app/app.wasm"), {})
const wasm = instance.exports
wasm.__wasm_call_ctors?.()
const app = wasm.inv_new()

/** Copies each value into wasm memory for the length of one call. */
function withBytes(values, call) {
  const at = values.map((v) => wasm.blood_alloc(v.length, 16) >>> 0)
  // Taken after the last allocation: growing the memory detaches earlier views of it.
  values.forEach((v, i) => new Uint8Array(wasm.memory.buffer, at[i], v.length).set(v))
  try {
    return call(...at.flatMap((p, i) => [p, values[i].length]))
  } finally {
    at.forEach((p, i) => wasm.blood_free(p, values[i].length))
  }
}

function read(which, size) {
  if (!size) return new Uint8Array()
  const at = wasm.blood_alloc(size, 16) >>> 0
  wasm.inv_read(app, which, at, size)
  const bytes = new Uint8Array(wasm.memory.buffer, at, size).slice()
  wasm.blood_free(at, size)
  return bytes
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

let unsaved = false

// Tells the app how to read `1,500`, which is one and a half in half the world.
const point = new Intl.NumberFormat().format(1.5).includes(",") ? "," : "."

function send(name, { key = "", value = "", ok = true, code = "" } = {}) {
  const now = Date.now()
  const event = encoder.encode(JSON.stringify({ name, key, value, ok, code, now, today: dayOf(now), point, id: crypto.randomUUID() }))
  const size = withBytes([event], (at, length) => wasm.inv_send(app, at, length)) >>> 0
  if (!size) throw new Error(`The app could not read the event ${name}`)
  const reply = JSON.parse(decoder.decode(read(REPLY, size)))
  document.title = reply.title
  unsaved = reply.unsaved
  const next = document.createElement("template")
  next.innerHTML = reply.html
  const beside = root.querySelector("[data-peek]")
  const was = beside?.dataset.peek
  const inside = beside?.contains(document.activeElement)
  const noting = root.querySelector(".noting")
  morphChildren(root, next.content)
  followPeek(was, inside)
  followNoting(noting)
  for (const d of root.querySelectorAll("dialog[data-modal]:not([open])")) d.showModal()
  // A redraw takes away where an open menu was put, and may have moved its button.
  root.querySelectorAll(".menu:popover-open").forEach(placeMenu)
  showThumbs(root)
  syncViewer(root)
  for (const command of reply.commands) carryOut(command, reply.pages)
}

/** The focus goes into the panel beside a list when it opens, and back to the link that opened it when it closes. */
function followPeek(was, inside) {
  const now = root.querySelector("[data-peek]")
  if (now && now.dataset.peek !== was) {
    now.querySelector(".peek-body").scrollTo(0, 0)
    now.focus({ preventScroll: true })
  } else if (!now && inside) root.querySelector(`a[data-on="peek"][data-key="${CSS.escape(was)}"]`)?.focus({ preventScroll: true })
}

/** The same for the panel next to it, which starts at its first field. */
function followNoting(was) {
  const now = root.querySelector(".noting")
  if (now && !was) now.querySelector("select, input")?.focus({ preventScroll: true })
  else if (was && !now && document.activeElement === document.body) root.querySelector(".peek footer button")?.focus({ preventScroll: true })
}

// Commands

const timers = new Map()

/** A stored record as text. Only an invoice says which day it was created. */
const dated = (store, record) => JSON.stringify(store === "inv_invoices" ? withDays(record) : record)

const commands = {
  ...documentCommands,
  "db.all": async ({ key }) => JSON.stringify(await all(key)),
  "db.invoices": async ({ key }) => lines(await all(key)),
  "db.lines": async ({ key }) => (await all(key)).map((r) => JSON.stringify(r)).join("\n"),
  "db.save": async ({ key, value }) => dated(key, await save(key, JSON.parse(value))),
  "db.event": async ({ key, value }) => dated(key, await changeEvents(key, JSON.parse(value))),
  "db.put": async ({ key, value }) => (await put(key, JSON.parse(value)), value),
  "db.delete": async ({ key, value }) => (await remove(key, value), ""),
  "db.close": async ({ value }) => JSON.stringify(await closeMonths(JSON.parse(value))),
  "db.reopen": async ({ value }) => (await reopenMonths(value), ""),
  async "db.clear"() {
    commands.forget({ key: "sample" })
    await clear()
    forgetThumbs()
  },
  http: ({ key, value }) => inTurn(key, () => request({ key, value })),
  // An address of this site is copied whole.
  clip: ({ key, value }) => navigator.clipboard.writeText(key === "address" ? location.origin + value : value).then(() => ""),
  image: async ({ key }) => dataUrl(await (await checked(await fetch(key))).blob()),
  fonts: loadFonts,
  later({ key, value }) {
    clearTimeout(timers.get(key))
    timers.set(key, setTimeout(() => send(key), Number(value)))
  },
  go({ key }) {
    history.pushState(null, "", key)
    send("go", { key })
    root.querySelector("main").scrollTo(0, 0)
  },
  // To an app that asked something, with the answer.
  leave: ({ key }) => location.replace(key),
  address: ({ key }) => history.pushState(null, "", key),
  replace: ({ key }) => history.replaceState(null, "", key),
  top: () => root.querySelector("main").scrollTo(0, 0),
  // Small choices about how things look. A browser that keeps nothing just forgets them.
  remember({ key, value }) {
    try {
      localStorage.setItem(key, value)
    } catch {}
  },
  recall({ key }) {
    try {
      return localStorage.getItem(key)
    } catch {}
  },
  forget({ key }) {
    try {
      localStorage.removeItem(key)
    } catch {}
  },
  // From theme.js, which runs before this.
  theme: ({ key }) => setTheme(key),
  toast: ({ key, value, tag }) => toast(key, value, tag),
  show: (_, pages) => showPages(pages),
  pdf({ key, value }) {
    const file = new File([read(FILE, wasm.inv_file_size(app) >>> 0)], value, { type: "application/pdf" })
    if (key === "view-pdf") openFile(file)
    else saveFile(file, value)
  },
  bundle({ key, value }) {
    const { pdf, documents } = JSON.parse(value)
    return saveBundle(new File([read(FILE, wasm.inv_file_size(app) >>> 0)], pdf, { type: "application/pdf" }), documents, key)
  },
  // Text as a file, `key` being its type. Excel takes the mark at its start to mean that it's UTF-8.
  text: ({ key, value, tag }) => saveFile(new Blob(["\ufeff", value], { type: `${key};charset=utf-8` }), tag),
  copy: saveCopy,
  print: () => print(),
  png: ({ value }, pages) => savePictures(pages, value),
}

async function carryOut(command, pages) {
  let answer
  try {
    answer = { ok: true, value: (await commands[command.name](command, pages)) ?? "" }
  } catch (error) {
    console.error(error)
    answer = { ok: false, value: error instanceof Error ? error.message : String(error), code: typeof error.code === "string" ? error.code : "" }
    // Nothing is waiting for the answer, or asking again would fail the same way.
    if (!command.then || command.name === "fonts") return toast("bad", "Something went wrong", answer.value)
  }
  if (command.then) send(command.then, { key: command.tag, ...answer })
}

/** Fills in the days something was made and last used, which depend on where the reader is. */
const withUse = (x, at, day) => ({ ...x, createdDay: dayOf(x.createdAt), [day]: x[at] ? dayOf(x[at]) : "" })

// Changes to one thing go one after the other: the second is made on top of the first, and would be refused before it.
const turns = new Map()
function inTurn(key, work) {
  const [method, path] = key.split(" ")
  if (method === "GET") return work()
  const before = turns.get(path)
  const mine = before ? before.then(work, work) : work()
  turns.set(path, mine)
  const done = () => turns.get(path) === mine && turns.delete(path)
  mine.then(done, done)
  return mine
}

async function request({ key, value }) {
  const [method, path] = key.split(" ")
  const response = await reach(path, {
    method,
    headers: value ? { "Content-Type": "application/json" } : {},
    body: value || undefined,
  })
  const text = await response.text()
  if (key === "GET /api/keys") return JSON.stringify(JSON.parse(text).map((k) => withUse(k, "usedAt", "usedDay")))
  if (key === "GET /api/apps") {
    const { address, apps } = JSON.parse(text)
    return JSON.stringify({ address, apps: apps.map((a) => withUse(a, "usedAt", "usedDay")) })
  }
  if (key === "GET /api/webhooks") return JSON.stringify(JSON.parse(text).map((w) => withUse(w, "sentAt", "sentDay")))
  if (!text || !path.startsWith("/api/invoices")) return text
  const found = JSON.parse(text)
  return Array.isArray(found) ? lines(found) : JSON.stringify(withDays(found))
}

async function loadFonts({ key }) {
  await Promise.all(
    key.split("\n").map(async (file) => {
      const bytes = new Uint8Array(await (await checked(await fetch(`/fonts/${file}`))).arrayBuffer())
      const added = withBytes([encoder.encode(file), bytes], (name, nameSize, at, size) => wasm.inv_font(app, name, nameSize, at, size))
      if (!added) throw new Error(`The font ${file} could not be read.`)
    }),
  )
}

/** A chosen picture as a data URL. A photo is stored the way it's shown: a PDF doesn't know which way it was held. */
async function pictureUrl(file) {
  if (file.type !== "image/jpeg") return dataUrl(file)
  const photo = await createImageBitmap(file)
  const part = Math.min(1, 1600 / Math.max(photo.width, photo.height))
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(1, Math.round(photo.width * part))
  canvas.height = Math.max(1, Math.round(photo.height * part))
  canvas.getContext("2d").drawImage(photo, 0, 0, canvas.width, canvas.height)
  photo.close()
  return canvas.toDataURL("image/jpeg", 0.92)
}

function dataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

// The preview

function showPages(pages) {
  const preview = document.getElementById("preview")
  if (preview) preview.innerHTML = pages.join("")
}

function openFile(file) {
  const url = URL.createObjectURL(file)
  if (!window.open(url, "_blank")) toast("bad", "The PDF was blocked", "Allow pop-ups for this site, or download the PDF.")
  setTimeout(() => URL.revokeObjectURL(url), 600_000)
}

/** The server only names the pictures, so each is fetched by itself. */
async function wholeAccount() {
  const data = JSON.parse(await request({ key: "GET /api/me/data" }))
  for (const p of data.pictures) p.url = JSON.parse(await request({ key: `GET /api/pictures/${p.id}` })).url
  for (const i of data.images) i.url = await commands.image({ key: `/api/images/${i.id}` })
  return data
}

/** Everything in this browser or in the account, as one JSON file. */
async function saveCopy({ key, value }) {
  const data = key === "server" ? await wholeAccount() : await everything(value)
  const now = Date.now()
  const text = JSON.stringify({ savedAt: new Date(now).toISOString(), ...data }, null, 2)
  saveFile(new Blob([text], { type: "application/json" }), `invoices-${key === "server" ? "account" : "browser"}-${dayOf(now)}.json`)
}

/** One PNG for each page, at three times the size of the page on screen. */
async function savePictures(pages, name) {
  for (const [i, svg] of pages.entries()) {
    const picture = new Image()
    picture.src = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }))
    await picture.decode().finally(() => URL.revokeObjectURL(picture.src))
    const canvas = document.createElement("canvas")
    canvas.width = 595 * 3
    canvas.height = 842 * 3
    canvas.getContext("2d").drawImage(picture, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise((done) => canvas.toBlob(done, "image/png"))
    if (!blob) throw new Error("This browser could not make the picture.")
    saveFile(blob, pages.length > 1 ? name.replace(/\.png$/, `-${i + 1}.png`) : name)
  }
}

// Messages

const toasts = document.createElement("div")
toasts.className = "toasts"
toasts.setAttribute("role", "status")
toasts.popover = "manual"
document.body.append(toasts)

function toast(look, title, text) {
  const box = document.createElement("div")
  box.className = `toast ${look}`
  const strong = document.createElement("strong")
  strong.textContent = title
  box.append(strong)
  if (text) {
    const p = document.createElement("p")
    p.textContent = text
    box.append(p)
  }
  toasts.append(box)
  // Shown again so that it's above a dialog opened since.
  if (toasts.matches(":popover-open")) toasts.hidePopover()
  toasts.showPopover()
  setTimeout(() => {
    box.classList.add("leaving")
    setTimeout(() => box.remove(), 260)
  }, look === "bad" ? 8000 : 4000)
}

// Events

// The app's own addresses, as the page lists them: each is the whole path, or all of it up to a `*`.
const screens = root.dataset.screens.split(" ")
const isScreen = (path) => screens.some((s) => (s.endsWith("*") ? path.startsWith(s.slice(0, -1)) : path === s))

document.addEventListener("click", (e) => {
  if (!(e.target instanceof Element)) return
  const link = e.target.closest("a[href]")
  // A place on the open page, which isn't an address of its own.
  if (link?.getAttribute("href").startsWith("#")) {
    e.preventDefault()
    document.getElementById(link.hash.slice(1))?.scrollIntoView()
    return
  }
  if (link && link.origin === location.origin && isScreen(link.pathname) && !link.target && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
    e.preventDefault()
    // One that opens beside the list, and only leads to its address in a new tab.
    if (link.dataset.on) return send(link.dataset.on, { key: link.dataset.key })
    document.documentElement.classList.remove("sidebar-open")
    send("visit", { key: link.pathname + link.search })
    return
  }
  if (e.target.closest("[data-sidebar]")) {
    document.documentElement.classList.toggle("sidebar-open")
    return
  }
  if (e.target.closest("[data-widen]")) {
    commands.remember({ key: "width", value: document.documentElement.classList.toggle("narrow") ? "narrow" : "" })
    return
  }
  if (e.target.closest("[data-fold]")) {
    commands.remember({ key: "side", value: document.documentElement.classList.toggle("unsided") ? "hidden" : "" })
    return
  }
  if (e.target.matches(".screen") || !e.target.closest(".sidebar")) document.documentElement.classList.remove("sidebar-open")
  // A click on a dialog itself, not on anything in it, is a click on the backdrop.
  if (e.target.matches("dialog[data-modal]")) return send("close")
  const button = e.target.closest("[data-on]")
  if (!button || (e.detail > 1 && "once" in button.dataset)) return
  button.closest("[popover]")?.hidePopover()
  send(button.dataset.on, { key: button.dataset.key })
  // The new line is there now, to be written on.
  if ("addLine" in button.dataset) root.querySelector("[data-sort-list] > :last-child input")?.focus()
})

// Enter goes to the next line of the invoice, and adds one after the last.
root.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.isComposing || !e.target.matches("[data-sort-list] input")) return
  e.preventDefault()
  const next = e.target.closest("[data-row]").nextElementSibling
  if (next) next.querySelector("input").focus()
  else root.querySelector("[data-add-line]").click()
})

// Someone else may have logged in, or out, in another tab.
addEventListener("storage", ({ key, newValue }) => {
  if (key === "account") send("account", { value: newValue ?? "" })
})

// Text that's saved while it's being written: shortly after a pause, or on leaving the field.
let writing

function commit() {
  if (!writing) return
  const { field, timer } = writing
  clearTimeout(timer)
  writing = undefined
  send(field.dataset.commit, { key: field.dataset.key, value: field.value })
}

root.addEventListener("change", (e) => {
  // A date or a month is a change with each digit of it, such as the 1st on the way to the 15th.
  if (writing?.field === e.target && !["date", "month"].includes(e.target.type)) commit()
})

root.addEventListener("focusout", (e) => {
  if (writing?.field === e.target) commit()
})

root.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.isComposing || !e.target.matches("[data-line]")) return
  e.preventDefault()
  e.target.blur()
})

root.addEventListener("input", (e) => {
  const { input, key } = e.target.dataset
  if (e.target.dataset.commit) {
    if (writing?.field !== e.target) commit()
    clearTimeout(writing?.timer)
    writing = { field: e.target, timer: setTimeout(commit, 800) }
  }
  if (input) send(input, { key, value: e.target.type === "checkbox" ? (e.target.checked ? "on" : "off") : e.target.value })
})

root.addEventListener("change", async (e) => {
  const { file: name, files: many, text, key } = e.target.dataset
  if (text) {
    const [file] = e.target.files
    e.target.value = ""
    if (file) await sendText(text, file)
    return
  }
  if (many) {
    const files = [...e.target.files].map((file) => ({ file }))
    e.target.value = ""
    if (files.length) send(many, { value: await describe(files) })
    return
  }
  const [file] = e.target.files ?? []
  if (!name || !file) return
  e.target.value = ""
  // The app has its own, smaller limit. This one is only so that a huge file isn't read at all.
  if (file.size > 5_000_000) return send(name, { key, ok: false, value: "The file is too large." })
  try {
    send(name, { key, value: await pictureUrl(file) })
  } catch {
    send(name, { key, ok: false, value: "This file isn't a picture that can be read." })
  }
})

/** A file's text. Older programs write one byte for each letter, which isn't valid UTF-8 for é or £. */
async function sendText(name, file) {
  if (file.size > 2_000_000) return send(name, { key: file.name, ok: false, value: "The file is too large." })
  try {
    const bytes = await file.arrayBuffer()
    let value
    try {
      value = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    } catch {
      value = new TextDecoder("windows-1252").decode(bytes)
    }
    send(name, { key: file.name, value })
  } catch {
    send(name, { key: file.name, ok: false, value: "This file can't be read." })
  }
}

// Dropping or pasting files, on any screen without an open dialog. A button that chooses files takes
// what's dropped on it by itself.
const takesFiles = (transfer) => transfer?.types.includes("Files") && root.querySelector("[data-drop]") && !root.querySelector("dialog[open]")
const dropping = (on) => document.documentElement.classList.toggle("dropping", on)

const isChooser = (e) => e.target instanceof Element && e.target.matches('input[type="file"]')
document.addEventListener("dragover", (e) => {
  if (isChooser(e)) return dropping(false)
  if (!takesFiles(e.dataTransfer)) return
  e.preventDefault()
  e.dataTransfer.dropEffect = "copy"
  dropping(true)
})
// Without a related element it left the window, not just one part of the page for another.
document.addEventListener("dragleave", (e) => {
  if (!e.relatedTarget) dropping(false)
})
document.addEventListener("drop", async (e) => {
  dropping(false)
  if (isChooser(e) || !takesFiles(e.dataTransfer)) return
  e.preventDefault()
  const reader = root.querySelector("[data-text]")
  if (reader) return sendText(reader.dataset.text, e.dataTransfer.files[0])
  const files = dropped(e.dataTransfer)
  if (files.length) send("vault.add", { value: await describe(files) })
})
const isField = (target) => target instanceof Element && target.closest("input, textarea, select")
document.addEventListener("paste", async (e) => {
  // Cells copied from a spreadsheet come with a picture of them, but a field wants the text.
  if (isField(e.target) || !takesFiles(e.clipboardData)) return
  e.preventDefault()
  const files = pasted(e.clipboardData)
  if (files.length) send("vault.add", { value: await describe(files) })
})

// The arrow keys go to the document before or after the open one.
document.addEventListener("keydown", (e) => {
  const which = { ArrowLeft: "previous", ArrowRight: "next" }[e.key]
  if (!which || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || isField(e.target) || root.querySelector("dialog[open], .menu:popover-open")) return
  // In a preview that's wider than its window they scroll.
  const preview = e.target instanceof Element && e.target.closest(".viewer-body")
  if (preview && (preview.matches(".sheet-view") || preview.scrollWidth > preview.clientWidth)) return
  root.querySelector(`[data-step="${which}"]`)?.click()
})

root.addEventListener("submit", (e) => {
  e.preventDefault()
  if (e.target.dataset.submit) send(e.target.dataset.submit)
})

// Escape closes a dialog through the app, which may be in the middle of saving.
root.addEventListener("cancel", (e) => {
  if (!e.target.matches("dialog")) return
  e.preventDefault()
  send("close")
}, true)

// The panels beside a list close one at a time. A date or a list of choices that's open takes the key first.
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || e.defaultPrevented || !root.querySelector("[data-peek]") || root.querySelector("dialog[open], .menu:popover-open")) return
  send(root.querySelector(".noting") ? "close" : "peek")
})

// Menus open beside their button, inside the window.
function placeMenu(menu) {
  const button = root.querySelector(`[popovertarget="${CSS.escape(menu.id)}"]`).getBoundingClientRect()
  // Not its rectangle, which is smaller while it's opening.
  const { offsetWidth: width, offsetHeight: height } = menu
  const below = button.bottom + 4 + height <= innerHeight
  menu.style.top = `${Math.max(8, below ? button.bottom + 4 : button.top - 4 - height)}px`
  menu.style.left = `${Math.max(8, Math.min(button.right - width, innerWidth - width - 8))}px`
  menu.style.transformOrigin = below ? "top right" : "bottom right"
}

root.addEventListener("toggle", (e) => {
  if (e.target.matches(".menu") && e.newState === "open") placeMenu(e.target)
}, true)

// The search opens with ⌘K, and ⌘S saves what the bar says isn't saved. In the search the focus stays
// in the field, and the arrow keys move through what's found.
document.addEventListener("keydown", (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return
  const key = e.key.toLowerCase()
  if (key === "k") {
    e.preventDefault()
    if (root.querySelector("dialog.palette")) send("close")
    else send("search")
  }
  if (key === "s" && root.querySelector(".editor, .purchase")) {
    e.preventDefault()
    if (!root.querySelector("dialog[open]")) root.querySelector("[data-save]")?.click()
  }
})

root.addEventListener("keydown", (e) => {
  const search = e.target.dataset?.moves
  const what = { ArrowDown: "down", ArrowUp: "up", Enter: "enter" }[e.key]
  if (!search || !what || e.isComposing) return
  e.preventDefault()
  send(`${search}.${what}`)
  root.querySelector('[role="option"][aria-selected="true"]')?.scrollIntoView({ block: "nearest" })
})

// Reordering items: drag the grip, or use the arrow keys on it.
root.addEventListener("keydown", (e) => {
  const row = e.target.closest?.("[data-grip]")?.closest("[data-row]")
  const by = { ArrowUp: -1, ArrowDown: 1 }[e.key]
  if (!row || !by) return
  e.preventDefault()
  const from = Number(row.dataset.row)
  const list = row.parentElement
  if (!list.children[from + by]) return
  send("move", { key: String(from), value: String(from + by) })
  list.children[from + by].querySelector("[data-grip]").focus()
})

root.addEventListener("pointerdown", (e) => {
  const row = e.target.closest("[data-grip]")?.closest("[data-row]")
  if (row) return dragRow(e, row)
  if (e.target.matches("[data-draw]")) startStroke(e)
})

function dragRow(e, row) {
  e.preventDefault()
  const list = row.parentElement
  const from = Number(row.dataset.row)
  const spots = [...list.children].map((r) => r.getBoundingClientRect())
  let to = from
  const drag = new AbortController()
  row.classList.add("dragging")
  const move = (m) => {
    row.style.transform = `translateY(${m.clientY - e.clientY}px)`
    const top = spots[from].top + m.clientY - e.clientY
    const bottom = top + spots[from].height
    // It passes a row once its leading edge crosses that row's middle.
    to = spots.filter((s, i) => i !== from && s.top + s.height / 2 < (i > from ? bottom : top)).length
    ;[...list.children].forEach((r, i) => {
      if (r === row) return
      const shift = i > from && i <= to ? -spots[from].height : i < from && i >= to ? spots[from].height : 0
      r.style.transform = shift ? `translateY(${shift}px)` : ""
    })
  }
  const done = (drop) => () => {
    drag.abort()
    row.classList.remove("dragging")
    for (const r of list.children) r.style.transform = ""
    if (drop && to !== from) send("move", { key: String(from), value: String(to) })
  }
  addEventListener("pointermove", move, drag)
  addEventListener("pointerup", done(true), drag)
  addEventListener("pointercancel", done(false), drag)
}

// Drawing a signature

function startStroke(e) {
  const canvas = e.target
  const pen = canvas.getContext("2d")
  const at = (p) => {
    const box = canvas.getBoundingClientRect()
    return [((p.clientX - box.left) / box.width) * canvas.width, ((p.clientY - box.top) / box.height) * canvas.height]
  }
  e.preventDefault()
  canvas.setPointerCapture(e.pointerId)
  canvas.dataset.drawn = "yes"
  pen.lineWidth = 6
  pen.lineCap = pen.lineJoin = "round"
  pen.strokeStyle = "#000"
  pen.beginPath()
  pen.moveTo(...at(e))
  pen.lineTo(...at(e))
  pen.stroke()
  const move = (m) => {
    pen.lineTo(...at(m))
    pen.stroke()
  }
  canvas.addEventListener("pointermove", move)
  canvas.addEventListener("lostpointercapture", () => canvas.removeEventListener("pointermove", move), { once: true })
}

root.addEventListener("click", (e) => {
  const canvas = document.getElementById("signature")
  if (!canvas) return
  if (e.target.closest("[data-draw-clear]")) {
    canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height)
    delete canvas.dataset.drawn
  }
  if (e.target.closest("[data-draw-done]")) {
    if (canvas.dataset.drawn) send("upload", { key: "signature", value: canvas.toDataURL("image/png") })
    else toast("bad", "Nothing drawn yet", "Sign in the box first.")
  }
})

addEventListener("popstate", () => {
  // What was being written belongs to the screen that's being left.
  commit()
  send("back", { key: location.pathname + location.search })
})
// On paper there are no pages to turn.
addEventListener("beforeprint", () => send("printing", { value: "on" }))
addEventListener("afterprint", () => send("printing"))
addEventListener("beforeunload", (e) => {
  if (unsaved || writing) e.preventDefault()
})

document.documentElement.classList.toggle("unsided", commands.recall({ key: "side" }) === "hidden")
document.documentElement.classList.toggle("narrow", commands.recall({ key: "width" }) === "narrow")
send("start", { key: location.pathname + location.search, value: chosenTheme() })
if (new URLSearchParams(location.search).get("login") === "failed") {
  history.replaceState(null, "", location.pathname)
  toast("bad", "Sign-in failed", "Google didn't confirm who you are. Please try again.")
}
