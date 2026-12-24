// The landing page after dark, and the way in and out of it. The page can be read without this
// script; with it, one body of liquid pours from section to section and does what each one says.

import { openBill } from "/app/bill.js"
import { openVein } from "/app/liquid.js"

const all = (selector, from = document) => [...from.querySelectorAll(selector)]
const one = (selector, from = document) => from.querySelector(selector)
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const calm = matchMedia("(prefers-reduced-motion: reduce)")

const canvas = document.createElement("canvas")
canvas.className = "vein"
canvas.setAttribute("aria-hidden", "true")

/** What the liquid is told each step. A scene changes some of it; `REST` is the rest. */
const REST = {
  gap: 6, hold: 0.022, gravity: 0.32, wander: 0.5, drip: 0, shiver: 0,
  handX: 0, handY: 0, handVx: 0, handVy: 0, hand: 0, tugX: 0, tugY: 0,
  sinkX: 0, sinkY: 0, sink: 0, time: 0, level: -1e9,
}
let vein = null
let will = { ...REST }
let boxes = []
let swell = 1
let scene = null
let busy = false

// Places

/** Where an element is on the page. */
const box = (el) => {
  const r = el.getBoundingClientRect()
  return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }
}
const inside = (el, inset = 0) => {
  const { x, y, w, h } = box(el)
  return [x + inset, y + inset, x + w - inset, y + h - inset]
}

const pen = document.createElement("canvas").getContext("2d", { willReadFrequently: true })

/** Draws what an element says or shows, `inset` pixels thinner all round, to be filled with drops. */
function trace(el, area, inset) {
  const style = getComputedStyle(el)
  const trim = (by, stroke) => {
    if (!by) return
    pen.lineWidth = 2 * by
    pen.globalCompositeOperation = "destination-out"
    stroke()
    pen.globalCompositeOperation = "source-over"
  }
  const write = (text, x, y) => {
    pen.fillText(text, x, y)
    trim(inset, () => pen.strokeText(text, x, y))
  }
  pen.canvas.width = Math.ceil(area.w)
  pen.canvas.height = Math.ceil(area.h)
  pen.textBaseline = "alphabetic"
  const svg = one("svg", el)
  if (svg) {
    const view = svg.viewBox.baseVal
    const k = Math.min(area.w / view.width, area.h / view.height)
    pen.translate((area.w - view.width * k) / 2, (area.h - view.height * k) / 2)
    pen.scale(k, k)
    pen.lineCap = "butt"
    for (const path of all("[data-fill]", svg)) {
      const shape = new Path2D(path.getAttribute("d"))
      pen.fill(shape)
      trim(inset / k, () => pen.stroke(shape))
    }
    for (const path of all("[data-stroke]", svg)) {
      pen.lineWidth = Number(path.dataset.stroke) - (2 * inset) / k
      pen.stroke(new Path2D(path.getAttribute("d")))
    }
  } else if (el.dataset.fit) {
    const font = (size) => `${style.fontWeight} ${size}px ${style.fontFamily}`
    pen.font = font(200)
    const m = pen.measureText(el.dataset.fit)
    const wide = m.actualBoundingBoxLeft + m.actualBoundingBoxRight
    const high = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent
    const k = Math.min(area.w / wide, area.h / high)
    pen.font = font(200 * k)
    write(el.dataset.fit, (area.w - wide * k) / 2 + m.actualBoundingBoxLeft * k, (area.h - high * k) / 2 + m.actualBoundingBoxAscent * k)
  } else {
    pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
    for (const line of all("span", el)) {
      const at = box(line)
      write(line.textContent, at.x - area.x, at.y - area.y + pen.measureText("B").fontBoundingBoxAscent)
    }
  }
}

/** Spreads the drops evenly over an element's shape. Returns the places, and how far apart they are. */
function places(el) {
  let area = box(el)
  if (!el.dataset.fit && !one("svg", el)) {
    // The letters of a tight heading stick out of its box.
    const room = parseFloat(getComputedStyle(el).fontSize) * 0.4
    area = { x: area.x - room, y: area.y - room, w: area.w + 2 * room, h: area.h + 2 * room }
  }
  // Never closer than 2 pixels: a sliver of a shape would take for ever to fill.
  let gap = 0
  let ink
  // The liquid bulges out past the outermost drops, and that would close the gap in an "e". Once it's
  // known how far apart they are, the shape is drawn again with room for the bulge.
  for (const bulge of [0, 0.6]) {
    trace(el, area, gap * bulge)
    ink = pen.getImageData(0, 0, pen.canvas.width, pen.canvas.height).data
    let covered = 0
    for (let i = 3; i < ink.length; i += 4) covered += ink[i] > 127
    if (!covered) return null
    gap = Math.max(2, Math.sqrt((covered * 1.1547) / vein.count))
  }
  const { width, height } = pen.canvas
  let out = []
  for (let tries = 0; tries < 5; tries++) {
    out = []
    let odd = false
    for (let y = gap / 2; y < height; y += gap * 0.866) {
      for (let x = odd ? gap : gap / 2; x < width; x += gap) {
        if (ink[4 * (Math.floor(y) * width + Math.floor(x)) + 3] > 127) out.push(area.x + x, area.y + y)
      }
      odd = !odd
    }
    const off = out.length / 2 / vein.count
    if (Math.abs(off - 1) < 0.03 || (off < 1 && gap === 2)) break
    gap = Math.max(2, gap * Math.sqrt(Math.max(off, 0.2)))
  }
  return out.length ? { out, gap } : null
}

/** Spreads the drops evenly over a box. */
function placesIn([l, t, r, b]) {
  const gap = Math.sqrt(((r - l) * (b - t) * 1.1547) / vein.count)
  const out = []
  for (let y = t; y < b; y += gap * 0.866) for (let x = l; x < r; x += gap) out.push(x, y)
  return { out, gap }
}

/** Pours the liquid into a shape and holds it there. */
function pour(shape, more = {}, spread = 34) {
  if (!shape) return
  will = { ...REST, time: will.time, gap: shape.gap, ...more }
  vein.shape(shape.out, calm.matches ? 0 : spread)
}

/** How far apart drops must be for all of them to fill `part` of some boxes. */
const gapFor = (areas, part) => Math.sqrt((areas.reduce((sum, [l, t, r, b]) => sum + (r - l) * (b - t), 0) * part) / (vein.count * 0.64))

/** Does something once the liquid has got to where it was poured. */
function afterwards(ms, act) {
  if (calm.matches) {
    settle()
    act()
  } else scene.later = setTimeout(act, ms)
}

// The scenes. Each says how to start, and maybe what to do on every frame.

const MOODS = [
  [0, "gone", "Empty. Find a second client."],
  [0.12, "frown", "Has asked to pay in instalments."],
  [0.35, "flat", "Needs to sit down."],
  [0.62, "fine", "A little pale. Still replying to emails."],
  [0.9, "fine", "Feels fine. You're undercharging."],
]
const HOLDS = 5000

let billed = 0
/** Adds up the bill, and takes that much out of the client. */
async function charge() {
  const ward = one("[data-scene=bleed]")
  const { quantity, price, tax } = one("[data-bill]").elements
  try {
    const bill = (await openBill())([[quantity, price]], tax)
    billed = bill.plain
    one("[data-total]", ward).textContent = `MYR\u00a0${bill.total}`
    one("[data-words]", ward).textContent = bill.words
  } catch (error) {
    console.error(error)
  }
  // The page may have been left while the program was on its way.
  if (here !== "/blood") return
  drain()
  if (calm.matches && scene?.name === "bleed") settle()
}

function drain() {
  const ward = one("[data-scene=bleed]")
  const left = Math.max(0, 1 - billed / HOLDS)
  const [, mood, words] = MOODS.findLast(([from]) => left >= from)
  one(".client", ward).dataset.mood = mood
  const chart = one("[data-mood-words]", ward)
  if (chart.textContent !== words) chart.textContent = words
  if (scene?.name !== "bleed") return
  // Letting go of everything above a line empties the client from the top down.
  const heights = []
  const d = vein.drops()
  for (let i = 6; i < d.length; i += 8) heights.push(d[i])
  heights.sort((a, b) => a - b)
  will.level = left === 0 ? 1e9 : left === 1 ? -1e9 : heights[Math.floor((1 - left) * heights.length)]
}

let symbol = 1
let pointed = 0
function show(li) {
  const coin = one("[data-scene=circulation] [data-blood]")
  for (const other of all(".codes [data-on]")) other.removeAttribute("data-on")
  li.setAttribute("data-on", "")
  coin.dataset.fit = li.dataset.symbol
  one("[data-currency]").textContent = `${li.textContent}, ${li.dataset.name}`
  if (scene?.name === "circulation") pour(places(coin), { wander: 0.9 }, 16)
}

let beat = 0
function turnValve() {
  const jars = one("[data-scene=jars]")
  const [left, pipe, right] = all("[data-box]", jars).map((b) => inside(b, 2))
  // The pipe reaches into both jars, or the boxes wouldn't touch.
  boxes = one("input", jars).checked ? [left, [pipe[0] - 30, pipe[1], pipe[2] + 30, pipe[3]], right] : [left, right]
}

const SCENES = {
  title: { start: (el) => pour(places(one("[data-blood]", el)), { drip: 2.2 }) },
  bleed: {
    start(el) {
      const client = one(".client", el)
      pour(places(client), { gravity: 0.3 }, 24)
      const [l, t, r] = inside(client)
      const tray = inside(one("[data-box]", el), 2)
      boxes = [[l, t, r, tray[1] + 40], tray]
      // It has to be a client before it can be bled.
      afterwards(1300, drain)
    },
  },
  types: { start: (el) => pour(places(one("[data-blood]", el)), { drip: 1 }) },
  circulation: {
    start() {
      const codes = all(".codes li")
      const usual = ["EUR", "JPY", "MYR", "GBP", "INR", "KRW", "USD", "THB", "PHP"]
      show(one(".codes [data-on]") ?? codes.find((c) => c.textContent === usual[0]))
      if (calm.matches) return
      scene.every = setInterval(() => {
        if (performance.now() - pointed > 6000) show(codes.find((c) => c.textContent === usual[symbol++ % usual.length]) ?? codes[0])
      }, 2600)
    },
  },
  jars: {
    start(el) {
      // All of it goes into the browser's jar. It's let go there, and only the valve lets it out.
      const [l, t, r, b] = inside(one("[data-box]", el), 6)
      pour(placesIn([l, t + (b - t) * 0.25, r, b]), {}, 20)
      afterwards(1100, () => {
        will.hold = 0
        will.gap = gapFor([[l, t, r, b]], 0.78)
        if (one("input", el).checked) turnValve()
        else boxes = [[l - 4, t, r + 4, b + 4]]
      })
    },
  },
  heart: {
    start: (el) => pour(places(one("[data-blood]", el)), { hold: 0.03, drip: 0.8 }),
    frame() {
      if (will.hold === 0) return
      // Lub, dub.
      const t = (will.time * 1.1) % 1
      beat = Math.exp(-((t - 0.1) ** 2) / 0.002) + 0.6 * Math.exp(-((t - 0.34) ** 2) / 0.003)
      swell = 1 + beat * 0.16
    },
  },
  doubts: { start: (el) => pour(places(one("[data-blood]", el)), { drip: 1 }) },
  paid: { start: (el) => pour(places(one("[data-blood]", el)), { drip: 2.5 }) },
}

function begin(name) {
  const el = one(`[data-scene="${name}"]`)
  clearTimeout(scene?.later)
  clearInterval(scene?.every)
  scene = { name, el }
  boxes = []
  swell = 1
  SCENES[name].start(el)
  if (calm.matches) settle()
}

/** For people who asked for less motion: the liquid is simply there. */
function settle() {
  vein.step({ ...will, hold: will.hold && 0.08, wander: 0, drip: 0 }, boxes, 200)
  paint(0)
}

/** The section in the middle of the window is the one that has the blood. */
function look() {
  if (busy || !vein) return
  const middle = innerHeight * 0.55
  const now = all("[data-scene]").findLast((el) => el.getBoundingClientRect().top < middle)
  if (now && now !== scene?.el) begin(now.dataset.scene)
  else if (calm.matches) paint(0)
}

// Time

let hand = null
let last = 0
let owed = 0
let running = 0
let scrolled = 0
let cost = 0
const STEP = 1000 / 60

const paint = (ahead) => vein.draw({ gap: will.gap, swell, ahead, time: will.time, lampX: hand?.x ?? innerWidth * 0.3, lampY: hand?.y ?? innerHeight * 0.2 })

function tick(now) {
  running = requestAnimationFrame(tick)
  // A frame can be dated from before the clock was started.
  owed = Math.max(0, Math.min(owed + now - last, STEP * 3))
  last = now
  const steps = Math.floor(owed / STEP)
  if (steps) {
    owed -= steps * STEP
    will.hand = 0
    if (hand && !busy) {
      const x = hand.x + scrollX, y = hand.y + scrollY
      const reach = Math.max(will.gap * 9, 44)
      const [vx, vy] = [(x - hand.px) / steps, (y - hand.py) / steps]
      hand.px = x
      hand.py = y
      const fast = Math.min(1, (will.gap * 5) / (Math.hypot(vx, vy) + 0.001))
      Object.assign(will, { handX: x, handY: y, handVx: vx * fast, handVy: vy * fast, hand: reach })
    }
    // Loose blood slops about when the page is scrolled.
    const moved = scrollY - scrolled
    scrolled = scrollY
    will.tugY = Math.max(-0.5, Math.min(0.5, -moved * 0.012))
    if (scene && !busy) SCENES[scene.name].frame?.()
    const from = performance.now()
    vein.step(will, boxes, steps)
    cost += ((performance.now() - from) / steps - cost) * 0.05
    will.time += steps / 60
  }
  paint(owed / STEP)
}

function run() {
  if (running || calm.matches || document.hidden || !vein) return
  last = performance.now()
  running = requestAnimationFrame(tick)
}
function stop() {
  cancelAnimationFrame(running)
  running = 0
}

// Listening

const listeners = [
  [window, "scroll", look, { passive: true }],
  [window, "pointermove", (e) => {
    hand ??= { px: e.clientX + scrollX, py: e.clientY + scrollY }
    hand.x = e.clientX
    hand.y = e.clientY
  }, { passive: true }],
  [document.documentElement, "pointerleave", () => { hand = null }],
  [window, "pointerup", (e) => { if (e.pointerType !== "mouse") hand = null }],
  [window, "pointercancel", () => { hand = null }],
  [document, "visibilitychange", () => (document.hidden ? stop() : run())],
  [window, "resize", () => {
    clearTimeout(resized)
    resized = setTimeout(() => {
      if (busy || !scene) return
      vein.resize()
      begin(scene.name)
    }, 120)
  }],
]
let resized = 0
let vitals = 0

/** Gives the page its behaviour. The liquid has to be on it already. */
function wake() {
  for (const [on, name, act, how] of listeners) on.addEventListener(name, act, how)
  document.documentElement.classList.add("wet")
  vitals = setInterval(() => {
    one("[data-vital=drops]").textContent = vein.count.toLocaleString("en")
    one("[data-vital=step]").textContent = calm.matches ? "Resting" : `${cost.toFixed(1)} ms`
    one("[data-vital=size]").textContent = `${Math.round(vein.size / 1000)} kB`
  }, 500)
}

function sleep() {
  for (const [on, name, act, how] of listeners) on.removeEventListener(name, act, how)
  document.documentElement.classList.remove("wet")
  clearInterval(vitals)
  clearInterval(scene?.every)
  clearTimeout(scene?.later)
  scene = null
}

const bound = new WeakSet()
/** What works with or without the liquid. The page's elements outlive a visit, so this runs once. */
function bind() {
  const main = one("main")
  if (bound.has(main)) return
  bound.add(main)
  const bill = one("[data-bill]")
  bill.addEventListener("submit", (e) => e.preventDefault())
  bill.addEventListener("input", charge)
  for (const b of all("[data-type]")) {
    b.addEventListener("click", () => {
      for (const other of all("[data-type]")) other.setAttribute("aria-pressed", String(other === b))
      const vat = one("[data-scene=types] [data-blood]")
      vat.dataset.fit = b.dataset.type
      if (scene?.name === "types") begin("types")
    })
  }
  for (const li of all(".codes li")) {
    const point = () => {
      pointed = performance.now()
      if (!li.hasAttribute("data-on")) show(li)
      if (calm.matches && vein) settle()
    }
    li.addEventListener("pointerenter", point)
    li.addEventListener("click", point)
  }
  const valve = one(".valve input")
  const turn = () => {
    one(".jars").classList.toggle("open", valve.checked)
    one(".jars [aria-live]").textContent = valve.checked
      ? "On. New invoices are saved to your account, so you can open them anywhere you log in."
      : "Off. New invoices are saved in this browser and nowhere else."
    if (scene?.name !== "jars" || will.hold > 0) return
    turnValve()
    if (calm.matches) settle()
  }
  valve.addEventListener("change", turn)
  // A browser may bring the switch back as it was before a reload.
  turn()
  let stabs = 0
  one("[data-stab]").addEventListener("click", () => {
    stabs += 1
    one("[data-wound]").textContent = stabs === 1 ? "Stabbed once. Still adding up invoices." : `Stabbed ${stabs} times. Still adding up invoices.`
    if (scene?.name !== "heart" || calm.matches) return
    const d = vein.drops()
    const { x, y, w, h } = box(one(".organ"))
    for (let i = 0; i < d.length; i += 8) {
      const dx = d[i] - x - w / 2, dy = d[i + 1] - y - h / 2
      const r = Math.hypot(dx, dy) + 30
      d[i + 2] = (dx / r) * (900 / (r + 40)) * (3 + Math.random() * 5)
      d[i + 3] = (dy / r) * (900 / (r + 40)) * (3 + Math.random() * 5) - 5
    }
    swell = 1
    boxes = [[x - w * 0.4, y - h, x + w * 1.4, y + h * 1.05]]
    will.hold = 0
    clearTimeout(scene.later)
    scene.later = setTimeout(() => scene?.name === "heart" && begin("heart"), 1500)
  })
}

// In and out. A page here is the nodes in its body, its style sheet and its script, and it's kept
// when it's left, so what was typed on it is still there on the way back.

const STYLES = { "/": "/app/home.css", "/blood": "/app/blood.css" }
const pages = {}
let here = location.pathname.replace(/\/$|\.html$/g, "") || "/"

const sheet = (path) => one(`link[href="${STYLES[path]}"]`)
const keep = () => ({ nodes: [...document.body.children].filter((n) => n !== canvas && n.tagName !== "SCRIPT"), title: document.title, scroll: scrollY })

async function fetchPage(path) {
  if (pages[path]) return pages[path]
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
  return (pages[path] = { nodes, title: doc.title, scroll: 0, fresh: true })
}

function swap(path, page) {
  pages[here] = keep()
  sheet(path).media = "all"
  sheet(here).media = "not all"
  document.body.replaceChildren(...page.nodes, canvas)
  document.title = page.title
  here = path
}

/** The whole window, as places for the drops, and the gap between them. */
function flood() {
  const gap = Math.sqrt((innerWidth * innerHeight * 1.1547) / vein.count) * 1.06
  const out = []
  for (let y = -gap; y < innerHeight + gap; y += gap * 0.866) for (let x = -gap; x < innerWidth + gap; x += gap) out.push(x + scrollX, y + scrollY)
  return { out, gap }
}

const crowdFor = () => (innerWidth < 720 ? 2800 : 5600)

/** Covers the window with blood, coming from a point in it. */
async function cover(x, y) {
  const all_ = flood()
  boxes = []
  will = { ...REST, time: will.time, gap: all_.gap, hold: 0.05, wander: 1.4 }
  swell = 1.35
  vein.shape(all_.out, 46, [x + scrollX, y + scrollY])
  await wait(1500)
}

/** Puts someone who gets around by keyboard or by ear at the top of the new page. */
function greet() {
  const title = one("h1")
  title.tabIndex = -1
  title.focus({ preventScroll: true })
}

async function cross(path, x, y) {
  if (busy) return
  busy = true
  try {
    const [page] = await Promise.all([fetchPage(path), document.fonts.load('900 100px "OpenMono Kinky"').catch(() => {})])
    if (calm.matches) {
      if (path === "/") sleep()
      swap(path, page)
      scrollTo({ top: path === "/" ? page.scroll : 0, behavior: "instant" })
      stop()
      if (path === "/blood") {
        await arrive()
        greet()
      }
      return
    }
    if (!vein) {
      vein = await openVein(canvas, crowdFor())
      vein.prick(x + scrollX, y + scrollY)
    }
    canvas.classList.add("over")
    if (!canvas.isConnected) document.body.append(canvas)
    vein.resize()
    run()
    await cover(x, y)
    if (path === "/") sleep()
    const from = scrollY
    swap(path, page)
    scrollTo({ top: path === "/" ? page.scroll : 0, behavior: "instant" })
    vein.carry(0, scrollY - from)
    scrolled = scrollY
    if (path === "/blood") {
      await arrive()
      greet()
    } else {
      const sign = one("[data-sign]")
      if (page.fresh) {
        page.fresh = false
        await import("/app/home.js")
        sign.scrollIntoView({ block: "center", behavior: "instant" })
        vein.carry(0, scrollY - scrolled)
      }
      sign.classList.remove("bleeding")
      // While the button is hidden it all drains away in the middle of the window.
      const at = box(sign)
      const [sinkX, sinkY] = at.w ? [at.x + at.w / 2, at.y + at.h / 2] : [scrollX + innerWidth / 2, scrollY + innerHeight / 2]
      Object.assign(will, { sink: 1.5, sinkX, sinkY, hold: 0 })
      const start = will.time
      while (will.time - start < 3.2 && !document.hidden) {
        await wait(50)
        will.sink = 1.5 + (will.time - start) * 2.2
      }
      stop()
      canvas.remove()
      canvas.classList.remove("over")
      vein.prick(sinkX, sinkY)
      sign.focus({ preventScroll: true })
    }
  } catch (error) {
    console.error(error)
    location.href = path
  } finally {
    busy = false
    if (here === "/blood" && !scene) look()
  }
}

/** Starts the page once it's on screen. */
async function arrive() {
  bind()
  try {
    await document.fonts.load('900 100px "OpenMono Kinky"')
    if (!canvas.isConnected) document.body.append(canvas)
    if (!vein) {
      vein = await openVein(canvas, crowdFor())
      vein.prick(innerWidth / 2 + scrollX, scrollY - 40)
    }
  } catch (error) {
    // No liquid here: the words and shapes are drawn in plain red instead.
    console.warn(error)
    canvas.remove()
    vein = null
    return
  }
  canvas.classList.remove("over")
  wake()
  charge()
  busy = false
  look()
  run()
}

const plain = (e) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey
const middle = (el) => {
  const r = el.getBoundingClientRect()
  return [r.left + r.width / 2, r.top + r.height / 2]
}

/** Follows a link between the two pages through the blood. */
export function follow(e, link) {
  if (!plain(e)) return
  e.preventDefault()
  if (busy) return
  const path = new URL(link.href).pathname
  history.pushState(null, "", path)
  cross(path, ...middle(link))
}

document.addEventListener("click", (e) => {
  const link = e.target instanceof Element && e.target.closest("[data-leave]")
  if (link) follow(e, link)
})
addEventListener("popstate", () => {
  const path = location.pathname.replace(/\/$|\.html$/g, "") || "/"
  // Links to a part of the same page come through here too.
  if (path === here) return
  if (busy || !STYLES[path]) location.reload()
  else cross(path, innerWidth / 2, innerHeight / 2)
})

if (here === "/blood") arrive()
