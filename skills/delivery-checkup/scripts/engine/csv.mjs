// Small, dependency-free CSV reader. Handles quoted fields, escaped quotes, CRLF and a BOM.
export function parseCSV(input) {
  const s = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows = [];
  let row = [];
  let i = 0;
  const n = s.length;
  while (i < n) {
    let field;
    if (s[i] === '"') {
      let j = i + 1;
      let out = "";
      for (;;) {
        const q = s.indexOf('"', j);
        if (q === -1) { out += s.slice(j); j = n; break; }
        out += s.slice(j, q);
        if (s[q + 1] === '"') { out += '"'; j = q + 2; } else { j = q + 1; break; }
      }
      field = out;
      i = j;
    } else {
      let j = i;
      while (j < n && s[j] !== "," && s[j] !== "\n" && s[j] !== "\r") j += 1;
      field = s.slice(i, j);
      i = j;
    }
    row.push(field);
    if (i >= n) break;
    const c = s[i];
    if (c === ",") { i += 1; if (i >= n) row.push(""); continue; }
    if (c === "\r" && s[i + 1] === "\n") i += 2; else i += 1;
    if (row.length > 1 || row[0] !== "") rows.push(row);
    row = [];
  }
  if (row.length > 1 || (row.length === 1 && row[0] !== "")) rows.push(row);
  return rows;
}

export const normHeader = (h) => String(h || "").toLowerCase().replace(/[^a-z0-9]/g, "");

export function num(v) {
  if (v === undefined || v === null) return 0;
  let t = String(v).trim();
  if (!t || t === "-" || t.toUpperCase() === "NULL") return 0;
  let neg = false;
  if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1); }
  t = t.replace(/[$,\s%]/g, "");
  const x = Number.parseFloat(t);
  if (!Number.isFinite(x)) return 0;
  return neg ? -x : x;
}

// Returns YYYY-MM-DD from "2026-11-01", "2026-11-01 17:03:15", "11/1/26", "11/01/2026".
export function isoDate(v) {
  const t = String(v || "").trim();
  if (!t || t.toUpperCase() === "NULL") return null;
  let y; let mo; let d;
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) { y = Number(m[1]); mo = m[2]; d = m[3]; } else {
    m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
    if (!m) return null;
    y = Number(m[3]);
    if (y < 100) y += y > 50 ? 1900 : 2000;
    mo = String(m[1]).padStart(2, "0");
    d = String(m[2]).padStart(2, "0");
  }
  // Placeholder dates like 12/31/69 (an empty timestamp) are not real orders.
  if (y < 2010 || y > 2050) return null;
  return `${y}-${mo}-${d}`;
}

// Hour of day (0-23) from "2026-11-01 17:03:15", "17:03:15", "4:17 PM", "10 PM".
export function hourOf(v) {
  const t = String(v || "").trim();
  if (!t || t.toUpperCase() === "NULL") return null;
  let m = t.match(/(\d{1,2})(?::\d{2})?(?::\d{2})?\s*([AP]M)/i);
  if (m) {
    let h = Number(m[1]) % 12;
    if (m[2].toUpperCase() === "PM") h += 12;
    return h;
  }
  m = t.match(/(?:^|[ T])(\d{1,2}):\d{2}/);
  if (m) return Number(m[1]);
  return null;
}

export function dayOfWeek(iso) {
  if (!iso) return null;
  const [y, mo, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
}
