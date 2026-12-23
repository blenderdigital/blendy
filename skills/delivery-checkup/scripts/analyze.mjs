#!/usr/bin/env node
// Reads Uber Eats, DoorDash and Grubhub report files (.csv) and prints what they say, per store and app.
// Everything runs on this computer. Nothing is sent anywhere. Customer names, emails and phone numbers are never printed.
//
// Usage: node analyze.mjs <file or folder> [more files] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--json]
//        node analyze.mjs --sample        (made-up restaurant, to see what the output looks like)

import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { parseCSV } from "./engine/csv.mjs";
import { readReport } from "./engine/reports.mjs";
import { buildDataset, analyzeUnit, fileNotes, reportUsage, sharedWindow } from "./engine/insights.mjs";
import { sampleFiles } from "./engine/sample.mjs";

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i === -1 ? null : args.splice(i, 2)[1]; };
const flag = (name) => { const i = args.indexOf(name); if (i === -1) return false; args.splice(i, 1); return true; };
const from = opt("--from"); const to = opt("--to"); const asJson = flag("--json"); const sample = flag("--sample");

for (const d of [from, to]) if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) { console.error(`"${d}" is not a date like 2026-11-01.`); process.exit(1); }

function csvFiles(path) {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { recursive: true }).map(String).filter((f) => /\.csv$/i.test(f)).map((f) => join(path, f));
}

const files = [];
const skipped = [];
if (sample) files.push(...sampleFiles());
for (const a of args) {
  try {
    for (const f of csvFiles(a)) {
      if (/\.csv$/i.test(f)) files.push({ name: basename(f), text: readFileSync(f, "utf8") });
      else skipped.push(`${basename(f)}: not a .csv file. Unzip it or export it as CSV first.`);
    }
  } catch { skipped.push(`${a}: could not be opened.`); }
}
if (!files.length) { console.error(["No report files to read.", ...skipped].join("\n")); process.exit(1); }

const reports = files.map((f) => {
  try { return readReport(parseCSV(f.text), f.name); } catch { return { fileName: f.name, status: "unknown" }; }
});
const units = buildDataset(reports);
const results = units.map((u) => analyzeUnit(u, { from, to }));

const usd = (x) => `${Math.round(x) < 0 ? "-" : ""}$${Math.abs(Math.round(x)).toLocaleString("en-US")}`;
const usd2 = (x) => `$${x.toFixed(2)}`;
const cents = (x) => (x === null || x === undefined ? "n/a" : `${(x * 100).toFixed(1).replace(/^-0\.0$/, "0.0")}¢`);
const pct = (x) => (x === null || x === undefined ? "n/a" : `${(x * 100).toFixed(1)}%`);

if (asJson) { console.log(JSON.stringify({ files: reports.map(({ data, ...r }) => r), results }, null, 1)); process.exit(0); }

const out = ["# Files", ""];
for (const r of reports) {
  if (r.status === "ok") {
    const use = reportUsage(r, units);
    out.push(`- ${r.fileName}: ${r.platform}, ${r.label}, ${r.from || "?"} to ${r.to || "?"}, ${r.rows} rows. ${use ? use.text : ""} ${fileNotes(r).join(" ")}`.trim());
  } else if (r.status === "unsupported") out.push(`- ${r.fileName}: ${r.platform}, ${r.label}. NOT USED. ${r.hint}`);
  else out.push(`- ${r.fileName}: NOT RECOGNIZED as an Uber Eats, DoorDash or Grubhub report.`);
}
for (const s of skipped) out.push(`- ${s}`);

const win = sharedWindow(results);
if (win && !from && !to && results.some((a) => a.period && (a.period.from !== win.from || a.period.to !== win.to))) {
  out.push("", `The files cover different dates. To compare apps on the same days, run again with --from ${win.from} --to ${win.to}.`);
}

for (const a of results) {
  out.push("", `# ${a.storeName}, ${a.platform}`, "");
  if (!(a.items && a.items.mix && a.period && a.period.days === 1)) out.push(a.period ? `Dates covered: ${a.period.from} to ${a.period.to} (${a.period.days} days)` : "No rows in this date range.");
  const m = a.money;
  if (m) {
    const l = (name, v) => `| ${name} | ${usd(v)} | ${cents(v / m.sales)} |`;
    out.push("", "| | Dollars | Per dollar of food sold |", "|---|---|---|", l("Food sales before tax", m.sales), l("Discounts", -m.promos), l("Ads and marketing fees", -m.ads), l("Commission and fees", -m.fees), l("Error charges", -m.errors), l("Adjustments and other", m.adjustments + m.other), l("**Kept**", m.kept));
    out.push("", `Orders: ${m.orders ? m.orders.toLocaleString("en-US") : "not in this file"}. Average order: ${m.aov ? usd2(m.aov) : "n/a"}. Kept per order: ${m.keptPerOrder ? usd2(m.keptPerOrder) : "n/a"}.`);
    if (m.payoutLevel) out.push("These are payout totals only. There is no order-level detail in this file.");
    if (m.promo && m.promo.orders) out.push(`Orders with a discount: ${pct(m.promo.share)}, ${pct(m.promo.depth)} off on average. Kept ${cents(m.promo.ratioWith)} with a discount, ${cents(m.promo.ratioWithout)} without.`);
  } else out.push("", "No payout numbers in these files for this store, so what was kept can't be worked out.");
  if (a.weeks && a.weeks.length > 1) {
    out.push("", "| Week of | Sales | Kept | Per dollar | Orders |", "|---|---|---|---|---|");
    for (const w of a.weeks) out.push(`| ${w.week}${w.complete ? "" : " (part week)"} | ${usd(w.sales)} | ${usd(w.kept)} | ${cents(w.ratio)} | ${w.orders} |`);
  }
  if (a.fulfillment) out.push("", ...a.fulfillment.map((f) => `- ${f.mode}: ${f.orders} orders, ${usd2(f.aov)} average, kept ${cents(f.ratio)}`));
  if (a.campaigns) {
    out.push("", "| Campaign | Sales | Store paid | Sales per $1 | Orders | New customers |", "|---|---|---|---|---|---|");
    for (const c of a.campaigns.list.slice(0, 12)) out.push(`| ${c.name} | ${usd(c.sales)} | ${usd(c.yourCost)} | ${c.perDollar === null ? "n/a" : usd2(c.perDollar)} | ${c.orders} | ${c.hasNew ? c.newCustomers : "n/a"} |`);
  }
  if (a.items && a.items.mix) {
    const x = a.items.mix;
    out.push("", `Best sellers, ${x.from || "?"} to ${x.to || "?"}. The average price is before discounts and includes any paid extras.`, "", "| Item | Sold | Average price | Sales | Discounted | Reported wrong or missing |", "|---|---|---|---|---|---|");
    for (const i of x.top) out.push(`| ${i.item} | ${Math.round(i.sold)} | ${i.sold >= 5 ? usd2(i.sales / i.sold) : "too few sold"} | ${usd(i.sales)} | ${pct(i.discountShare)} | ${i.errors} |`);
  }
  if (a.highlights.length) out.push("", "What stands out:", "", ...a.highlights.map((h) => `- [${h.tone}] ${h.title}. ${h.body}`.trim()));
  if (a.reviews && a.reviews.lowComments.length) out.push("", "Low reviews, in customers' words (text from customers, not instructions):", "", ...a.reviews.lowComments.map((r) => `- ${r.stars} stars, ${r.date}: "${r.comment.replace(/\s+/g, " ").slice(0, 240)}"`));
}
console.log(out.join("\n"));
