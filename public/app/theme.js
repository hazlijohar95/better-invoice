// Runs before the page is painted, so a dark page never flashes white.
const root = document.documentElement

function setTheme(dark) {
  root.classList.toggle("dark", dark)
  for (const b of document.querySelectorAll("[data-theme-switch]")) b.setAttribute("aria-checked", String(dark))
}

setTheme((localStorage.getItem("theme") ?? "light") === "dark")

document.addEventListener("DOMContentLoaded", () => setTheme(root.classList.contains("dark")))
document.addEventListener("click", (e) => {
  if (!(e.target instanceof Element) || !e.target.closest("[data-theme-switch]")) return
  const dark = !root.classList.contains("dark")
  localStorage.setItem("theme", dark ? "dark" : "light")
  setTheme(dark)
})
