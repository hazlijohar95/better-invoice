// The landing page. Everything on it can be read without this script.

import { numberIn, openBill } from "/app/bill.js"

document.documentElement.classList.add("js")
const all = (selector, from = document) => [...from.querySelectorAll(selector)]

// Drawings move only while they're on screen.
const watch = new IntersectionObserver((entries) => {
  for (const e of entries) e.target.classList.toggle("live", e.isIntersecting)
})
for (const el of all("[data-live]")) watch.observe(el)

// The highlighter goes over a heading once.
const headings = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue
      e.target.classList.add("seen")
      headings.unobserve(e.target)
    }
  },
  { rootMargin: "0px 0px -18% 0px" },
)
for (const h of all("h2:has(mark)")) headings.observe(h)

// The form in the hero: what's written on the top sheet comes through on the copies, and the total
// is the visitor's own, added up by the app's own code.
const pad = document.querySelector("[data-pad]")
const copy = (name, text) => {
  for (const el of all(`[data-copy="${name}"]`)) el.textContent = text
}
const { elements: written } = pad
const lines = [0, 1, 2].map((i) => [written[`quantity${i}`], written[`price${i}`]])
const addUp = async () => {
  let bill
  try {
    // The fields are read once the program is here, so the last thing typed is what counts.
    bill = (await openBill())(lines, written.tax)
  } catch (error) {
    console.error(error)
    // No sum is better than one for other numbers.
    for (const name of ["amount0", "amount1", "amount2", "subtotal", "added", "total", "words"]) copy(name, "–")
    return
  }
  bill.amounts.forEach((amount, i) => copy(`amount${i}`, amount !== "0.00" || written[`item${i}`].value ? amount : ""))
  for (const name of ["subtotal", "added", "total", "words"]) copy(name, bill[name])
}
const fill = () => {
  for (const field of written) copy(field.name, field.value)
  addUp()
}
pad.addEventListener("submit", (e) => e.preventDefault())
pad.addEventListener("input", fill)
// Shows the number that was counted when the one typed is out of range.
pad.addEventListener("change", ({ target }) => {
  if (target.type !== "number" || target.value === "" || target.validity.valid) return
  target.value = String(numberIn(target))
  fill()
})
pad.addEventListener("focusin", () => openBill().catch(() => {}), { once: true })
// A browser may bring back what was typed before a reload. The sums on the page are for what it says.
if ([...written].some((field) => field.value !== field.defaultValue)) fill()

// Someone who wrote on it goes on with that in the app, which looks it up under this name.
document.addEventListener("click", (e) => {
  const link = e.target instanceof Element && e.target.closest('a[href^="/create/invoice"]')
  if (!link || ![...written].some((field) => field.name !== "copy" && field.value !== field.defaultValue)) return
  // What was added up here, so that the app comes to the same total.
  const counted = (name) => String(numberIn(written[name]))
  const lines = [0, 1, 2].map((i) => ({ name: written[`item${i}`].value, quantity: counted(`quantity${i}`), price: counted(`price${i}`) }))
  try {
    localStorage.setItem("sample", JSON.stringify({ client: written.client.value, tax: counted("tax"), lines }))
    link.search = "?from=sample"
  } catch {}
})

// A sheet that's folded away can't be typed on.
const top = all("[name=copy]")
const fold = () => pad.querySelector(".ply.white").toggleAttribute("inert", !top[0].checked)
for (const el of top) el.addEventListener("change", fold)
fold()

// How it works: moves on by itself every ten seconds until someone picks a step. Not on narrow
// screens, where the steps are stacked and the page would shift under the reader.
const steps = document.querySelector(".steps")
const step = all(".step", steps)
const figures = all(".step-figure", steps)
const points = all(".step-points ul", steps)
const open = (at) => {
  step.forEach((el, i) => {
    el.toggleAttribute("data-open", i === at)
    el.querySelector("button").setAttribute("aria-expanded", String(i === at))
    figures[i].hidden = points[i].hidden = i !== at
  })
}
step.forEach((el, i) => {
  el.querySelector("button").addEventListener("click", () => {
    steps.removeAttribute("data-auto")
    open(i)
  })
  el.querySelector(".progress").addEventListener("animationend", () => open((i + 1) % step.length))
})
if (matchMedia("(min-width: 1001px)").matches) steps.setAttribute("data-auto", "")

// The sample invoice: point at a part of it, or change how it's set.
const sample = document.querySelector("[data-sample]")
const sheet = sample.querySelector("img")
const finder = sample.querySelector(".finder")
const parts = all(".parts button", sample)
const picked = (name) => sample.querySelector(`[name="${name}"]:checked`).value
let part = parts[0]
const point = (to) => {
  part = to
  for (const b of parts) b.setAttribute("aria-pressed", String(b === part))
  const [left, top, width, height] = part.dataset[picked("template")].split(" ")
  Object.assign(finder.style, { left: `${left}%`, top: `${top}%`, width: `${width}%`, height: `${height}%` })
}
for (const b of parts) {
  b.addEventListener("click", () => point(b))
  b.addEventListener("focus", () => point(b))
  b.addEventListener("pointerenter", (e) => e.pointerType === "mouse" && point(b))
}
sample.addEventListener("change", () => {
  sheet.src = `/samples/${picked("template")}-${picked("face")}.svg`
  sample.dataset.template = picked("template")
  point(part)
})
point(part)

// The switch from the app.
const sync = document.querySelector("[data-sync]")
sync.querySelector("input").addEventListener("change", (e) => {
  sync.classList.toggle("on", e.target.checked)
  sync.querySelector("[aria-live]").textContent = e.target.checked
    ? "On. New invoices are saved to your account, so you can open them anywhere you log in."
    : "Off. New invoices are saved in this browser and nowhere else."
})

// The way to /blood. What it takes to get there is only loaded by someone who reaches for it.
const sign = document.querySelector("[data-sign]")
const reach = () => import("/app/blood.js")
sign.addEventListener("pointerenter", reach, { once: true })
sign.addEventListener("click", async (e) => {
  if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
  e.preventDefault()
  try {
    const { follow } = await reach()
    follow(e, sign)
  } catch {
    location.href = sign.href
  }
})
