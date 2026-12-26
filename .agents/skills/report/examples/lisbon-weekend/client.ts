// Makes the packing list tickable on a phone, and remembers the ticks on this device. The printed page keeps the
// empty boxes.

const key = "lisbon-weekend:packing"
const boxes = [...document.querySelectorAll<HTMLInputElement>(".packing input[type=checkbox]")]
let saved: boolean[] = []
try {
  saved = JSON.parse(localStorage.getItem(key) ?? "[]") as boolean[]
} catch {
  saved = []
}
for (const [i, box] of boxes.entries()) {
  box.disabled = false
  box.checked = saved[i] ?? box.checked
  box.addEventListener("change", () => {
    try {
      localStorage.setItem(key, JSON.stringify(boxes.map((b) => b.checked)))
    } catch {
      // Storage off: ticks last until the page is closed.
    }
  })
}
