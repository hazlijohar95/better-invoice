// Talking to the server, and handing files to the person.

/** `fetch`, with an error people can read when nothing answers. */
export function reach(path, options) {
  return fetch(path, options).catch(() => {
    throw new Error("The server could not be reached.")
  })
}

export async function checked(response) {
  if (response.ok) return response
  const problem = await response.json().catch(() => null)
  throw Object.assign(new Error(problem?.message ?? `The server answered ${response.status}.`), { code: problem?.code })
}

export function saveFile(file, name) {
  const link = document.createElement("a")
  link.href = URL.createObjectURL(file)
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
}
