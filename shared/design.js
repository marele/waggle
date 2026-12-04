// The design allow-list: the only font sizes, line heights, text colours and radii a render may use.
// DESIGN.md documents the same lists in words; the tokens live in console/client/app.css.txt
// (/* tokens:start */ … /* tokens:end */). `npm run shots` runs `check` in every shot and fails a
// state whose rendered values fall outside these lists. Change a list here and in DESIGN.md together.

export const DESIGN = {
  // ≤ this width the phone sizes apply (the console switches at 640, the setup page at 760; shots use 390)
  phone: 640,
  // font size (px) → allowed line heights (px)
  type: {
    desktop: { 12: [16, 20], 14: [20], 16: [24], 20: [20], 24: [32], 32: [40], 40: [48], 96: [88] },
    // phones: no 14; running and secondary text is 16/24, labels and captions 12/16
    phone: { 12: [16, 20], 16: [24], 20: [28], 24: [32], 32: [40], 72: [72] },
  },
  weights: [300, 400, 500, 600],
  // text colours: ink, one muted grey (sec = ter), up, down; canvas = text on an ink fill (primary button)
  text: { ink: "#edeef0", sec: "#92969f", ter: "#92969f", up: "#3fb27f", down: "#e5674e", canvas: "#0a0b0d" },
  // the light toast is the one inverted surface: its own ink, secondary and tertiary
  toast: ["#0a0b0d", "#50545c", "#6c717b", "#ffffff"],
  // code snippets only (keywords, strings, functions, numbers): the Funnels "Add an event" box
  code: ["#c3a6ff", "#8fd3a8", "#7fb8ff", "#ffc27a"],
  // radii in px (2 4 8 16, 6 and 12 as concentric insets, 24 squircle cards), plus 50%; anything at least half the box's short side counts as round
  radii: [2, 4, 6, 8, 12, 16, 24],
  radiiPct: ["50%"],
};

// Runs inside the page (shots.mjs passes it to Runtime.evaluate). Returns the first offenders as
// "selector: property value" strings, one per distinct selector + value. Pure DOM, no imports.
export function check(D, width) {
  const phone = width <= D.phone;
  const type = phone ? D.type.phone : D.type.desktop;
  const hex = (c) => {
    const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return c;
    const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number), h = (n) => Math.round(n).toString(16).padStart(2, "0");
    return "#" + h(p[0]) + h(p[1]) + h(p[2]) + (p.length > 3 && p[3] < 1 ? h(p[3] * 255) : "");
  };
  const name = (el) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + [...el.classList].slice(0, 2).map((c) => "." + c).join("");
  const sel = (el) => (el.parentElement && el.parentElement !== document.body ? name(el.parentElement) + " > " : "") + name(el);
  const colours = new Set([...Object.values(D.text), ...D.toast, ...(D.code || [])]);
  const bad = new Map();
  const flag = (el, what) => { const k = sel(el) + ": " + what; if (!bad.has(k)) bad.set(k, 1); };
  for (const el of document.querySelectorAll("body *")) {
    if (el.closest("svg") && el.tagName.toLowerCase() !== "svg") continue;
    const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
    const cs = getComputedStyle(el); if (cs.visibility === "hidden") continue;
    let op = 1; for (let e = el; e && e !== document.documentElement; e = e.parentElement) op *= +getComputedStyle(e).opacity;
    if (op < 0.05) continue;
    const rad = cs.borderTopLeftRadius;
    if (rad !== "0px") {
      const v = parseFloat(rad), round = !rad.endsWith("%") && v >= Math.min(r.width, r.height) / 2 - 0.5;
      if (!round && !(rad.endsWith("%") ? D.radiiPct.includes(rad) : D.radii.includes(v))) flag(el, "radius " + rad);
    }
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) || el.matches("textarea, select, input:not([type=checkbox]):not([type=radio])");
    if (!own || cs.color === "rgba(0, 0, 0, 0)") continue; // transparent text = a skeleton or a shimmer
    const fs = parseFloat(cs.fontSize), lh = cs.lineHeight === "normal" ? "normal" : parseFloat(cs.lineHeight);
    if (!type[fs]) flag(el, "font-size " + fs + "px");
    else if (!type[fs].includes(lh)) flag(el, `line-height ${lh}px on ${fs}px`);
    if (!D.weights.includes(+cs.fontWeight)) flag(el, "font-weight " + cs.fontWeight);
    if (!colours.has(hex(cs.color))) flag(el, "colour " + hex(cs.color));
  }
  return [...bad.keys()];
}
