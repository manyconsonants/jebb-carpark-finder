// Text formatting. No DOM or app state, so it can be unit-tested in Node.

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Straight-line distances, so they're marked approximate.
export const fmtDist = (m) => (m < 1000 ? `~${Math.round(m / 10) * 10} m` : `~${(m / 1000).toFixed(1)} km`);
export const spokenDist = (m) => (m < 1000 ? `about ${Math.round(m / 10) * 10} metres` : `about ${(m / 1000).toFixed(1)} kilometres`);

export const fmtTime = (d) => d.toLocaleTimeString("en-SG", { hour: "numeric", minute: "2-digit" });

export function fmtAge(d, now = Date.now()) {
  const min = Math.round((now - d.getTime()) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.floor(h / 24)} days ago`;
}

// Open-air means some of the lots are surface lots, so you may park in the
// rain or sun ("Surface/Multi-Storey" counts). Basement, covered, mechanised
// and multi-storey carparks are sheltered.
export const isOpenAir = (t) => /surface/i.test(String(t));

// Which carparks a shelter filter keeps: "all", "sheltered" or "open".
export const matchesShelter = (cp, filter) =>
  filter === "open" ? isOpenAir(cp.type) : filter === "sheltered" ? !isOpenAir(cp.type) : true;

// HDB's "Multi-Storey Car Park" etc., in the words people use.
export function shortType(t) {
  const s = String(t).toLowerCase();
  if (s.includes("surface") && (s.includes("multi") || s.includes("mechanised"))) return "Partly open-air";
  if (s.includes("multi")) return "Multi-storey";
  if (s.includes("basement")) return "Basement";
  if (s.includes("surface")) return "Open-air";
  if (s.includes("mechanised")) return "Mechanised";
  return String(t).replace(/ car park$/i, "");
}
