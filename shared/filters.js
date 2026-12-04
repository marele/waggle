// Visits filters in the address: fs site, fp page, fr source, fc country, fd device, fk kind.
// Every key but kind takes a list: values joined with “,”, a comma inside a value written %2C (and
// a % as %25), at most 20 per key. OR inside a key, AND across keys.
export const FILTERS = ["fs", "fp", "fr", "fc", "fd", "fk"];
export const MULTI = ["fs", "fp", "fr", "fc", "fd"];
export const FMAX = 20;

export const splitF = (s) => String(s).split(",").map((v) => v.replace(/%2C|%25/gi, (m) => (m.toUpperCase() === "%2C" ? "," : "%")));
export const joinF = (list) => list.map((v) => String(v).replace(/%/g, "%25").replace(/,/g, "%2C")).join(",");

// Parsed filters → the query's bound parameters. Values are only ever parameters ($fp0, $fc1, …);
// the sentinels (unknown country, direct, unknown device) are flags the SQL spells out itself.
export function filterParams(f) {
  const p = {};
  (f.fp || []).forEach((v, i) => { p["fp" + i] = v; });
  let c = 0; for (const v of f.fc || []) { if (v === "XX") p.fcx = 1; else p["fc" + c++] = v; }
  let r = 0, u = 0; for (const v of f.fr || []) { if (v === "(direct)") p.frd = 1; else if (v.startsWith("utm:")) p["fu" + u++] = v.slice(4); else p["fr" + r++] = v; }
  let d = 0; for (const v of f.fd || []) { if (v === "unknown") p.fdu = 1; else p["fd" + d++] = v; }
  if (f.fk) p.fk = f.fk;
  return p;
}

// …and back: the lists a set of parameters stands for (the demo filters its rows with these).
export function paramLists(p) {
  const nth = (k) => Object.keys(p).filter((x) => new RegExp("^" + k + "\\d+$").test(x)).map((x) => p[x]);
  return {
    fp: nth("fp"),
    fc: [...nth("fc"), ...(p.fcx ? ["XX"] : [])],
    fr: [...nth("fr"), ...nth("fu").map((v) => "utm:" + v), ...(p.frd ? ["(direct)"] : [])],
    fd: [...nth("fd"), ...(p.fdu ? ["unknown"] : [])],
    fk: p.fk || "",
  };
}
