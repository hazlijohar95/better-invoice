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

// The form in the hero: what's written on the top sheet comes through on the copies, and the total
// is the visitor's own. Amounts read as they do in the app.
const pad = document.querySelector("[data-pad]")
const money = new Intl.NumberFormat("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const small = "Zero One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve Thirteen Fourteen Fifteen Sixteen Seventeen Eighteen Nineteen".split(" ")
const tens = "- - Twenty Thirty Forty Fifty Sixty Seventy Eighty Ninety".split(" ")
const hundreds = (n) => [
  ...(n >= 100 ? [small[Math.floor(n / 100)], "Hundred"] : []),
  ...(n % 100 >= 20 ? [tens[Math.floor((n % 100) / 10)], ...(n % 10 ? [small[n % 10]] : [])] : n % 100 ? [small[n % 100]] : []),
]
const inWords = (amount) => {
  const [whole, fraction] = amount.toFixed(2).split(".")
  const out = ["Billion", "Million", "Thousand", ""].flatMap((scale, i) => {
    const group = Math.floor(Number(whole) / 1000 ** (3 - i)) % 1000
    return group ? [...hundreds(group), scale] : []
  })
  if (!out.length) out.push("Zero")
  if (fraction !== "00") out.push("Point", ...[...fraction].map((digit) => small[Number(digit)]))
  out.push(whole === "1" && fraction === "00" ? "Malaysian Ringgit" : "Malaysian Ringgits", "Only")
  return out.filter(Boolean).join(" ")
}
const copy = (name, text) => {
  for (const el of all(`[data-copy="${name}"]`)) el.textContent = text
}
const number = (name) => {
  const field = pad.elements[name]
  return Math.min(Math.max(field.valueAsNumber || 0, 0), Number(field.max))
}
// Half a cent rounds up, though 1.005 is stored as a little less.
const cents = (x) => Math.round(x * 100 + 1e-6) / 100
const fill = () => {
  for (const field of pad.elements) copy(field.name, field.value)
  let subtotal = 0
  for (const i of [0, 1, 2]) {
    const amount = number(`quantity${i}`) * number(`price${i}`)
    subtotal += amount
    copy(`amount${i}`, amount || pad.elements[`item${i}`].value ? money.format(cents(amount)) : "")
  }
  const added = (subtotal * number("tax")) / 100
  const total = cents(subtotal + added)
  copy("subtotal", money.format(cents(subtotal)))
  copy("added", money.format(cents(added)))
  copy("total", money.format(total))
  copy("words", inWords(total))
}
pad.addEventListener("submit", (e) => e.preventDefault())
pad.addEventListener("input", fill)
// Shows the number that was counted when the one typed is out of range.
pad.addEventListener("change", ({ target }) => {
  if (target.type !== "number" || target.value === "" || target.validity.valid) return
  target.value = String(number(target.name))
  fill()
})
// A browser may bring back what was typed before a reload.
fill()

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
  sign.classList.add("bleeding")
  try {
    const { follow } = await reach()
    follow(e, sign)
  } catch {
    location.href = sign.href
  }
})
