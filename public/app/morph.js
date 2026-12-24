// Makes the page match new HTML while keeping what the browser holds in it: focus, the caret,
// scrolling, open menus and folded sections.

const same = (a, b) => a.nodeType === b.nodeType && a.nodeName === b.nodeName && a.id === b.id && a.dataset?.id === b.dataset?.id

export function morph(from, to) {
  if (from.nodeType !== Node.ELEMENT_NODE) {
    if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue
    return
  }
  if (from.hasAttribute("data-keep")) return
  for (const { name } of [...from.attributes]) {
    // The browser opens and folds these itself.
    if (name === "open" || (name === "aria-checked" && from.hasAttribute("data-theme-switch"))) continue
    if (!to.hasAttribute(name)) from.removeAttribute(name)
  }
  for (const { name, value } of [...to.attributes]) {
    if (name === "open") continue
    if (from.getAttribute(name) !== value) from.setAttribute(name, value)
  }
  if (from instanceof HTMLCanvasElement) return

  morphChildren(from, to)

  const typing = from === document.activeElement
  if (from instanceof HTMLInputElement && from.type !== "file") {
    if (from.type === "checkbox") from.checked = to.hasAttribute("checked")
    else if (!typing && from.value !== to.value) from.value = to.value
  } else if (from instanceof HTMLTextAreaElement) {
    if (!typing && from.value !== to.value) from.value = to.value
  } else if (from instanceof HTMLSelectElement) {
    if (from.value !== to.value) from.value = to.value
  }
}

export function morphChildren(from, to) {
  let old = from.firstChild
  for (const next of [...to.childNodes]) {
    let match = old
    while (match && !same(match, next)) match = match.nextSibling
    if (!match) {
      from.insertBefore(next, old)
      continue
    }
    // Only skip over nodes that have really gone; anything else would be thrown away and rebuilt.
    while (old !== match) {
      const gone = old
      old = old.nextSibling
      gone.remove()
    }
    old = match.nextSibling
    morph(match, next)
  }
  while (old) {
    const gone = old
    old = old.nextSibling
    gone.remove()
  }
}
