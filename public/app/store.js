// The browser's own database. Its name and stores are the ones invoicely has always used, so
// invoices saved by earlier versions are still here.

let opening

function open() {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("invoicelygg", 2)
    request.onupgradeneeded = () => {
      const db = request.result
      for (const name of ["inv_invoices", "inv_images", "inv_default_details"]) {
        if (db.objectStoreNames.contains(name)) continue
        const store = db.createObjectStore(name, { keyPath: "id" })
        if (name !== "inv_default_details") store.createIndex("id", "id", { unique: true })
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

export const all = async (store) => (await run(store, "readonly", (s) => s.getAll())).map(store === "inv_invoices" ? withDays : plain)
export const put = (store, record) => run(store, "readwrite", (s) => s.put(record))
export const remove = (store, id) => run(store, "readwrite", (s) => s.delete(id))

/** `YYYY-MM-DD` in the reader's time zone. */
export function dayOf(time) {
  const d = new Date(time)
  return Number.isNaN(d.getTime()) ? "" : `${String(d.getFullYear()).padStart(4, "0")}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
}

const milliseconds = (x) => (x == null ? null : new Date(x).getTime() || 0)
const asDay = (x) => (typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : x ? dayOf(x) : "")

/** Fills in the days an invoice was created and paid, which depend on where the reader is. */
export const withDays = (r) => localInvoice({ ...r, createdDay: dayOf(r.createdAt), paidDay: r.paidAt == null ? null : dayOf(r.paidAt) })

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
    paidAt: milliseconds(r.paidAt),
    invoiceFields: {
      ...r.invoiceFields,
      companyDetails: { ...company, logo: picture(company.logo, logoBase64), signature: picture(company.signature, signatureBase64) },
      invoiceDetails: { ...details, date: asDay(details.date), dueDate: details.dueDate ? asDay(details.dueDate) : null },
    },
  }
}
