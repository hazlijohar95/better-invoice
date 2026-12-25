// The Worker as it's deployed, with the API's wasm, on Cloudflare's own runtime. R2 is Miniflare's,
// and Neon is a real Postgres in this process that speaks Neon's HTTP protocol.

import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import { after, before, beforeEach, test } from "node:test"
import { PGlite } from "@electric-sql/pglite"
import { Miniflare, Response } from "miniflare"
import { build } from "vite"

const ROOT = new URL("..", import.meta.url)
const SITE = "https://vault.test"
const DAY = 86_400_000

let db
let worker
/** What becomes of the next transaction that contains this text: its answer gets lost. */
let loseAnswerTo

const asSent = new Proxy({}, { get: () => (value) => value, has: () => true })

async function neon(request) {
  const body = await request.json()
  const queries = body.queries ?? [body]
  const results = await db.transaction(async (tx) => {
    const out = []
    for (const { query, params } of queries) {
      const { rows, fields, affectedRows } = await tx.query(query, params, { rowMode: "array", parsers: asSent })
      out.push({ fields, rows, rowCount: affectedRows || rows.length, command: "", rowAsArray: true })
    }
    return out
  })
  if (loseAnswerTo && queries.some(({ query }) => query.includes(loseAnswerTo))) {
    loseAnswerTo = undefined
    return new Response("the connection was lost", { status: 502 })
  }
  return Response.json(body.queries ? { results } : results[0])
}

async function bundle() {
  const { output } = (
    await build({
      root: ROOT.pathname,
      configFile: false,
      logLevel: "warn",
      publicDir: false,
      build: {
        write: false,
        target: "es2024",
        lib: { entry: "worker/index.ts", formats: ["es"] },
        rolldownOptions: { external: [/^cloudflare:/, /\.wasm$/] },
      },
    })
  )[0]
  return output[0].code
}

before(async () => {
  db = new PGlite()
  const migrations = (await readdir(new URL("migrations", ROOT))).sort()
  for (const name of migrations) await db.exec(await readFile(new URL(`migrations/${name}`, ROOT), "utf8"))
  const text = (value) => ({ type: "text", value })
  worker = new Miniflare({
    workers: [
      {
        config: {
          name: "invoicely",
          compatibilityDate: "2026-11-17",
          manifest: {
            mainModule: "index.js",
            modules: {
              "index.js": { type: "esm", contents: await bundle() },
              "api.wasm": { type: "wasm", contents: await readFile(new URL("worker/api.wasm", ROOT)) },
            },
          },
          env: {
            DATABASE_URL: text("postgres://user:password@db.test/invoicely"),
            GOOGLE_CLIENT_ID: text(""),
            GOOGLE_CLIENT_SECRET: text(""),
            DOCUMENTS: { type: "r2", name: "documents" },
          },
        },
        dev: { outboundService: { type: "fetcher", handler: neon } },
      },
    ],
  })
  await worker.ready
})

after(async () => {
  await worker?.dispose()
  await db?.close()
})

beforeEach(async () => {
  loseAnswerTo = undefined
  await db.exec("DELETE FROM users")
  const bucket = await worker.getR2Bucket("DOCUMENTS")
  for (const key of await stored()) await bucket.delete(key)
  for (const name of ["ada", "eve"]) {
    await db.query("INSERT INTO users(id, google_id, email, name, syncs, created_at) VALUES($1, $1, $1, $1, 1, 1)", [name])
    await db.query("INSERT INTO sessions VALUES($1, $2, $3)", [createHash("sha256").update(name).digest("hex"), name, Date.now() + DAY])
  }
})

async function stored() {
  const { objects } = await (await worker.getR2Bucket("DOCUMENTS")).list()
  return objects.map((o) => o.key)
}

const call = (who, method, path, { type = "application/octet-stream", ...rest } = {}) =>
  worker.dispatchFetch(`${SITE}/api/documents${path}`, { method, ...rest, headers: { Cookie: `invoicely_session=${who}`, ...(rest.body && { "Content-Type": type }), ...rest.headers } })
const add = (who, id, text) => call(who, "POST", `?id=${id}&name=${id}.csv`, { body: text })
const remove = (who, ...ids) => call(who, "POST", "/delete", { type: "application/json", body: JSON.stringify({ ids }) })

test("a file goes to R2 whole, with its own sum, and comes back as it was", async () => {
  const text = "a,b\n".repeat(200_000)
  const made = await add("ada", "one", text)
  assert.equal(made.status, 201)
  const d = await made.json()
  assert.deepEqual([d.size, d.format, d.hash], [text.length, "csv", createHash("sha256").update(text).digest("hex")])
  assert.deepEqual(await stored(), ["documents/ada/one"])

  const file = await call("ada", "GET", "/one/file")
  assert.equal(await file.text(), text)
  assert.equal(file.headers.get("X-File"), null)
  assert.match(file.headers.get("Content-Disposition"), /^attachment/)
  const same = await call("ada", "GET", "/one/file", { headers: { "If-None-Match": file.headers.get("ETag") } })
  assert.equal(same.status, 304)

  const other = await call("eve", "GET", "/one/file")
  assert.equal(other.status, 404)
  await other.text()
  assert.equal((await remove("ada", "one")).status, 204)
  assert.deepEqual(await stored(), [])
})

test("the same file again is the document that's there, and isn't kept twice", async () => {
  await (await add("ada", "one", "a,b")).json()
  const again = await add("ada", "two", "a,b")
  assert.equal(again.status, 200)
  assert.equal((await again.json()).id, "one")
  assert.deepEqual(await stored(), ["documents/ada/one"])
})

test("a document whose answer got lost still has its file", async () => {
  loseAnswerTo = "INSERT INTO documents"
  const lost = await add("ada", "one", "a,b")
  assert.equal(lost.status, 500)
  await lost.text()
  // The browser tries again, hears that it's there, and lets go of its own copy.
  assert.equal((await add("ada", "one", "a,b")).status, 200)
  const file = await call("ada", "GET", "/one/file")
  assert.equal(file.status, 200)
  assert.equal(await file.text(), "a,b")
})

/** Runs the daily job as if it were `days` from now. */
const sweep = async (days) => (await worker.getWorker()).scheduled({ scheduledTime: new Date(Date.now() + days * DAY) })

test("files that no document has are swept up after a day", async () => {
  for (const id of ["one", "two"]) assert.equal((await add("ada", id, id)).status, 201)
  assert.equal((await call("ada", "PUT", "/one/thumb", { body: Buffer.from("\xff\xd8\xff\xe0", "latin1") })).status, 200)
  const bucket = await worker.getR2Bucket("DOCUMENTS")
  // The same document id under another owner is another document.
  const strays = ["documents/ada/gone", "documents/eve/one", "thumbs/ada/gone"]
  for (const name of strays) await bucket.put(name, "x")
  const ours = ["documents/ada/one", "documents/ada/two", "thumbs/ada/one"]

  await sweep(0.9)
  assert.deepEqual(await stored(), [...ours, ...strays].sort())
  await sweep(1.1)
  assert.deepEqual(await stored(), ours)
})

test("nothing is swept up when most files seem to have no document", async () => {
  assert.equal((await add("ada", "one", "a,b")).status, 201)
  await db.exec("DELETE FROM documents")
  await sweep(2)
  assert.deepEqual(await stored(), ["documents/ada/one"])
})

test("documents are changed together and found by their text in Postgres", async () => {
  for (const id of ["one", "two"]) assert.equal((await add("ada", id, id)).status, 201)
  const put = (who, path, value) => call(who, "PUT", path, { type: "application/json", body: JSON.stringify(value) })
  const changed = await (await put("ada", "", { ids: ["one", "two"], edit: { party: "Kedai Ñandú", amount: "12.50" } })).json()
  assert.deepEqual(changed.map((d) => [d.party, d.amount, d.read]), Array(2).fill(["Kedai Ñandú", "12.50", false]))
  assert.equal((await (await put("ada", "/one/text", { text: "Paid 100% to a_b\\c" })).json()).read, true)

  const find = async (who, q) => (await (await call(who, "GET", `/search?${new URLSearchParams({ q })}`)).json()).ids
  assert.deepEqual(await find("ada", "ñandú 12.5"), ["one", "two"])
  for (const q of ["100%", "a_b", "b\\c", "PAID kedai"]) assert.deepEqual(await find("ada", q), ["one"], q)
  for (const q of ["a%c", "aab"]) assert.deepEqual(await find("ada", q), [], q)
  assert.deepEqual(await find("eve", "paid"), [])

  assert.equal((await remove("ada", "one")).status, 204)
  assert.equal((await db.query("SELECT * FROM document_texts")).rows.length, 0)
})

test("a status set from an older copy doesn't replace a payment", async () => {
  await db.query("INSERT INTO invoices(id, user_id, status, document, revision, created_at, updated_at) VALUES('a', 'ada', 'pending', $1, 'r', 1, 1)", [
    JSON.stringify({ companyDetails: { name: "Acme" }, clientDetails: { name: "One" }, invoiceDetails: {}, items: [], metadata: {} }),
  ])
  const set = async (status, paidAt, from) =>
    (await worker.dispatchFetch(`${SITE}/api/invoices/a/status`, {
      method: "PUT",
      headers: { Cookie: "invoicely_session=ada", "Content-Type": "application/json" },
      body: JSON.stringify({ status, paidAt, from }),
    })).status
  const pending = { status: "pending", paidAt: null }
  assert.equal(await set("success", DAY, pending), 200)
  assert.equal(await set("success", DAY, pending), 200)
  assert.equal(await set("success", 2 * DAY, pending), 409)
  const { rows } = await db.query("SELECT status, paid_at FROM invoices WHERE id = 'a'")
  assert.deepEqual([rows[0].status, Number(rows[0].paid_at)], ["success", DAY])
  assert.equal(await set("pending", null, { status: "success", paidAt: DAY }), 200)
})
