// Adds up the sample invoices on the landing pages with the app's own code, in `bill.wasm`. It's
// fetched the first time someone needs it.

const ROOM = 1024
const encoder = new TextEncoder()
const decoder = new TextDecoder()

let opening
export const openBill = () =>
  (opening ??= open().catch((error) => {
    opening = undefined
    throw error
  }))

async function open() {
  const { instance } = await WebAssembly.instantiateStreaming(fetch("/app/bill.wasm"), {})
  const wasm = instance.exports
  wasm.__wasm_call_ctors?.()
  const alloc = (n) => wasm.blood_alloc(n, 16) >>> 0
  const out = alloc(ROOM)

  /** `lines` holds a quantity and a price field for each line, and `tax` is the field with the percentage. */
  return (lines, tax) => {
    const given = [lines.map((line) => line.map(digits).join(" ")).join("\n"), digits(tax)].map((text) => encoder.encode(text))
    const held = given.map((bytes) => alloc(bytes.length))
    given.forEach((bytes, i) => new Uint8Array(wasm.memory.buffer, held[i], bytes.length).set(bytes))
    const size = wasm.bill_add_up(...given.flatMap((bytes, i) => [held[i], bytes.length]), out, ROOM)
    const said = decoder.decode(new Uint8Array(wasm.memory.buffer, out, size))
    held.forEach((at, i) => wasm.blood_free(at, given[i].length))
    if (!size) throw new Error("These numbers can't be billed")
    const [plain, words, total, added, subtotal, ...amounts] = said.split("\n")
    return { plain: Number(plain), words, total, added, subtotal, amounts }
  }
}

/** The number a field counts for: what's typed, inside what the field allows. */
export const numberIn = (field) => Math.min(Math.max(field.valueAsNumber || 0, 0), Number(field.max))

const digits = (field) => numberIn(field).toFixed(6)
