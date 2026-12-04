// Analytics Engine can send a UTC SQL timestamp or a Unix time.
export function sqlTimestamp(value, digitStrings = false) {
  if (value == null || value === "") return null;
  const text = String(value);
  if (digitStrings && /^\d+$/.test(text)) return new Date(+text * (text.length <= 10 ? 1000 : 1));
  if (!digitStrings && typeof value === "number") return new Date(value < 1e12 ? value * 1000 : value);
  return new Date(text.replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? "" : "Z"));
}
