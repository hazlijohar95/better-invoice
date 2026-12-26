// Invoices in `store.js`, with an IndexedDB in memory.

import assert from "node:assert/strict"
import { beforeEach, test } from "node:test"
import "fake-indexeddb/auto"

const { all, changeEvents, clear, closeMonths, everything, put, remove, reopenMonths, save } = await import("../public/app/store.js")

const STORE = "inv_invoices"
const saved = (revision, more) => ({ id: "a", revision, ...more })

beforeEach(clear)

test("an edit of an invoice that has changed since is refused, and leaves it as it was", async () => {
  await save(STORE, { record: saved("1") })
  await save(STORE, { from: "1", record: saved("2") })
  // The same save again, after its answer got lost.
  await save(STORE, { from: "1", record: saved("2") })
  await assert.rejects(save(STORE, { from: "1", record: saved("3") }), { code: "changed" })
  await assert.rejects(save(STORE, { from: "1", record: { id: "b", revision: "2" } }), { code: "gone" })
  assert.deepEqual((await all(STORE)).map((r) => [r.id, r.revision]), [["a", "2"]])
})

test("an event is added once, survives an edit, and can be taken back", async () => {
  const paid = { id: "p", type: "paid", day: "2026-12-20" }
  await save(STORE, { record: saved("1") })
  await changeEvents(STORE, { id: "a", add: paid })
  assert.deepEqual((await changeEvents(STORE, { id: "a", add: paid })).events, [paid])
  assert.deepEqual((await save(STORE, { from: "1", record: saved("2", { events: [] }) })).events, [paid])
  // A changed one stays where it is: a refund still comes after its payment.
  const refunded = { id: "r", type: "refunded" }
  await changeEvents(STORE, { id: "a", add: refunded })
  const moved = { ...paid, day: "2026-12-21" }
  assert.deepEqual((await changeEvents(STORE, { id: "a", add: moved })).events, [moved, refunded])
  assert.deepEqual((await changeEvents(STORE, { id: "a", remove: "r" })).events, [moved])
  assert.deepEqual((await changeEvents(STORE, { id: "a", remove: "p" })).events, [])
  await assert.rejects(changeEvents(STORE, { id: "b", add: paid }), { code: "gone" })
})

test("a purchase is kept like an invoice, with its payments", async () => {
  const store = "inv_purchases"
  const paid = { id: "p", type: "paid", day: "2026-12-20" }
  // A receipt comes with its payment.
  await save(store, { from: null, record: saved("1", { vendor: "Acme", events: [paid] }) })
  assert.deepEqual((await save(store, { from: "1", record: saved("2", { vendor: "Best", events: [] }) })).events, [paid])
  await assert.rejects(save(store, { from: "1", record: saved("3") }), { code: "changed" })
  await changeEvents(store, { id: "a", remove: "p" })
  assert.deepEqual((await everything()).purchases, [saved("2", { vendor: "Best", events: [] })])
})

test("an adjustment is kept as it was given", async () => {
  const store = "inv_adjustments"
  await save(store, { from: null, record: saved("1", { title: "Wages" }) })
  assert.deepEqual(await save(store, { from: "1", record: saved("2", { title: "Rent" }) }), saved("2", { title: "Rent" }))
  await assert.rejects(save(store, { from: "1", record: saved("3") }), { code: "changed" })
  assert.deepEqual((await everything()).adjustments, [saved("2", { title: "Rent" })])
})

test("a product is kept as it was given", async () => {
  const store = "inv_presets"
  await save(store, { from: null, record: saved("1", { kind: "product", name: "Day" }) })
  await assert.rejects(save(store, { from: "0", record: saved("3") }), { code: "changed" })
  assert.deepEqual((await everything()).presets, [saved("1", { kind: "product", name: "Day" })])
})

test("a bank statement is kept as it was given", async () => {
  const store = "inv_statements"
  await save(store, { from: null, record: saved("1", { account: "Main" }) })
  assert.deepEqual(await save(store, { from: "1", record: saved("2", { account: "Savings" }) }), saved("2", { account: "Savings" }))
  assert.deepEqual((await everything()).statements, [saved("2", { account: "Savings" })])
})

test("months are closed on top of each other, and only the last can be opened again", async () => {
  const closing = (through) => ({ through, accrual: [], cash: [] })
  assert.deepEqual(await closeMonths({ after: "", closing: closing("2026-10") }), closing("2026-10"))
  // As a tab does that hasn't seen that one.
  await assert.rejects(closeMonths({ after: "", closing: closing("2026-11") }), { code: "changed" })
  await closeMonths({ after: "2026-10", closing: closing("2026-11") })
  await assert.rejects(reopenMonths("2026-10"), { code: "changed" })
  await reopenMonths("2026-11")
  assert.deepEqual((await everything()).closings, [closing("2026-10")])
})

test("everything here is given, and emptied, together", async () => {
  await save(STORE, { record: saved("1") })
  assert.equal((await everything()).invoices.length, 1)
  await clear()
  await put("inv_drafts", { id: "a", owner: "ada@example.com" })
  await put("inv_drafts", { id: "b", owner: "" })
  assert.deepEqual((await everything("eve@example.com")).drafts.map((d) => d.id), ["b"])
  assert.deepEqual((await everything("ada@example.com")).drafts.map((d) => d.id), ["a", "b"])
  for (const id of ["a", "b"]) await remove("inv_drafts", id)
  assert.deepEqual(await everything(), { invoices: [], images: [], defaultDetails: [], documents: [], purchases: [], adjustments: [], statements: [], presets: [], closings: [], drafts: [] })
})
