// `documents.js` with an IndexedDB in memory, and a server that answers as each test says.

import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { beforeEach, test } from "node:test"
import "fake-indexeddb/auto"

// What `app_page` in `site/pages.blood` writes, with a smaller limit.
globalThis.document = { getElementById: () => ({ dataset: { fileHead: "4", maxFile: "10" } }), createElement: () => ({}) }

let asked = 0
Object.defineProperty(navigator, "storage", { value: { persist: async () => (asked++, false) } })

/** Every request so far, as `POST /api/documents`, and what answers the next ones. */
let requests
let server
globalThis.fetch = async (path, { method = "GET", body } = {}) => {
  const { pathname, searchParams } = new URL(path, "https://vault.test")
  requests.push(`${method} ${pathname}`)
  return server({ method, pathname, id: searchParams.get("id"), name: searchParams.get("name"), body })
}

const { describe, documentCommands, fileOf } = await import("../public/app/documents.js")
const { all, changeDocuments, clear, documentFile } = await import("../public/app/store.js")

const run = async (name, command) => JSON.parse((await documentCommands[name](command)) || "null")
const paper = (d, storage) => ({ id: d.id, storage, fileName: d.name, title: "", summary: "", category: "", format: "csv", size: d.size, hash: d.hash, createdAt: 1 })
const refusal = () => Response.json({ code: "500", message: "Database Error" }, { status: 500 })

/** Chooses one file, as the page does. */
async function choose(text = "a,b", name = "a.csv") {
  const [d] = JSON.parse(await describe([{ file: new File([text], name) }]))
  return d
}

async function keepHere(text) {
  const d = paper(await choose(text), "local")
  return run("docs.send", { value: JSON.stringify(d) })
}

beforeEach(async () => {
  requests = []
  server = () => assert.fail("nothing should be asked of the server")
  await clear()
})

test("a chosen file is described by its first bytes and its sum, unless it's too large", async () => {
  const d = await choose("a,b,c")
  assert.deepEqual([d.name, d.size, atob(d.head)], ["a.csv", 5, "a,b,"])
  assert.equal(d.hash, createHash("sha256").update("a,b,c").digest("hex"))
  const large = await choose("a,b,c,d,e,f")
  assert.deepEqual([large.size, large.hash], [11, ""])
})

test("a file that's kept here is listed and read back, and the browser is asked not to clear it", async () => {
  const before = asked
  const d = await keepHere("a,b")
  assert.equal(asked, before + 1)
  assert.deepEqual((await all("inv_documents")).map((x) => x.id), [d.id])
  assert.equal(await (await fileOf(`local/${d.id}`)).text(), "a,b")
  await documentCommands["docs.delete"]({ value: `local/${d.id}` })
  assert.deepEqual(await all("inv_documents"), [])
  await assert.rejects(fileOf(`local/${d.id}`), /no longer in this browser/)
})

test("a file that couldn't be sent can be sent again, and is let go once it's stored", async () => {
  const d = paper(await choose(), "server")
  const command = { value: JSON.stringify(d) }
  server = refusal
  await assert.rejects(documentCommands["docs.send"](command), /Database Error/)
  const sent = []
  server = async ({ pathname, id, name, body }) => {
    sent.push(pathname.endsWith("/text") ? JSON.parse(body) : [id, name, await body.text()])
    return Response.json(d)
  }
  assert.equal((await run("docs.send", command)).id, d.id)
  assert.deepEqual(sent, [[d.id, "a.csv", "a,b"], { text: "a,b" }])
  await assert.rejects(documentCommands["docs.send"](command), /Choose it again/)
})

test("moving a document to the account keeps the copy here until all of it is there", async () => {
  const d = { ...(await keepHere("a,b")), title: "Mine", summary: "Here" }
  const command = { value: JSON.stringify(d) }
  // The account has the same file already, under another id and with a title of its own.
  const there = { ...d, id: "there", storage: "server", title: "Theirs", summary: "" }
  let change
  server = ({ method }) => (method === "POST" ? Response.json(there) : refusal())
  await assert.rejects(documentCommands["docs.move"](command), /Database Error/)
  assert.ok(await documentFile(d.id))

  server = ({ method, body }) => {
    if (method === "POST") return Response.json(there)
    change = JSON.parse(body)
    return Response.json([{ ...there, ...change.edit }])
  }
  requests = []
  const moved = await run("docs.move", command)
  assert.deepEqual(requests, ["POST /api/documents", "PUT /api/documents"])
  assert.deepEqual(change, { ids: ["there"], edit: { summary: "Here" } })
  assert.deepEqual([moved.id, moved.title, moved.summary], ["there", "Theirs", "Here"])
  assert.equal(await documentFile(d.id), undefined)
})

test("a document's text is stored with it, found by its words, and goes along to the account", async () => {
  const one = await keepHere("Acme,Total\n1,2")
  const two = await keepHere("Other")
  assert.ok(one.read)
  const search = (...searches) => run("docs.search", { key: "local", value: JSON.stringify(searches) })
  assert.deepEqual(await search(["total", "acme"]), [`local/${one.id}`])
  assert.deepEqual(await search(["acme", "other"]), [])
  assert.deepEqual((await search(["acme"], ["other"])).sort(), [`local/${one.id}`, `local/${two.id}`].sort())
  assert.equal(await run("docs.read", { value: JSON.stringify(one) }), "Acme,Total\n1,2")

  let sent
  server = ({ method, pathname, body }) => {
    if (pathname.endsWith("/text")) sent = JSON.parse(body)
    const d = { ...one, storage: "server", read: pathname.endsWith("/text") }
    return Response.json(method === "PUT" && pathname === "/api/documents" ? [d] : d)
  }
  await run("docs.move", { value: JSON.stringify(one) })
  assert.deepEqual(sent, { text: "Acme,Total\n1,2" })
  assert.deepEqual(await search(["acme"]), [])
})

test("a document from before the search is read once, wherever it is", async () => {
  const d = await keepHere("Old words")
  await changeDocuments([d.id], { read: false })
  assert.equal(await run("docs.read", { value: JSON.stringify({ ...d, read: false }) }), "Old words")
  assert.ok((await all("inv_documents"))[0].read)

  const there = { ...d, storage: "server", read: false }
  server = ({ pathname }) => (pathname.endsWith("/file") ? new Response("Far words") : Response.json(there))
  assert.equal(await run("docs.read", { value: JSON.stringify(there) }), "Far words")
  assert.deepEqual(requests, [`GET /api/documents/${d.id}/file`, `PUT /api/documents/${d.id}/text`])
})

test("one change goes to documents in both places", async () => {
  const [a, b] = [await keepHere("a"), await keepHere("b")]
  server = ({ body }) => Response.json(JSON.parse(body).ids.map((id) => ({ ...a, id, storage: "server", category: "bill" })))
  const changed = await run("docs.edit", { key: `server/x local/${a.id} local/${b.id}`, value: JSON.stringify({ category: "bill", title: null }) })
  assert.deepEqual(changed.map((d) => [d.id, d.category, d.title]), [["x", "bill", ""], [a.id, "bill", ""], [b.id, "bill", ""]])
})

test("an amount moves with its own currency", async () => {
  const d = { ...(await keepHere("a,b")), amount: "5", currency: "MYR" }
  const there = { ...d, id: "there", amount: "", currency: "USD" }
  let change
  server = ({ method, body }) => (method === "POST" ? Response.json(there) : ((change = JSON.parse(body).edit), Response.json([there])))
  await run("docs.move", { value: JSON.stringify(d) })
  assert.deepEqual(change, { amount: "5", currency: "MYR" })
})
