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
/** How often one key may be used here in a minute. */
const KEY_LIMIT = 40

/** Invoices from before 0006, one with each status there was. */
const OLD_STATUSES = `
  INSERT INTO users(id, google_id, email, name, syncs, created_at) VALUES('old', 'old', 'old', 'old', 1, 1);
  INSERT INTO invoices(id, user_id, status, document, created_at, updated_at, paid_at) VALUES
    ('1', 'old', 'pending', '{}', 1, 1, NULL), ('2', 'old', 'success', '{}', 1, 1, ${Date.UTC(2026, 10, 30, 23)}),
    ('3', 'old', 'success', '{}', 1, 1, NULL), ('4', 'old', 'refunded', '{}', 1, 1, NULL), ('5', 'old', 'expired', '{}', 1, 1, NULL);`

let db
let worker
/** The events that the migrations made of those. */
let filled
/** What becomes of the next transaction that contains this text: its answer gets lost. */
let loseAnswerTo

const valid = {
  companyDetails: { name: "Acme" },
  clientDetails: { name: "One" },
  invoiceDetails: { serialNumber: "1", date: "2026-12-20" },
  items: [{ name: "Work" }],
  metadata: {},
}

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
  for (const name of migrations) {
    if (name.startsWith("0006")) await db.exec(OLD_STATUSES)
    await db.exec(await readFile(new URL(`migrations/${name}`, ROOT), "utf8"))
  }
  filled = (await db.query("SELECT invoice_id, act, day, amount FROM events ORDER BY invoice_id, created_at")).rows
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
            KEY_LIMIT: { type: "rate-limit", namespace: "1001", simple: { limit: KEY_LIMIT, period: 60 } },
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

test("a paid or refunded invoice from before events gets those", () => {
  assert.deepEqual(filled.map((e) => [e.invoice_id, e.act, e.day, e.amount]), [
    ["2", "paid", "2026-11-30", null],
    ["3", "paid", "", null],
    ["4", "paid", "", null],
    ["4", "refunded", "", null],
  ])
})

test("payments are added once and taken back in Postgres", async () => {
  await db.query("INSERT INTO invoices(id, user_id, document, revision, created_at, updated_at) VALUES('a', 'ada', $1, 'r', 1, 1)", [
    JSON.stringify({ companyDetails: { name: "Acme" }, clientDetails: { name: "One" }, invoiceDetails: {}, items: [], metadata: {} }),
  ])
  const send = async (method, path, body) => {
    const headers = { Cookie: "invoicely_session=ada", "Content-Type": "application/json" }
    return (await worker.dispatchFetch(`${SITE}/api/invoices${path}`, { method, headers, body: body && JSON.stringify(body) })).json()
  }
  const first = { id: "p1", type: "paid", day: "2026-12-20", amount: "0.4", note: "Cash" }
  loseAnswerTo = "INSERT INTO events"
  await send("POST", "/a/events", first)
  const again = await send("POST", "/a/events", first)
  assert.deepEqual(again.events, [first])
  assert.equal((await send("POST", "/a/events", { id: "s", type: "sent", day: "2026-12-21" })).events.length, 2)
  const added = await send("POST", "", { id: "b", revision: "r", invoiceFields: valid, events: [first] })
  assert.deepEqual(added.events, [first])
  assert.deepEqual((await send("GET", "")).map((r) => r.events.length).sort(), [1, 2])
  // The same id again replaces it, and moving an invoice again leaves only the events it has now.
  assert.deepEqual((await send("POST", "/b/events", { ...first, amount: "0.5" })).events, [{ ...first, amount: "0.5" }])
  assert.equal((await send("POST", "", { id: "b", revision: "r", invoiceFields: valid })).events.length, 1)
  assert.deepEqual((await send("POST", "", { id: "b", revision: "r", invoiceFields: valid, events: [] })).events, [])
  assert.equal((await send("DELETE", "/a/events/p1")).events.length, 1)
})

/** An API key of this person, made as they would, and a way to use it. */
async function withKey(who, access) {
  const made = await worker.dispatchFetch(`${SITE}/api/keys`, { method: "POST", headers: { Cookie: `invoicely_session=${who}`, "Content-Type": "application/json" }, body: JSON.stringify({ name: "Shop", access }) })
  assert.equal(made.status, 201)
  const { key, secret } = await made.json()
  const use = (method, path, body, headers) =>
    worker.dispatchFetch(`${SITE}/api${path}`, { method, headers: { Authorization: `Bearer ${secret}`, ...(body && { "Content-Type": "application/json" }), ...headers }, body: typeof body === "object" ? JSON.stringify(body) : body })
  return { key, secret, use }
}

test("a program adds an invoice, notes a payment and uploads a file with only a key", async () => {
  const { key, use } = await withKey("ada", "write")
  loseAnswerTo = "INSERT INTO invoices"
  const lost = await use("POST", "/invoices", { id: "order-1", revision: "1", invoiceFields: valid })
  assert.equal(lost.status, 500)
  await lost.text()
  const made = await use("POST", "/invoices", { id: "order-1", revision: "1", invoiceFields: valid })
  assert.equal(made.status, 201)
  assert.deepEqual((await made.json()).standing, { state: "open", total: "1", paid: "0", refunded: "0", left: "1", day: "" })
  const paid = await use("POST", "/invoices/order-1/events", { id: "bank-1", type: "paid", day: "2026-12-22" })
  assert.equal((await paid.json()).standing.state, "paid")
  const file = await use("POST", "/documents?id=one&name=one.csv", "a,b", { "Content-Type": "application/octet-stream" })
  assert.equal(file.status, 201)
  await file.text()
  assert.deepEqual(await stored(), ["documents/ada/one"])
  assert.equal((await (await use("GET", "/invoices")).json()).length, 1)

  const kept = (await db.query("SELECT * FROM api_keys")).rows
  assert.equal(kept.length, 1)
  assert.ok(kept[0].used_at >= kept[0].created_at)
  assert.equal(kept[0].id, key.id)

  const eve = await withKey("eve", "write")
  assert.deepEqual(await (await eve.use("GET", "/invoices")).json(), [])
  assert.equal((await eve.use("DELETE", "/invoices/order-1")).status, 404)
})

test("a key can only read, is counted by itself, and stops at once when it's deleted", async () => {
  const { key, use } = await withKey("ada", "read")
  const other = await withKey("ada", "read")
  assert.equal((await use("POST", "/invoices", { invoiceFields: valid })).status, 403)
  assert.equal((await use("DELETE", "/me")).status, 403)
  const statuses = []
  for (let i = 0; i < KEY_LIMIT + 5; i++) {
    const answer = await use("GET", "/health")
    await answer.text()
    statuses.push(answer.status)
  }
  assert.equal(statuses.at(-1), 429)
  assert.equal((await other.use("GET", "/invoices")).status, 200)
  const headers = { Cookie: "invoicely_session=ada" }
  assert.equal((await worker.dispatchFetch(`${SITE}/api/invoices`, { headers })).status, 200)

  assert.equal((await worker.dispatchFetch(`${SITE}/api/keys/${other.key.id}`, { method: "DELETE", headers })).status, 204)
  assert.equal((await other.use("GET", "/invoices")).status, 401)
  assert.equal((await db.query("SELECT id FROM api_keys")).rows[0].id, key.id)
})
