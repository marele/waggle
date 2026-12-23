// A UTC SQL timestamp or a Unix time (seconds or milliseconds, sometimes sent as a string).
export function sqlTimestamp(value) {
  if (value == null || value === "") return null;
  const text = String(value);
  if (typeof value === "number" || /^\d+$/.test(text)) {
    const n = Number(value);
    return new Date(n < 1e10 ? n * 1000 : n);
  }
  return new Date(text.replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? "" : "Z"));
}
