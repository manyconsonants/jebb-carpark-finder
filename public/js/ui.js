// Toasts (short-lived, optional action) and notes (lasting messages at the top of the panel).
import { $ } from "./state.js";

// ---------- Toast ----------
// toast(msg, ms) or toast(msg, { ms, action: { label, run } }).
// Hovering or focusing the toast pauses its timer.
let timer = null, toastLeft = 0, toastStarted = 0, hasAction = false;

export function hideToast() {
  $("toast").hidden = true;
  clearTimeout(timer);
  hasAction = false;
  document.body.classList.remove("toast-open");
}
function startTimer(ms) {
  clearTimeout(timer);
  toastLeft = ms;
  toastStarted = Date.now();
  timer = setTimeout(hideToast, ms);
}
export function toast(msg, opts = {}) {
  const { ms = 5000, action = null } = typeof opts === "number" ? { ms: opts } : opts;
  const t = $("toast");
  const btn = $("toast-action");
  hasAction = !!action;
  t.hidden = false; // unhide first so screen readers notice the new text
  document.body.classList.add("toast-open");
  $("toast-msg").textContent = msg;
  btn.hidden = !action;
  btn.onclick = action ? () => { hideToast(); action.run(); } : null;
  if (action) btn.textContent = action.label;
  startTimer(ms);
}
const pause = () => { clearTimeout(timer); toastLeft -= Date.now() - toastStarted; };
const resume = () => { if (!$("toast").hidden) startTimer(Math.max(toastLeft, 4000)); };
["mouseenter", "focusin"].forEach((ev) => $("toast").addEventListener(ev, pause));
["mouseleave", "focusout"].forEach((ev) => $("toast").addEventListener(ev, resume));

// An Undo toast only makes sense until the location changes again.
export function dismissUndo() { if (hasAction) hideToast(); }

// ---------- Notes ----------
// Lasting messages at the top of the panel (outside the GRC, live counts
// down, offline, location blocked). Unlike toasts they stay until resolved.
// Notes change one at a time and only when their text changes, so screen
// readers don't re-read them on every refresh and focus on a note survives.
const notes = new Map();
const noteEls = new Map();
export const getNote = (key) => notes.get(key);
export function setNote(key, text) {
  if ((notes.get(key) ?? null) === (text || null)) return;
  if (text) {
    notes.set(key, text);
    let p = noteEls.get(key);
    if (!p) {
      p = document.createElement("p");
      p.className = "note";
      p.dataset.key = key;
      p.tabIndex = -1;
      noteEls.set(key, p);
      $("notes").appendChild(p);
    }
    p.textContent = text;
  } else {
    notes.delete(key);
    noteEls.get(key)?.remove();
    noteEls.delete(key);
  }
}
