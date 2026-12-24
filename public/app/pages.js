// Goes between `/` and `/blood` without loading a page. A page here is the nodes in its body, its
// style sheet and its title, and it's kept when it's left, so what was typed on it is still there on
// the way back.

const STYLES = { "/": "/app/home.css", "/blood": "/app/blood.css" }
const kept = {}

export const hasPage = (path) => path in STYLES
export const pathNow = () => location.pathname.replace(/\/$|\.html$/g, "") || "/"
/** The page that's showing. The address may be ahead of it. */
export let here = pathNow()

const sheet = (path) => document.querySelector(`link[href="${STYLES[path]}"]`)

export async function fetchPage(path) {
  if (kept[path]) return kept[path]
  const response = await fetch(path)
  if (!response.ok) throw new Error(`${path}: ${response.status}`)
  const doc = new DOMParser().parseFromString(await response.text(), "text/html")
  const link = document.createElement("link")
  link.rel = "stylesheet"
  link.href = STYLES[path]
  // It's loaded now and takes effect when the page is swapped in.
  link.media = "not all"
  await new Promise((resolve, reject) => {
    link.onload = resolve
    link.onerror = reject
    document.head.append(link)
  })
  const nodes = [...doc.body.children].filter((n) => n.tagName !== "SCRIPT").map((n) => document.adoptNode(n))
  return (kept[path] = { nodes, title: doc.title, scroll: 0, fresh: true })
}

/** Shows `page`, and keeps the one that was there. `over` stays on top of both. */
export function swap(path, page, over) {
  const nodes = [...document.body.children].filter((n) => n !== over && n.tagName !== "SCRIPT")
  kept[here] = { nodes, title: document.title, scroll: scrollY }
  sheet(path).media = "all"
  sheet(here).media = "not all"
  document.body.replaceChildren(...page.nodes, over)
  document.title = page.title
  here = path
}
