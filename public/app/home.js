// The landing page. Everything on it can be read without this script.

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

// Try a line: the total on the form is the visitor's own.
const line = document.querySelector("[data-line]")
const money = new Intl.NumberFormat("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
line.addEventListener("submit", (e) => e.preventDefault())
line.addEventListener("input", () => {
  const [quantity, price, tax] = ["quantity", "price", "tax"].map((name) => {
    const field = line.elements[name]
    return Math.min(Math.max(field.valueAsNumber || 0, 0), Number(field.max))
  })
  const total = money.format(quantity * price * (1 + tax / 100))
  for (const el of all("[data-sum]")) el.textContent = total
})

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
