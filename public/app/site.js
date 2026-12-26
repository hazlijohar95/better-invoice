// The guide for developers: marks the heading being read in the list beside it.

const links = new Map([...document.querySelectorAll("[data-toc] a")].map((a) => [decodeURIComponent(a.hash.slice(1)), a]))
if (links.size) {
  const headings = [...document.querySelectorAll(".prose [id]")].filter((h) => links.has(h.id))
  const mark = () => {
    const now = headings.findLast((h) => h.getBoundingClientRect().top < 140) ?? headings[0]
    for (const [id, a] of links) a.toggleAttribute("aria-current", id === now?.id)
  }
  addEventListener("scroll", mark, { passive: true })
  mark()
}
