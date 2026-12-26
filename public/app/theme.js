// Runs before the page is painted, so a dark page never flashes white. The theme is `light`, `dark`,
// or `system` for the device's own. The app changes it in its settings, and the guide for developers has a switch.
const device = matchMedia("(prefers-color-scheme: dark)")

// What's shown in a browser that keeps nothing.
let unkept = "light"

function chosenTheme() {
  try {
    return localStorage.getItem("theme") ?? unkept
  } catch {
    return unkept
  }
}

function showTheme() {
  const theme = chosenTheme()
  const dark = theme === "dark" || (theme === "system" && device.matches)
  document.documentElement.classList.toggle("dark", dark)
  for (const b of document.querySelectorAll("[data-theme-switch]")) b.setAttribute("aria-checked", String(dark))
}

function setTheme(theme) {
  unkept = theme
  try {
    localStorage.setItem("theme", theme)
  } catch {}
  showTheme()
}

showTheme()
device.addEventListener("change", showTheme)
document.addEventListener("DOMContentLoaded", showTheme)
document.addEventListener("click", (e) => {
  if (!(e.target instanceof Element) || !e.target.closest("[data-theme-switch]")) return
  setTheme(document.documentElement.classList.contains("dark") ? "light" : "dark")
})
