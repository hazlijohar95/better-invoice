// The browser's own database. Its name and stores are the ones invoicely has always used, so
// invoices saved by earlier versions are still here.

let opening

function open() {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("invoicelygg", 5)
    request.onupgradeneeded = () => {
      const db = request.result
      for (const name of ["inv_invoices", "inv_images", "inv_default_details"]) {
        if (db.objectStoreNames.contains(name)) continue
        const store = db.createObjectStore(name, { keyPath: "id" })
        if (name !== "inv_default_details") store.createIndex("id", "id", { unique: true })
      }
      // What's written about a document, and apart from it the file and its text, so that listing stays quick.
      // Drafts are invoices that aren't saved yet.
      for (const name of ["inv_documents", "inv_files", "inv_texts", "inv_drafts"]) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: "id" })
      }
    }
    request.onsuccess = () => {
      // Lets another tab upgrade; the next call here opens it again.
      request.result.onversionchange = () => {
        request.result.close()
        opening = undefined
      }
      resolve(request.result)
    }
    request.onerror = () => {
      opening = undefined
      reject(request.error)
    }
  })
  return opening
}

async function run(store, mode, work) {
  const db = await open()
  return new Promise((resolve, reject) => {
    const change = db.transaction(store, mode)
    const request = work(change.objectStore(store))
    // Saved means the whole transaction is on disk, not just that the request was taken.
    change.oncomplete = () => resolve(request.result)
    change.onabort = change.onerror = () => reject(change.error ?? request.error)
  })
}

export const all = async (store) => {
  const rows = await run(store, "readonly", (s) => s.getAll())
  return ["inv_invoices", "inv_documents", "inv_drafts"].includes(store) ? rows : rows.map(plain)
}
export const put = (store, record) => run(store, "readwrite", (s) => s.put(record))
export const remove = (store, id) => run(store, "readwrite", (s) => s.delete(id))

/** What every store holds, as it's stored, so that invoices the app can't read are there too. */
export async function everything() {
  const [invoices, images, defaultDetails, documents, drafts] = await Promise.all(["inv_invoices", "inv_images", "inv_default_details", "inv_documents", "inv_drafts"].map(all))
  return { invoices, images, defaultDetails, documents, drafts }
}

/** Does `work` on the documents, their files and their texts, all of it or none. */
async function onDocuments(work) {
  const db = await open()
  return new Promise((resolve, reject) => {
    const change = db.transaction(["inv_documents", "inv_files", "inv_texts"], "readwrite")
    work(change.objectStore("inv_documents"), change.objectStore("inv_files"), change.objectStore("inv_texts"))
    change.oncomplete = () => resolve()
    change.onabort = () => reject(change.error)
  })
}

export const documentFile = (id) => run("inv_files", "readonly", (s) => s.get(id))

/** What was read in a document, or nothing when it hasn't been. */
export const documentText = async (id) => (await run("inv_texts", "readonly", (s) => s.get(id)))?.text

/** `text` is null when it couldn't be read. */
export const putDocument = (document, file, text) =>
  onDocuments((documents, files, texts) => {
    documents.put({ ...document, read: text !== null })
    files.put(file)
    if (text !== null) texts.put({ id: document.id, text })
  })

export const dropDocuments = (ids) =>
  onDocuments((documents, files, texts) => {
    for (const id of ids) for (const store of [documents, files, texts]) store.delete(id)
  })

/** Changes some fields of each document, and leaves those that are null. `text` is stored with them, if it's given. */
export async function changeDocuments(ids, change, text) {
  const given = Object.fromEntries(Object.entries(change).filter(([, v]) => v != null))
  const changed = []
  await onDocuments((documents, _, texts) => {
    for (const id of ids) {
      documents.get(id).onsuccess = (e) => {
        if (!e.target.result) return
        const now = { ...e.target.result, ...given }
        documents.put(now)
        if (text !== undefined) texts.put({ id, text })
        changed.push(now)
      }
    }
  })
  if (!changed.length) throw new Error("This document is no longer in this browser.")
  return changed
}

/** The ids of the documents that have all of the words in one of `searches`, as `invoice.search_words` gives them. */
export async function findDocuments(searches) {
  const db = await open()
  return new Promise((resolve, reject) => {
    const look = db.transaction(["inv_documents", "inv_texts"], "readonly")
    const found = []
    // One at a time, since all the texts together may be large.
    look.objectStore("inv_documents").openCursor().onsuccess = ({ target: { result: at } }) => {
      if (!at) return
      const d = at.value
      look.objectStore("inv_texts").get(d.id).onsuccess = ({ target: { result } }) => {
        const all = [d.title, d.fileName, d.summary, d.party, d.amount, result?.text].join(" ").toLowerCase()
        if (searches.some((words) => words.every((word) => all.includes(word)))) found.push(d.id)
      }
      at.continue()
    }
    look.oncomplete = () => resolve(found)
    look.onabort = () => reject(look.error)
  })
}

/** Empties every store in one transaction, so that a failure leaves everything as it was. */
export async function clear() {
  const db = await open()
  return new Promise((resolve, reject) => {
    const change = db.transaction(db.objectStoreNames, "readwrite")
    for (const name of db.objectStoreNames) change.objectStore(name).clear()
    change.oncomplete = () => resolve("")
    change.onabort = () => reject(change.error)
  })
}

/**
 * Stores an invoice, unless the one it replaces has been changed since revision `from`. Looking and
 * storing are one transaction, so another tab can't come in between. Without `from` it always does.
 */
export async function save(store, { from, record }) {
  const db = await open()
  return new Promise((resolve, reject) => {
    const change = db.transaction(store, "readwrite")
    const invoices = change.objectStore(store)
    let refusal
    let stored
    const refuse = (message, code) => {
      refusal = Object.assign(new Error(message), { code })
      change.abort()
    }
    const look = invoices.get(record.id)
    look.onsuccess = () => {
      const found = look.result
      if (from != null && !found) return refuse("It's no longer in this browser.", "gone")
      // The save itself may be there already, when it's tried again.
      if (from != null && ![from, record.revision].includes(found.revision ?? "")) {
        return refuse("This invoice was changed in another tab. Try again.", "changed")
      }
      // What happened to it is only ever changed by `changeEvents`, which may have been since it was opened.
      stored = found ? { ...record, events: eventsOf(found) } : record
      invoices.put(stored)
    }
    change.oncomplete = () => resolve(stored)
    change.onabort = () => reject(refusal ?? change.error)
  })
}

/** Adds an event to an invoice, unless it's there already, or takes one back. */
export async function changeEvents(store, { id, add, remove }) {
  const db = await open()
  return new Promise((resolve, reject) => {
    const change = db.transaction(store, "readwrite")
    const invoices = change.objectStore(store)
    let now
    let refusal
    invoices.get(id).onsuccess = ({ target: { result: found } }) => {
      if (!found) {
        refusal = Object.assign(new Error("It's no longer in this browser."), { code: "gone" })
        return change.abort()
      }
      const events = eventsOf(found).filter((e) => e.id !== (add ? add.id : remove))
      now = { ...found, events: add ? [...events, add] : events }
      invoices.put(now)
    }
    change.oncomplete = () => resolve(now)
    change.onabort = () => reject(refusal ?? change.error)
  })
}

/** What happened to an invoice. Earlier versions kept a status and a time of payment instead. */
function eventsOf(r) {
  if (r.events) return r.events
  const paid = { id: "paid", type: "paid", day: r.paidAt == null ? "" : dayOf(r.paidAt) }
  if (r.status === "success") return [paid]
  return r.status === "refunded" ? [paid, { id: "refunded", type: "refunded" }] : []
}

/** Invoices as text, one on each line. One that isn't an invoice becomes a line the app can't read. */
export const lines = (records) => records.map(line).join("\n")

function line(record) {
  try {
    return JSON.stringify(withDays(record))
  } catch {
    return "null"
  }
}

/** `YYYY-MM-DD` in the reader's time zone. */
export function dayOf(time) {
  const d = new Date(time)
  return Number.isNaN(d.getTime()) ? "" : `${String(d.getFullYear()).padStart(4, "0")}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

const milliseconds = (x) => (x == null ? null : new Date(x).getTime() || 0)
const asDay = (x) => (typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : x ? dayOf(x) : "")

/** Fills in the day an invoice was created, which depends on where the reader is. */
export const withDays = (r) => localInvoice({ ...r, createdDay: dayOf(r.createdAt) })

function plain(r) {
  return { ...r, createdAt: milliseconds(r.createdAt) ?? 0, updatedAt: milliseconds(r.updatedAt) ?? 0 }
}

/** Earlier versions stored dates as Date objects, and pictures beside a link that no longer works. */
function localInvoice(r) {
  const { logoBase64, signatureBase64, ...company } = r.invoiceFields.companyDetails
  const picture = (url, copy) => copy || (url?.startsWith("data:") ? url : null)
  const details = r.invoiceFields.invoiceDetails
  return {
    ...plain(r),
    events: eventsOf(r),
    invoiceFields: {
      ...r.invoiceFields,
      companyDetails: { ...company, logo: picture(company.logo, logoBase64), signature: picture(company.signature, signatureBase64) },
      invoiceDetails: { ...details, date: asDay(details.date), dueDate: details.dueDate ? asDay(details.dueDate) : null },
    },
  }
}
