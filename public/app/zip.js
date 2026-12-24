// Puts files in one zip, as they are: most documents are compressed already.

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1
  return n
})

function crc32(bytes) {
  let crc = -1
  for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ TABLE[(crc ^ bytes[i]) & 255]
  return ~crc >>> 0
}

/** Gives every file its own name: the second `a.pdf` becomes `a (2).pdf`. */
export function distinct(names) {
  const taken = new Set()
  return names.map((name) => {
    const dot = name.lastIndexOf(".")
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""]
    let own = name
    // Some systems don't tell upper case from lower.
    for (let n = 2; taken.has(own.toLowerCase()); n++) own = `${stem} (${n})${ext}`
    taken.add(own.toLowerCase())
    return own
  })
}

/** `files` are `{ name, blob }`. */
export async function zip(files, when = new Date()) {
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1)
  const day = ((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate()
  const parts = []
  const index = []
  let at = 0
  const names = distinct(files.map((f) => f.name))
  for (const [i, { blob }] of files.entries()) {
    const name = new TextEncoder().encode(names[i])
    const crc = crc32(new Uint8Array(await blob.arrayBuffer()))
    // What the two headers of a file have in common. Bit 11 says that the name is UTF-8.
    const about = new DataView(new ArrayBuffer(26))
    ;[20, 0x800, 0, time, day].forEach((v, n) => about.setUint16(n * 2, v, true))
    ;[crc, blob.size, blob.size].forEach((v, n) => about.setUint32(10 + n * 4, v, true))
    about.setUint16(22, name.length, true)

    const entry = new DataView(new ArrayBuffer(20))
    entry.setUint32(16, at, true)
    parts.push(words(0x04034b50), about, name, blob)
    // The attributes and the comment, all zero, and then where the file is.
    index.push(words(0x02014b50), new Uint8Array([20, 0]), about, entry.buffer.slice(6), name)
    at += 30 + name.length + blob.size
    if (at > 0xffffffff) throw new Error("These files are too large for one download. Choose fewer.")
  }
  const size = new Blob(index).size
  const end = new DataView(new ArrayBuffer(18))
  end.setUint16(4, files.length, true)
  end.setUint16(6, files.length, true)
  end.setUint32(8, size, true)
  end.setUint32(12, at, true)
  return new Blob([...parts, ...index, words(0x06054b50), end], { type: "application/zip" })
}

const words = (n) => new Uint8Array([n, n >>> 8, n >>> 16, n >>> 24])
