#!/usr/bin/env node
// Works out what a store kept on each delivery app. Reads one JSON file, prints a table. Nothing is sent anywhere.
//
// Usage: node payout.mjs numbers.json
//
// {
//   "store": "Store name",
//   "apps": [{
//     "app": "Uber Eats",
//     "current":  { "label": "Nov 2026", "sales": 0, "promos": 0, "promoFees": 0, "ads": 0, "fees": 0,
//                   "errors": 0, "credits": 0, "adjustments": 0, "tax": 0, "net": 0, "orders": 0 },
//     "previous": { same fields, optional }
//   }]
// }
//
// Enter costs (promos, promoFees, ads, fees, errors) as positive numbers. Credits are money back to the store.
// Adjustments can be plus or minus. Tax is what was passed through to the store, 0 if the app paid it.
// Sales are before tax. Net is the payout. Orders is optional.

import { readFileSync } from "node:fs";

const FIELDS = ["sales", "promos", "promoFees", "ads", "fees", "errors", "credits", "adjustments", "tax", "net"];
const usd = (x) => `${Math.round(x) < 0 ? "-" : ""}$${Math.abs(Math.round(x)).toLocaleString("en-US")}`;
const cents = (x) => (x === null ? "n/a" : `${(x * 100).toFixed(1)}¢`);
const pct = (x) => (x === null ? "n/a" : `${(x * 100).toFixed(1)}%`);
const div = (a, b) => (b ? a / b : null);

function clean(raw, where, notes) {
  const m = { label: raw.label || "" };
  for (const f of FIELDS) {
    const v = raw[f] === undefined || raw[f] === null ? 0 : Number(raw[f]);
    if (!Number.isFinite(v)) throw new Error(`${where}: "${f}" is not a number`);
    m[f] = v;
  }
  m.orders = raw.orders ? Number(raw.orders) : null;
  for (const f of ["promos", "promoFees", "ads", "fees", "errors"]) {
    if (m[f] < 0) { m[f] = -m[f]; notes.push(`${where}: ${f} was entered as a negative and read as a cost.`); }
  }
  if (m.sales <= 0) throw new Error(`${where}: sales must be more than zero`);
  const expected = m.sales + m.tax - m.promos - m.promoFees - m.ads - m.fees - m.errors + m.credits + m.adjustments;
  m.gap = m.net - expected;
  if (Math.abs(m.gap) > Math.max(1, m.sales * 0.001)) notes.push(`${where}: the lines are off from the payout by ${usd(m.gap)}. Re-read the page before using these numbers.`);
  return finish(m);
}

function finish(m) {
  m.kept = m.net - m.tax;
  m.marketing = m.ads + m.promoFees; // DoorDash lists these as one line, so they are compared together
  m.keptShare = div(m.kept, m.sales);
  m.commissionRate = div(m.fees, m.sales - m.promos);
  m.average = m.orders ? m.sales / m.orders : null;
  m.keptPerOrder = m.orders ? m.kept / m.orders : null;
  return m;
}

function combine(list) {
  const t = { label: list[0].label, orders: list.every((m) => m.orders) ? list.reduce((a, m) => a + m.orders, 0) : null };
  for (const f of FIELDS) t[f] = list.reduce((a, m) => a + m[f], 0);
  return finish(t);
}

function main() {
  const file = process.argv[2];
  if (!file) throw new Error("Give the path to a JSON file. See the notes at the top of this script.");
  const input = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(input.apps) || !input.apps.length) throw new Error('"apps" needs at least one entry');
  const notes = [];
  const apps = input.apps.map((a) => ({
    app: a.app,
    current: clean(a.current, `${a.app} ${a.current.label || "current"}`, notes),
    previous: a.previous ? clean(a.previous, `${a.app} ${a.previous.label || "previous"}`, notes) : null,
  }));
  const cols = apps.map((a) => ({ ...a }));
  if (apps.length > 1) cols.push({ app: "Together", current: combine(apps.map((a) => a.current)), previous: apps.every((a) => a.previous) ? combine(apps.map((a) => a.previous)) : null });

  const row = (name, f) => `| ${name} | ${cols.map(f).join(" | ")} |`;
  const line = (name, key, sign = -1) => row(name, (c) => `${usd(sign * c.current[key])} (${cents(div(sign * c.current[key], c.current.sales))})`);
  const out = [];
  out.push(`# ${input.store || "Store"}: ${cols[0].current.label}`, "");
  out.push(`| | ${cols.map((c) => c.app).join(" | ")} |`, `|---|${cols.map(() => "---").join("|")}|`);
  out.push(row("Sales before tax", (c) => usd(c.current.sales)));
  out.push(line("Discounts", "promos"), line("Promo fees", "promoFees"), line("Ads", "ads"), line("Commission and fees", "fees"), line("Errors", "errors"), line("Credits", "credits", 1), line("Adjustments", "adjustments", 1));
  out.push(row("**Kept**", (c) => `**${usd(c.current.kept)} (${cents(c.current.keptShare)})**`));
  out.push(row("Commission as a share of sales after discounts", (c) => pct(c.current.commissionRate)));
  out.push(row("Orders", (c) => (c.current.orders ? c.current.orders.toLocaleString("en-US") : "n/a")));
  out.push(row("Average order", (c) => (c.current.average ? `$${c.current.average.toFixed(2)}` : "n/a")));
  out.push(row("Kept per order", (c) => (c.current.keptPerOrder ? `$${c.current.keptPerOrder.toFixed(2)}` : "n/a")));

  if (cols.some((c) => c.previous)) {
    out.push("", `## Against ${cols.find((c) => c.previous).previous.label}`, "", `| | ${cols.map((c) => c.app).join(" | ")} |`, `|---|${cols.map(() => "---").join("|")}|`);
    const cmp = (name, f) => row(name, (c) => (c.previous ? f(c.previous, c.current) : "not read"));
    out.push(cmp("Sales", (p, n) => `${usd(p.sales)} to ${usd(n.sales)} (${pct(div(n.sales - p.sales, p.sales))})`));
    out.push(cmp("Kept", (p, n) => `${usd(p.kept)} to ${usd(n.kept)} (${pct(div(n.kept - p.kept, p.kept))})`));
    out.push(cmp("Kept per dollar", (p, n) => `${cents(p.keptShare)} to ${cents(n.keptShare)}`));
    for (const [k, name] of [["promos", "Discounts"], ["marketing", "Ads and promo fees"], ["fees", "Commission"], ["credits", "Credits"], ["errors", "Errors"]]) out.push(cmp(`${name}, per dollar of sales`, (p, n) => `${cents(p[k] / p.sales)} to ${cents(n[k] / n.sales)}`));
    out.push(cmp("Commission rate after discounts", (p, n) => `${pct(p.commissionRate)} to ${pct(n.commissionRate)}`));
    out.push(cmp("Kept on each extra dollar sold", (p, n) => (n.sales - p.sales > p.sales * 0.05 ? cents((n.kept - p.kept) / (n.sales - p.sales)) : "sales didn't grow enough to say")));
  }
  out.push("", "## Checks", "", ...(notes.length ? notes.map((n) => `- ${n}`) : ["- Every month's lines add up to its payout."]));
  console.log(out.join("\n"));
}

try { main(); } catch (e) { console.error(`Could not work out the payout. ${e.message}`); process.exit(1); }
