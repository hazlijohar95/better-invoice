// The Worker as it's deployed, with the API's wasm, on Cloudflare's own runtime. R2 is Miniflare's,
// and Neon is a real Postgres in this process that speaks Neon's HTTP protocol.

import assert from "node:assert/strict"
import { createHash, createHmac } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import { after, before, beforeEach, test } from "node:test"
import { PGlite } from "@electric-sql/pglite"
import { Miniflare, Response } from "miniflare"
import { build } from "vite"

const ROOT = new URL("..", import.meta.url)
const SITE = "https://vault.test"
const DAY = 86_400_000
/** How often one key may be used here in a minute, and how often agents may register from one address. */
const KEY_LIMIT = 40
const AGENT_LIMIT = 5
const TOKEN_LIMIT = 6
const ASK_LIMIT = 20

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

/** What webhooks were sent, and what the other side says to the next ones: a status, or 200. */
let posts
let replies
/** How often Google was asked. It never knows who signs in. */
let asked = 0

async function outside(request) {
  if (new URL(request.url).hostname === "ai.test") return aiPage(request)
  if (new URL(request.url).hostname.endsWith("googleapis.com")) {
    asked++
    return new Response(null, { status: 400 })
  }
  if (new URL(request.url).hostname !== "shop.test") return neon(request)
  posts.push({ headers: Object.fromEntries(request.headers), body: await request.text() })
  const status = replies.shift() ?? 200
  return new Response(null, { status, headers: status === 302 ? { Location: "https://shop.test/other" } : {} })
}

/** The page of an app that says who it is, and three that can't be used. */
function aiPage(request) {
  assert.equal(request.headers.get("cookie"), null)
  const { pathname } = new URL(request.url)
  const page = { client_id: `https://ai.test${pathname}`, client_name: "Some AI", redirect_uris: ["https://ai.test/back"] }
  if (pathname === "/moved.json") return Response.redirect("https://ai.test/client.json", 302)
  if (pathname === "/gone.json") return Response.json(page, { status: 404 })
  if (pathname === "/large.json") return Response.json({ ...page, more: "a".repeat(70_000) })
  return Response.json(page)
}

const asSent = new Proxy({}, { get: () => (value) => value, has: () => true })

async function neon(request) {
  const body = await request.json()
  const queries = body.queries ?? [body]
  const run = async (tx) => {
    const out = []
    for (const { query, params } of queries) {
      const { rows, fields, affectedRows } = await tx.query(query, params, { rowMode: "array", parsers: asSent })
      out.push({ fields, rows, rowCount: affectedRows || rows.length, command: "", rowAsArray: true })
    }
    return out
  }
  let results
  try {
    results = await db.transaction(run)
  } catch (error) {
    // As Neon says that Postgres refused.
    return Response.json({ message: error.message, code: error.code }, { status: 400 })
  }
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
          triggers: [{ type: "queue", name: "webhooks", maxBatchSize: 5, maxBatchTimeout: 0, maxRetries: 0 }],
          env: {
            WEBHOOKS: { type: "queue", name: "webhooks" },
            DATABASE_URL: text("postgres://user:password@db.test/invoicely"),
            GOOGLE_CLIENT_ID: text("id"),
            GOOGLE_CLIENT_SECRET: text("secret"),
            DOCUMENTS: { type: "r2", name: "documents" },
            KEY_LIMIT: { type: "rate-limit", namespace: "1001", simple: { limit: KEY_LIMIT, period: 60 } },
            AGENT_LIMIT: { type: "rate-limit", namespace: "1002", simple: { limit: AGENT_LIMIT, period: 60 } },
            TOKEN_LIMIT: { type: "rate-limit", namespace: "1003", simple: { limit: TOKEN_LIMIT, period: 60 } },
            ASK_LIMIT: { type: "rate-limit", namespace: "1004", simple: { limit: ASK_LIMIT, period: 60 } },
          },
        },
        dev: { outboundService: { type: "fetcher", handler: outside } },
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
  posts = []
  replies = []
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

test("one account with many stray files doesn't keep the others' from being swept up", async () => {
  for (const who of ["ada", "eve"]) assert.equal((await add(who, "one", who)).status, 201)
  const bucket = await worker.getR2Bucket("DOCUMENTS")
  for (let i = 0; i < 9; i++) await bucket.put(`documents/eve/stray-${i}`, "x")
  await sweep(2)
  assert.deepEqual(await stored(), ["documents/ada/one", "documents/eve/one"])
})

test("two files under one id at once can't be stored as the smaller one", async () => {
  let go
  const gate = new Promise((done) => { go = done })
  const size = 100_000
  const body = new ReadableStream({
    async start(out) {
      out.enqueue(new Uint8Array(1000))
      await gate
      out.enqueue(new Uint8Array(size - 1000))
      out.close()
    },
  })
  const large = call("ada", "POST", "?id=one&name=one.csv", { body, duplex: "half", headers: { "Content-Length": String(size) } })
  await new Promise((done) => setTimeout(done, 300))
  assert.equal((await add("ada", "one", "a,b")).status, 201)
  go()
  assert.equal((await large).status, 409)
  assert.deepEqual(await stored(), [])
  assert.equal((await db.query("SELECT * FROM documents")).rows.length, 0)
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
  const send = async (method, path, body) => (await api("ada", method, `/invoices${path}`, body)).json()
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
  // But not one that was noted here since.
  assert.deepEqual((await send("POST", "", { id: "b", revision: "r", invoiceFields: valid, events: [] })).events, [{ ...first, amount: "0.5" }])
  await send("POST", "", { id: "c", revision: "r", invoiceFields: { ...valid, invoiceDetails: { ...valid.invoiceDetails, serialNumber: "2" } }, events: [first] })
  assert.deepEqual((await send("POST", "", { id: "c", revision: "r", invoiceFields: { ...valid, invoiceDetails: { ...valid.invoiceDetails, serialNumber: "2" } }, events: [] })).events, [])
  assert.equal((await send("DELETE", "/a/events/p1")).events.length, 1)
})

/** An API key of this person, made as they would, and a way to use it. */
async function withKey(who, access) {
  const made = await api(who, "POST", "/keys", { name: "Shop", access })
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

test("an adjustment is saved once and is in the books, in Postgres", async () => {
  const wages = { title: "Wages", date: "2026-12-01", currency: "USD", lines: [{ account: "expenses", label: "Wages", amount: "100" }, { account: "bank", amount: "-100" }] }
  const put = (adjustment, from) => api("ada", "PUT", "/adjustments/w", { adjustment, from })
  const made = await Promise.all([1, 2].map(() => put({ ...wages, revision: "1" })))
  assert.deepEqual((await Promise.all(made.map(async (r) => (await r.text(), r.status)))).sort(), [200, 201])
  // Two edits at once from the same revision: one of them is told.
  const edits = await Promise.all(["2", "3"].map((revision) => put({ ...wages, note: revision, revision }, "1")))
  assert.deepEqual(edits.map((r) => r.status).sort(), [200, 409])
  const { entries } = await (await api("ada", "GET", "/entries")).json()
  assert.ok(entries.some((e) => e.id === "adjustment:w" && e.title === "Wages"))
  assert.equal((await api("ada", "DELETE", "/adjustments/w")).status, 204)
  const changes = await (await api("ada", "GET", "/changes")).json()
  assert.deepEqual(changes.map((c) => [c.type, c.data.adjustmentId]), ["created", "edited", "deleted"].map((x) => [`adjustment.${x}`, "w"]))
})

test("a bank statement is saved once, read by its owner only, and deleted, in Postgres", async () => {
  const main = { account: "Main", currency: "USD", opening: "1000", closing: "900", lines: [{ day: "2026-12-01", text: "Wages", amount: "-100" }] }
  const put = (statement, from) => api("ada", "PUT", "/statements/s", { statement, from })
  const made = await Promise.all([1, 2].map(() => put({ ...main, revision: "1" })))
  assert.deepEqual((await Promise.all(made.map(async (r) => (await r.text(), r.status)))).sort(), [200, 201])
  const edits = await Promise.all(["2", "3"].map((revision) => put({ ...main, revision }, "1")))
  assert.deepEqual(edits.map((r) => r.status).sort(), [200, 409])
  const [kept] = await (await api("ada", "GET", "/statements")).json()
  assert.deepEqual([kept.account, kept.closing, kept.lines[0].amount], ["Main", "900", "-100"])
  assert.deepEqual(await (await api("eve", "GET", "/statements")).json(), [])
  assert.equal((await api("eve", "DELETE", "/statements/s")).status, 404)
  assert.equal((await api("ada", "DELETE", "/statements/s")).status, 204)
  const changes = await (await api("ada", "GET", "/changes")).json()
  assert.deepEqual(changes.map((c) => [c.type, c.data.statementId]), ["created", "edited", "deleted"].map((x) => [`statement.${x}`, "s"]))
})

test("a purchase keeps every payment that two devices note at once, in Postgres", async () => {
  const bill = { vendor: "Ñandú", date: "2026-12-01", currency: "USD", lines: [{ category: "Travel", amount: "100" }] }
  const put = (purchase, from) => api("ada", "PUT", "/purchases/b", { purchase, from })
  // Both at once, as when an answer got lost: one stores it, and the other finds it there.
  const made = await Promise.all([1, 2].map(() => put({ ...bill, revision: "1" })))
  assert.deepEqual((await Promise.all(made.map(async (r) => (await r.text(), r.status)))).sort(), [200, 201])
  const paid = await Promise.all(["p1", "p2", "p3"].map((id) => api("ada", "POST", "/purchases/b/events", { id, type: "paid", day: "2026-12-02", amount: "20" })))
  for (const r of paid) assert.equal(r.status, 200, await r.text())
  const { standing, events } = await (await api("ada", "GET", "/purchases/b")).json()
  assert.deepEqual([standing.state, standing.left, events.length], ["partPaid", "40", 3])
  assert.equal((await put({ ...bill, revision: "2" }, "0")).status, 409)
  assert.equal((await put({ ...bill, note: "Two", revision: "2" }, "1")).status, 200)
  assert.equal((await (await api("ada", "GET", "/purchases")).json())[0].events.length, 3)
  assert.equal((await api("ada", "DELETE", "/purchases/b")).status, 204)
  const changes = await (await api("ada", "GET", "/changes")).json()
  assert.deepEqual(changes.map((c) => c.type), ["purchase.created", ...Array(4).fill("purchase.edited"), "purchase.deleted"])
  assert.ok(changes.every((c) => c.data.purchaseId === "b" && c.data.invoiceId === null))
})

test("a month closed by two devices at once is closed once, with everything in it, in Postgres", async () => {
  assert.equal((await api("ada", "POST", "/invoices", { id: "a", revision: "1", invoiceFields: { ...valid, invoiceDetails: { serialNumber: "1", date: "2026-10-20" }, items: [{ name: "Work", unitPrice: "100" }] } })).status, 201)
  assert.equal((await api("ada", "POST", "/invoices/a/events", { id: "p", type: "paid", day: "2026-10-25" })).status, 200)
  const bill = (amount) => ({ purchase: { vendor: "Ñandú", date: "2026-10-02", currency: "USD", lines: [{ category: "Travel", amount }] } })
  assert.equal((await api("ada", "PUT", "/purchases/b", bill("40"))).status, 201)
  const close = (month) => api("ada", "PUT", `/closings/${month}?today=2026-12-02`)
  const made = await Promise.all([close("2026-10"), close("2026-10")])
  assert.deepEqual(made.map((r) => r.status).sort(), [200, 201])
  const [one, other] = await Promise.all(made.map((r) => r.json()))
  assert.deepEqual(one, other)
  assert.deepEqual([one.type, one.accrual.map((p) => p.id), one.cash.map((p) => p.id)], ["server", ["purchase:b", "a", "a/p"], ["a/p"]])

  assert.equal((await api("ada", "PUT", "/purchases/b", bill("50"))).status, 200)
  // An edit that comes in the middle is in it, or corrected later, but never lost.
  const [closed, edited] = await Promise.all([close("2026-11"), api("ada", "DELETE", "/invoices/a")])
  assert.deepEqual([closed.status, edited.status], [201, 204])
  const { accrual } = await closed.json()
  assert.deepEqual(accrual.find((p) => p.about.id === "b"), {
    id: "purchase:b/correction:2026-10:USD", day: "2026-11-01", cause: "corrected",
    about: { id: "b", storage: "server", kind: "purchase", number: "", party: "Ñandú", currency: "USD" },
    lines: [{ account: "expenses", label: "Travel", amount: "10" }, { account: "payable", label: "", amount: "-10" }],
  })
  assert.equal((await api("ada", "DELETE", "/closings/2026-10")).status, 409)
  assert.equal((await api("ada", "DELETE", "/closings/2026-11")).status, 204)
  assert.equal((await (await api("ada", "GET", "/closings")).json()).length, 1)
  const changes = await (await api("ada", "GET", "/changes")).json()
  assert.deepEqual(changes.filter((c) => c.data.month).map((c) => [c.type, c.data.month]), [["books.closed", "2026-10"], ["books.closed", "2026-11"], ["books.reopened", "2026-11"]])
})

test("a program that follows the guide has the same books, whatever happened in between, in Postgres", async () => {
  const entries = async (query = "") => {
    const answer = await api("ada", "GET", `/entries${query}`)
    return { status: answer.status, ...(await answer.json()) }
  }
  let copy = { closed: "", next: "", entries: new Map() }
  let restarts = 0
  /** Brings the copy up to date, and checks it against all of the books. */
  const sync = async () => {
    let got = await entries(`?after=${copy.next}`)
    if (got.status === 409) {
      assert.equal(got.code, "reopened")
      restarts++
      copy = { closed: "", next: "", entries: new Map() }
      got = await entries()
    }
    for (const [id, e] of copy.entries) if (e.day.slice(0, 7) > copy.closed) copy.entries.delete(id)
    for (const e of got.entries) {
      assert.ok(!copy.entries.has(e.id), `${e.id} is in a closed month already`)
      copy.entries.set(e.id, e)
    }
    copy = { closed: got.closed, next: got.next, entries: copy.entries }
    const all = await entries()
    const byId = (list) => [...list].sort((a, b) => (a.id < b.id ? -1 : 1))
    assert.deepEqual(byId(copy.entries.values()), byId(all.entries))
    for (const e of all.entries) assert.equal(e.lines.reduce((sum, l) => sum + Math.round(Number(l.amount) * 100), 0), 0)
  }
  const bill = (id, date, amount) => api("ada", "PUT", `/purchases/${id}`, { purchase: { vendor: "Ñandú", date, currency: "USD", lines: [{ category: "Travel", amount }] } })
  const close = (month) => api("ada", "PUT", `/closings/${month}?today=2026-12-02`)
  const steps = [
    () => bill("a", "2026-10-02", "40"),
    () => bill("b", "2026-11-02", "10"),
    // Changed and closed before the program asked again.
    async () => [await bill("a", "2026-10-02", "50"), await close("2026-10")],
    () => bill("a", "2026-10-02", "60"),
    () => bill("a", "2026-11-20", "60"),
    () => api("ada", "POST", "/purchases/a/events", { id: "p", type: "paid", day: "2026-11-21" }),
    () => api("ada", "DELETE", "/purchases/b"),
    () => close("2026-11"),
    () => api("ada", "DELETE", "/purchases/a"),
    async () => [await api("ada", "DELETE", "/closings/2026-11"), await bill("c", "2026-11-09", "5"), await close("2026-11")],
    () => api("ada", "DELETE", "/closings/2026-11"),
  ]
  await sync()
  for (const step of steps) {
    await step()
    await sync()
  }
  assert.equal(restarts, 2)

  // The example in the guide.
  const guide = await readFile(new URL("content/developers.md", ROOT), "utf8")
  const example = (start) => guide.slice(guide.indexOf(start)).match(/\{\n[^]*?\n\s*\}(?='|\n```)/)[0]
  assert.equal((await api("ada", "POST", "/invoices", JSON.parse(example("## Add an invoice")))).status, 201)
  const shown = JSON.parse(example("## Load the books")).entries[0]
  assert.deepEqual((await entries()).entries.find((e) => e.id === shown.id), shown)
})

test("a key can only read, is counted by itself, and stops at once when it's deleted", async () => {
  const { key, secret, use } = await withKey("ada", "read")
  const other = await withKey("ada", "read")
  assert.equal((await use("POST", "/invoices", { invoiceFields: valid })).status, 403)
  assert.equal((await use("DELETE", "/me")).status, 403)
  // The count starts again with each minute of the clock, which may turn once on the way.
  let last = 200
  for (let i = 0; i < 2 * KEY_LIMIT + 1 && last === 200; i++) {
    // However it's written, it's the same key.
    const answer = await use("GET", "/health", undefined, { Authorization: `${["Bearer", "bearer ", "BEARER  "][i % 3]} ${secret}` })
    await answer.text()
    last = answer.status
  }
  assert.equal(last, 429)
  assert.equal((await other.use("GET", "/invoices")).status, 200)
  assert.equal((await api("ada", "GET", "/invoices")).status, 200)

  assert.equal((await api("ada", "DELETE", `/keys/${other.key.id}`)).status, 204)
  assert.equal((await other.use("GET", "/invoices")).status, 401)
  assert.equal((await db.query("SELECT id FROM api_keys")).rows[0].id, key.id)
})

/** A request by someone who's logged in. */
const api = async (who, method, path, body) => {
  const r = await worker.dispatchFetch(`${SITE}/api${path}`, { method, headers: { Cookie: `invoicely_session=${who}`, "Content-Type": "application/json" }, body: body && JSON.stringify(body) })
  // Read at once: Miniflare lets go of the answer it wraps, and once that's garbage collected this one can't be read.
  return new Response(r.status === 204 ? null : await r.arrayBuffer(), { status: r.status, headers: r.headers })
}
const hookRow = async () => (await db.query("SELECT * FROM webhooks")).rows[0]

/** Waits until `check` holds, since webhooks are sent after the answer. */
async function until(check) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return
    await new Promise((done) => setTimeout(done, 50))
  }
  assert.fail(`never happened: ${check}`)
}

test("a change is only taken from our own pages, and not from the http address of the same site", async () => {
  const put = async (origin) => {
    const r = await worker.dispatchFetch(`${SITE}/api/me`, { method: "PUT", headers: { Cookie: "invoicely_session=ada", Origin: origin }, body: '{"syncs":true}' })
    await r.text()
    return r.status
  }
  assert.equal(await put(SITE), 204)
  for (const other of ["http://vault.test", "https://shop.vault.test", "https://evil.test", "null"]) assert.equal(await put(other), 403)
})

test("a small invoice stays small, whatever numbers others keep with it", async () => {
  const body = JSON.stringify({ id: "a", revision: "1", invoiceFields: { ...valid, extensions: { "com.erp": "N" } } }).replace('"N"', `[${Array(500).fill("1e131071").join()}]`)
  const made = await worker.dispatchFetch(`${SITE}/api/invoices`, { method: "POST", headers: { Cookie: "invoicely_session=ada" }, body })
  assert.equal(made.status, 201)
  const text = await made.text()
  assert.ok(text.length < 2 * body.length && text.includes("1e131071"))
})

test("a body that takes much more memory or time than it's long is refused before anyone's looked up", async () => {
  const send = async (path, body) => {
    const r = await worker.dispatchFetch(`${SITE}/api${path}`, { method: "POST", headers: { Cookie: "invoicely_session=nobody" }, body })
    await r.text()
    return r.status
  }
  const invoice = (rates, items) => JSON.stringify({ invoiceFields: { ...valid, invoiceDetails: { ...valid.invoiceDetails, pricesIncludeTax: true, billingDetails: Array(rates).fill({ label: "Tax", value: 1 }) }, items: Array(items).fill({ name: "A" }) } })
  // Under 2 MB, so that it's refused for how many values it has.
  assert.equal(await send("/invoices", `{"items":[${"{},".repeat(250_000)}{}]}`), 413)
  assert.equal(await send("/oauth/token", "a&".repeat(10_000)), 413)
  assert.equal(await send("/agent/identity", " ".repeat(20_000)), 413)
  const start = performance.now()
  assert.equal(await send("/invoices", invoice(3000, 3000)), 422)
  assert.ok(performance.now() - start < 2000)
  assert.equal(await send("/invoices", invoice(1, 100)), 401)
})

test("accounts can use the same ids, for invoices and for events", async () => {
  for (const who of ["ada", "eve"]) {
    assert.equal((await api(who, "POST", "/invoices", { id: "order-1", revision: "1", invoiceFields: { ...valid, clientDetails: { name: who } } })).status, 201)
    assert.equal((await api(who, "POST", "/invoices/order-1/events", { id: "p", type: "paid", note: who })).status, 200)
  }
  assert.equal((await api("eve", "DELETE", "/invoices/order-1")).status, 204)
  const ours = await (await api("ada", "GET", "/invoices/order-1")).json()
  assert.deepEqual([ours.invoiceFields.clientDetails.name, ours.events.map((e) => e.note)], ["ada", ["ada"]])
})

test("what Postgres can't store is refused as a mistake in the request", async () => {
  assert.equal((await api("ada", "POST", "/keys", { name: "a\u0000", access: "read" })).status, 422)
  assert.equal((await api("ada", "GET", "/documents/search?q=%00a")).status, 422)
  assert.equal((await api("ada", "GET", "/changes?after=-9223372036854775808")).status, 422)
})

test("agents from one IPv6 network are counted together", async () => {
  const register = async (from) => {
    const r = await worker.dispatchFetch(`${SITE}/api/agent/identity`, { method: "POST", headers: { "CF-Connecting-IP": from }, body: "{}" })
    await r.text()
    return r.status
  }
  const seen = []
  for (let i = 0; i < 2 * AGENT_LIMIT + 1; i++) seen.push(await register(i % 2 ? `2001:db8::${i}` : `2001:db8:0:0:${i}::1`))
  assert.ok(seen.includes(429))
  assert.equal(await register("2001:db8:0:1::1"), 400)
})

test("a product is saved once, read by its owner only, and deleted, in Postgres", async () => {
  const day = { kind: "product", name: "Day of work", amount: "900", currency: "USD" }
  const put = (preset, from) => api("ada", "PUT", "/presets/d", { preset, from })
  const made = await Promise.all([1, 2].map(() => put({ ...day, revision: "1" })))
  assert.deepEqual((await Promise.all(made.map(async (r) => (await r.text(), r.status)))).sort(), [200, 201])
  const edits = await Promise.all(["2", "3"].map((revision) => put({ ...day, revision }, "1")))
  assert.deepEqual(edits.map((r) => r.status).sort(), [200, 409])
  const [kept] = await (await api("ada", "GET", "/presets")).json()
  assert.deepEqual([kept.name, kept.amount], ["Day of work", "900"])
  assert.deepEqual(await (await api("eve", "GET", "/presets")).json(), [])
  assert.equal((await api("eve", "DELETE", "/presets/d")).status, 404)
  assert.equal((await api("ada", "DELETE", "/presets/d")).status, 204)
  const changes = await (await api("ada", "GET", "/changes")).json()
  assert.deepEqual(changes.map((c) => [c.type, c.data.presetId]), ["created", "edited", "deleted"].map((x) => [`preset.${x}`, "d"]))
})

test("a webhook gets each change once, in order and signed, as the API lists them", async () => {
  const { secret, webhook } = await (await api("ada", "POST", "/webhooks", { url: "https://shop.test/hook" })).json()
  loseAnswerTo = "INSERT INTO invoices"
  await (await api("ada", "POST", "/invoices", { id: "a", revision: "1", invoiceFields: valid })).text()
  assert.equal((await api("ada", "POST", "/invoices", { id: "a", revision: "1", invoiceFields: valid })).status, 201)
  // Its number is in use, so it isn't stored and nobody hears of it.
  assert.equal((await api("ada", "POST", "/invoices", { id: "b", revision: "1", invoiceFields: valid })).status, 409)
  assert.equal((await api("eve", "POST", "/invoices", { id: "e", revision: "1", invoiceFields: valid })).status, 201)
  await Promise.all(["p1", "p2", "p3"].map(async (id) => (await api("ada", "POST", "/invoices/a/events", { id, type: "paid", amount: "0.1" })).text()))
  assert.equal((await api("ada", "DELETE", "/invoices/a")).status, 204)
  assert.equal((await api("ada", "PUT", "/purchases/b", { purchase: { vendor: "Acme", date: "2026-12-01", currency: "USD", lines: [{ amount: "1" }] } })).status, 201)
  assert.equal((await api("ada", "PUT", "/statements/s", { statement: { account: "Main", currency: "USD", lines: [{ day: "2026-12-01", amount: "1" }] } })).status, 201)
  await until(() => posts.length >= 7)

  const listed = await (await api("ada", "GET", "/changes")).json()
  assert.deepEqual(listed.map((c) => c.type), ["invoice.created", "event.added", "event.added", "event.added", "invoice.deleted", "purchase.created", "statement.created"])
  assert.deepEqual(posts.map((p) => JSON.parse(p.body)), listed)
  for (const { headers, body } of posts) {
    assert.equal(headers["webhook-id"], `${webhook.id}-${JSON.parse(body).data.number}`)
    const sum = createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(`${headers["webhook-id"]}.${headers["webhook-timestamp"]}.${body}`).digest("base64")
    assert.equal(headers["webhook-signature"], `v1,${sum}`)
    assert.ok(Math.abs(Date.now() / 1000 - Number(headers["webhook-timestamp"])) < 60)
  }
  await until(async () => (await hookRow()).next_at === 0)
  const row = await hookRow()
  assert.equal(row.received, listed.at(-1).data.number)
  assert.ok(row.sent_at > 0)
})

test("a webhook that fails is tried again from where it stopped, and given up on after three days", async () => {
  await (await api("ada", "POST", "/webhooks", { url: "https://shop.test/hook" })).text()
  replies = [200, 500]
  assert.equal((await api("ada", "POST", "/invoices", { id: "a", revision: "1", invoiceFields: valid })).status, 201)
  await until(() => posts.length === 1)
  assert.equal((await api("ada", "POST", "/invoices/a/events", { id: "s", type: "sent" })).status, 200)
  await until(async () => (await hookRow()).failing_since !== null)
  const failing = await hookRow()
  assert.equal(failing.problem, "It answered 500.")
  assert.ok(failing.next_at > Date.now() + 40_000 && failing.next_at < Date.now() + 60_000)
  // It's left alone until then, whatever changes. The daily job finds one whose time has passed.
  assert.equal((await api("ada", "POST", "/invoices/a/events", { id: "p", type: "paid" })).status, 200)
  await sweep(0)
  await new Promise((done) => setTimeout(done, 300))
  assert.equal(posts.length, 2)

  // A redirect isn't followed. This one has failed for longer than three days.
  replies = [302]
  await db.query("UPDATE webhooks SET next_at = 0, failing_since = $1", [Date.now() - 3 * DAY - 1000])
  await sweep(0)
  await until(async () => (await hookRow()).next_at === null)
  assert.equal(posts.length, 3)
  const [off] = await (await api("ada", "GET", "/webhooks")).json()
  assert.deepEqual([off.off, off.problem], [true, "It answered 302."])
  await sweep(0)

  assert.equal((await (await api("ada", "POST", `/webhooks/${off.id}/retry`)).json()).off, false)
  await until(() => posts.length === 5)
  // The same change has the same id each time.
  assert.equal(new Set(posts.slice(1, 4).map((p) => p.headers["webhook-id"])).size, 1)
  assert.deepEqual(posts.map((p) => JSON.parse(p.body).type), ["invoice.created", ...Array(4).fill("event.added")])
  assert.equal(JSON.parse(posts[4].body).data.eventId, "p")
})

test("more changes than one run sends all arrive, and old ones go after 90 days", async () => {
  await (await api("ada", "POST", "/webhooks", { url: "https://shop.test/hook" })).text()
  await db.exec(`INSERT INTO changes SELECT 'ada', n, 'invoice.edited', 'a', NULL, ${Date.now()} FROM generate_series(1, 45) AS n; UPDATE users SET last_change = 45 WHERE id = 'ada'`)
  await sweep(0)
  await until(() => posts.length === 45)
  assert.deepEqual(posts.map((p) => JSON.parse(p.body).data.number), Array.from({ length: 45 }, (_, i) => i + 1))
  await sweep(89)
  assert.equal((await db.query("SELECT * FROM changes")).rows.length, 45)
  await sweep(91)
  assert.equal((await db.query("SELECT * FROM changes")).rows.length, 0)
})

test("an AI client reads and writes through MCP, in the newer version and an older one", async () => {
  const { secret: key } = await withKey("ada", "write")
  const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} }
  const mcp = (method, params, headers) =>
    worker.dispatchFetch(`${SITE}/api/mcp`, { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })
  const modern = (method, params = {}) =>
    mcp(method, { ...params, _meta: meta }, { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": method, ...(params.name && { "Mcp-Name": params.name }) })

  assert.deepEqual((await (await modern("server/discover")).json()).result.supportedVersions, ["2026-07-28", "2025-11-25", "2025-06-18"])
  const { tools } = (await (await modern("tools/list")).json()).result
  assert.equal(tools.length, 15)
  for (const { inputSchema } of tools) for (const name of inputSchema.required ?? []) assert.ok(inputSchema.properties[name])
  // The Worker lets the headers through that the body is checked against.
  assert.equal((await mcp("tools/list", { _meta: meta }, { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "ping" })).status, 400)

  const made = (await (await modern("tools/call", { name: "create_invoice", arguments: { id: "a", fields: { companyDetails: { name: "Acme" }, clientDetails: { name: "Ñandú" }, invoiceDetails: { currency: "EUR", date: "2026-12-20" }, items: [{ name: "Paper", quantity: "3", unitPrice: "19.90" }] } } })).json()).result
  assert.equal(made.isError, false, made.content[0].text)
  assert.equal(JSON.parse(made.content[0].text).standing.total, "59.70")
  const old = { "MCP-Protocol-Version": "2025-06-18" }
  const paid = (await (await mcp("tools/call", { name: "add_event", arguments: { id: "a", event: "p", type: "paid", day: "2026-12-22" } }, old)).json()).result
  assert.equal(JSON.parse(paid.content[0].text).standing.state, "paid")
  const found = (await (await mcp("tools/call", { name: "find_invoices", arguments: { query: "ñandú", state: "paid" } }, old)).json()).result
  assert.deepEqual(JSON.parse(found.content[0].text).invoices.map((i) => i.id), ["a"])
  assert.equal((await (await mcp("tools/call", { name: "find_invoices", arguments: null }, old)).json()).result.isError, false)
  // What the database refuses is told to the AI, and not a failure of the request.
  const odd = await mcp("tools/call", { name: "search_documents", arguments: { query: "\u0000" } }, old)
  assert.deepEqual([odd.status, (await odd.json()).result.isError], [200, true])
  // Of two who send back the revision they both read, the second is told.
  const { revision, ...read } = await (await api("ada", "GET", "/invoices/a")).json()
  const edit = (name) => api("ada", "PUT", "/invoices/a", { from: revision, revision, invoiceFields: { ...read.invoiceFields, clientDetails: { name } } })
  assert.deepEqual([(await edit("A")).status, (await edit("B")).status], [200, 409])
  assert.equal((await worker.dispatchFetch(`${SITE}/api/mcp`, { headers: { Authorization: `Bearer ${key}` } })).status, 405)
})

test("a shared invoice is there for anyone with its link, until its owner stops sharing", async () => {
  await (await api("ada", "POST", "/invoices", { id: "a", revision: "1", invoiceFields: { ...valid, extensions: { "com.erp": { margin: "secret" } } } })).text()
  await (await api("ada", "POST", "/invoices/a/events", { id: "p", type: "paid", note: "secret" })).text()
  const made = await Promise.all([1, 2].map(async () => (await api("ada", "POST", "/invoices/a/link")).json()))
  const { link } = await (await api("ada", "GET", "/invoices/a")).json()
  assert.match(link, /^[0-9a-f]{32}$/)
  // Two at once agree on one.
  assert.ok(made.every((r) => r.link === link))
  const seen = await worker.dispatchFetch(`${SITE}/api/shared/${link}`)
  assert.equal(seen.status, 200)
  const text = await seen.text()
  assert.equal(JSON.parse(text).standing.state, "paid")
  assert.ok(!text.includes("secret"))
  assert.equal((await api("ada", "DELETE", "/invoices/a/link")).status, 200)
  assert.equal((await worker.dispatchFetch(`${SITE}/api/shared/${link}`)).status, 404)
})

test("an app is let in, renews its access and is disconnected", async () => {
  const site = (path, init) => worker.dispatchFetch(`${SITE}${path}`, init)
  const refused = await site("/api/mcp", { method: "POST", body: "{}" })
  assert.equal(refused.status, 401)
  const about = /resource_metadata="([^"]+)"/.exec(refused.headers.get("www-authenticate"))[1]
  const { resource, authorization_servers } = await (await site(new URL(about).pathname)).json()
  assert.deepEqual([resource, ...authorization_servers], [`${SITE}/api/mcp`, SITE])
  const server = await (await site("/.well-known/oauth-authorization-server")).json()
  assert.equal(server.issuer, SITE)

  const verifier = "v".repeat(50)
  const query = (page, more) =>
    new URLSearchParams({ response_type: "code", client_id: `https://ai.test/${page}.json`, redirect_uri: "https://ai.test/back", state: "s", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", resource, ...more }).toString()
  for (const page of ["moved", "gone", "large"]) assert.equal((await api("ada", "GET", `/connect?${query(page)}`)).status, 422)
  assert.equal((await (await api("ada", "GET", `/connect?${query("client")}`)).json()).name, "Some AI")

  const { to } = await (await api("ada", "POST", "/connect", { query: query("client"), access: "write" })).json()
  const back = new URL(to)
  assert.deepEqual([back.origin + back.pathname, back.searchParams.get("state"), back.searchParams.get("iss")], ["https://ai.test/back", "s", SITE])
  // From another site, without a cookie.
  const ask = (form) => site(new URL(server.token_endpoint).pathname, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: "https://ai.test" }, body: new URLSearchParams({ client_id: "https://ai.test/client.json", ...form }).toString() })
  const code = { grant_type: "authorization_code", code: back.searchParams.get("code"), redirect_uri: "https://ai.test/back", code_verifier: verifier }
  const first = await (await ask(code)).json()
  assert.equal(first.token_type, "Bearer")
  const list = (token) => site("/api/mcp", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "MCP-Protocol-Version": "2025-06-18" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) })
  assert.equal((await (await list(first.access_token)).json()).result.tools.length, 15)
  const second = await (await ask({ grant_type: "refresh_token", refresh_token: first.refresh_token })).json()
  assert.equal((await list(second.access_token)).status, 200)

  const { apps } = await (await api("ada", "GET", "/apps")).json()
  assert.deepEqual(apps.map((a) => [a.name, a.site, a.access]), [["Some AI", "ai.test", "write"]])
  assert.equal((await api("ada", "DELETE", `/apps/${apps[0].id}`)).status, 204)
  assert.equal((await list(second.access_token)).status, 401)
  assert.equal((await ask({ grant_type: "refresh_token", refresh_token: second.refresh_token })).status, 400)
  assert.equal((await db.query("SELECT * FROM connection_tokens")).rows.length, 0)
})

test("all the tokens of an app are counted together, and so is asking for new ones", async () => {
  // The counts start again with each minute of the clock, and this has to end before that.
  const left = 60_000 - (Date.now() % 60_000)
  if (left < 8000) await new Promise((done) => setTimeout(done, left))
  const connect = async () => {
    const verifier = "v".repeat(50)
    const query = new URLSearchParams({ response_type: "code", client_id: "https://ai.test/client.json", redirect_uri: "https://ai.test/back", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" }).toString()
    const { to } = await (await api("ada", "POST", "/connect", { query, access: "read" })).json()
    return trade({ grant_type: "authorization_code", redirect_uri: "https://ai.test/back", code: new URL(to).searchParams.get("code"), code_verifier: verifier })
  }
  const trade = async (form, path = "/api/oauth/token") => {
    const r = await worker.dispatchFetch(`${SITE}${path}`, { method: "POST", body: new URLSearchParams({ client_id: "https://ai.test/client.json", ...form }).toString() })
    return { status: r.status, ...(await r.json()) }
  }
  const use = async (token) => {
    const r = await worker.dispatchFetch(`${SITE}/api/mcp`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "MCP-Protocol-Version": "2025-06-18" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) })
    await r.text()
    return r.status
  }
  const other = await connect()
  let last = await connect()
  const tokens = [last]
  const renew = (token) => trade({ grant_type: "refresh_token", refresh_token: token.refresh_token })
  for (let i = 0; i < 2 * TOKEN_LIMIT + 1; i++) {
    const next = await renew(last)
    if (next.status === 429) break
    assert.equal(next.status, 200)
    tokens.push((last = next))
  }
  assert.ok(tokens.length <= 2 * TOKEN_LIMIT + 1)
  // No other way of writing it gets past the count.
  const raw = async (body, path = "/api/oauth/token") => {
    const r = await worker.dispatchFetch(`${SITE}${path}`, { method: "POST", body })
    await r.text()
    return r.status
  }
  const [id, grant, shown] = ["client_id=https%3A%2F%2Fai.test%2Fclient.json", "grant_type=refresh_token", `refresh_token=${last.refresh_token}`]
  assert.equal(await raw(`${id}&${grant}&${shown}`), 429)
  assert.equal(await raw(`assertion=x&claim_token=x&${id}&${grant}&${shown}`), 429)
  for (const body of [`${id}&${grant}&refresh_token=x&${shown}`, `${id}&grant_type=x&${grant}&${shown}`, `${id};${grant};${shown}`, `${id}&${grant}&refresh_token=x;${shown}`, `${id}&${grant}&refresh%5Ftoken=${last.refresh_token}`, `${id}&${grant}&Refresh_Token=${last.refresh_token}`, `${id}&${grant}& ${shown}`, `${id}&${grant}&${shown}%20`, `?${grant}&${id}&${shown}`, `\uFEFF${grant}&${id}&${shown}`]) assert.notEqual(await raw(body), 200, body)
  for (const path of ["/api/oauth/%74oken", "/api//oauth/token", "/api/oauth/token/", "/api/oauth/token?a"]) assert.notEqual(await raw(`${id}&${grant}&${shown}`, path), 200, path)
  assert.equal((await renew(other)).status, 200)

  let status = 200
  for (let i = 0; i < 2 * KEY_LIMIT + 1 && status === 200; i++) status = await use(tokens[i % tokens.length].access_token)
  assert.equal(status, 429)
  for (const more of ["\t", "\t ", " \t"]) assert.notEqual(await use(more + last.access_token), 200)
  assert.equal(await use(other.access_token), 200)
  // A token with the connection's id that isn't its own is refused.
  assert.equal(await use(other.access_token.slice(0, -32) + "0".repeat(32)), 401)
  await db.exec("DELETE FROM connections")
})

test("Google and the pages of apps aren't asked without end for one address", async () => {
  const back = async (from) => {
    const r = await worker.dispatchFetch(`${SITE}/api/auth/callback/google?state=s&code=c`, { redirect: "manual", headers: { "CF-Connecting-IP": from, Cookie: "invoicely_sign_in=s.v.%2Fdashboard" } })
    await r.text()
    assert.deepEqual([r.status, r.headers.get("location")], [302, "/dashboard?login=failed"])
  }
  asked = 0
  for (let i = 0; i < 3 * ASK_LIMIT; i++) await back("192.0.2.9")
  assert.ok(asked >= ASK_LIMIT && asked <= 2 * ASK_LIMIT, `asked ${asked} times`)
  const before = asked
  await back("192.0.2.10")
  assert.equal(asked, before + 1)
})

test("a code that's traded twice at once ends the connection", async () => {
  const verifier = "v".repeat(50)
  const query = new URLSearchParams({ response_type: "code", client_id: "https://ai.test/client.json", redirect_uri: "https://ai.test/back", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" }).toString()
  const { to } = await (await api("ada", "POST", "/connect", { query, access: "read" })).json()
  const body = new URLSearchParams({ grant_type: "authorization_code", client_id: "https://ai.test/client.json", redirect_uri: "https://ai.test/back", code: new URL(to).searchParams.get("code"), code_verifier: verifier }).toString()
  const trade = async () => { const r = await worker.dispatchFetch(`${SITE}/api/oauth/token`, { method: "POST", body }); await r.text(); return r.status }
  const answers = await Promise.all([trade(), trade(), trade()])
  assert.ok(answers.filter((status) => status === 200).length <= 1)
  assert.equal((await db.query("SELECT * FROM connections")).rows.length, 0)
})

test("what an agent asked is deleted once it's too old, though no other agent comes", async () => {
  const claim = (id, endsAt) => db.query("INSERT INTO claims(hash, id, email, link_hash, code_hash, code_ends_at, ends_at) VALUES($1, $1, 'ada@example.com', $1, $1, 0, $2)", [id, endsAt])
  await db.exec("DELETE FROM claims")
  await claim("old", Date.now() - 1000)
  await claim("new", Date.now() + DAY / 2)
  await sweep(0)
  assert.deepEqual((await db.query("SELECT id FROM claims")).rows, [{ id: "new" }])
})

test("an agent registers, is let in with its code, and can't register without end", async () => {
  await db.exec("UPDATE users SET email = 'ada@example.com' WHERE id = 'ada'; DELETE FROM claims")
  const { agent_auth, token_endpoint } = await (await worker.dispatchFetch(`${SITE}/.well-known/oauth-authorization-server`)).json()
  const post = (url, body, headers) => worker.dispatchFetch(url, { method: "POST", body, headers })
  const register = (from) => post(agent_auth.identity_endpoint, JSON.stringify({ type: "service_auth", login_hint: "ada@example.com" }), { "Content-Type": "application/json", "CF-Connecting-IP": from })
  const trade = async (form) => (await post(token_endpoint, new URLSearchParams(form).toString(), { "Content-Type": "application/x-www-form-urlencoded" })).json()

  const { claim_token, claim } = await (await register("192.0.2.1")).json()
  const ask = { grant_type: "urn:workos:agent-auth:grant-type:claim", claim_token }
  assert.equal((await trade(ask)).error, "authorization_pending")
  assert.equal((await trade(ask)).error, "slow_down")
  const query = new URL(claim.verification_uri).search.slice(1)
  assert.equal((await api("eve", "GET", `/connect?${query}`)).status, 403)
  assert.equal((await (await api("ada", "GET", `/connect?${query}`)).json()).byCode, true)
  assert.equal((await api("ada", "POST", "/connect", { query, access: "read", code: "x" })).status, 422)
  assert.equal((await api("ada", "POST", "/connect", { query, access: "read", code: claim.user_code })).status, 200)
  assert.equal((await db.query("SELECT * FROM claims")).rows.length, 0)

  const first = await trade(ask)
  assert.equal(first.scope, "read")
  const second = await trade({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: first.identity_assertion })
  const list = await post(`${SITE}/api/mcp`, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }), { Authorization: `Bearer ${second.access_token}`, "Content-Type": "application/json", "MCP-Protocol-Version": "2025-11-25" })
  assert.equal((await list.json()).result.tools.length, 8)

  // The count starts again with each minute of the clock, which may turn once on the way.
  let last = 200
  for (let i = 0; i < 2 * AGENT_LIMIT + 1 && last === 200; i++) {
    const answer = await register("192.0.2.2")
    await answer.text()
    last = answer.status
  }
  assert.equal(last, 429)
  assert.equal((await register("192.0.2.3")).status, 200)
})
