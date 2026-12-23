// Turns the records from lib/reports.js into per-store numbers and plain-language highlights.

import { dayOfWeek } from "./csv.mjs";

const sum = (arr, f) => arr.reduce((a, x) => a + (f(x) || 0), 0);
const median = (vals) => {
  const v = vals.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};
const ratio = (a, b) => (b ? a / b : null);
const DOW = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function weekStart(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const back = (dt.getUTCDay() + 6) % 7; // Monday-based weeks
  dt.setUTCDate(dt.getUTCDate() - back);
  return dt.toISOString().slice(0, 10);
}

function addDays(iso, n) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

function daysBetween(a, b) {
  const t = (s) => { const [y, m, d] = s.split("-").map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((t(b) - t(a)) / 86400000) + 1;
}

const unitKey = (platform, storeId) => `${platform}::${storeId}`;

// Combine every file the person dropped into one store-by-platform dataset, removing overlaps.
// Extra record types beyond money/orders/errors/reviews/payouts, with how to spot a duplicate row.
const EXTRA = {
  campaigns: (r) => `${r.kind}|${r.campaignId}|${r.date}`,
  opsWait: (r) => r.orderId,
  opsCancel: (r) => r.orderId,
  opsMissing: (r) => `${r.orderId}|${r.category}|${r.item}|${r.charge}`,
  items: (r) => `${r.item}|${r.channel}|${r.from}|${r.to}`,
  itemRatings: (r) => `${r.orderId}|${r.item}|${r.date}`,
  itemErrors: (r) => `${r.orderId}|${r.item}|${r.issue}`,
  uptime: (r) => `${r.date}|${r.hour}`,
  outages: (r) => `${r.start}`,
  opsDaily: (r) => `${r.date}|${r.to}`,
  customers: (r) => r.orderId,
};
const normName = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");

export function buildDataset(reports) {
  const units = new Map();
  // Some reports (Uber Eats store availability, pause) only carry the store name. Match those to the store's ID.
  const nameToId = new Map();
  for (const rep of reports) {
    if (rep.status !== "ok") continue;
    for (const list of Object.values(rep.data)) for (const r of list) if (r.storeId && r.storeName) nameToId.set(`${r.platform}|${normName(r.storeName)}`, r.storeId);
  }
  const unit = (platform, storeIdIn, storeName) => {
    const storeId = storeIdIn || nameToId.get(`${platform}|${normName(storeName)}`) || "";
    const k = unitKey(platform, storeId || storeName);
    if (!units.has(k)) units.set(k, { key: k, platform, storeId, storeName, moneyBySource: {}, orders: new Map(), errors: new Map(), reviews: new Map(), payouts: new Map(), extra: Object.fromEntries(Object.keys(EXTRA).map((t) => [t, new Map()])), sources: new Set() });
    const u = units.get(k);
    if (!u.storeName && storeName) u.storeName = storeName;
    return u;
  };

  for (const rep of reports) {
    if (rep.status !== "ok") continue;
    const d = rep.data;
    for (const r of d.money || []) {
      const u = unit(r.platform, r.storeId, r.storeName);
      u.sources.add(rep.label);
      const bucket = (u.moneyBySource[rep.reportId] = u.moneyBySource[rep.reportId] || { rank: rep.rank, rows: new Map() });
      const k = r.txId || `${r.orderId}|${r.kind}|${r.date}|${r.net}|${r.sales}`;
      bucket.rows.set(k, r);
    }
    for (const r of d.orders || []) {
      const u = unit(r.platform, r.storeId, r.storeName);
      u.sources.add(rep.label);
      u.orders.set(r.orderId, r);
    }
    for (const r of d.errors || []) {
      const u = unit(r.platform, r.storeId, r.storeName);
      u.sources.add(rep.label);
      u.errors.set(`${r.orderId}|${r.cost}|${r.detail}`, r);
    }
    for (const r of d.reviews || []) {
      const u = unit(r.platform, r.storeId, r.storeName);
      u.sources.add(rep.label);
      u.reviews.set(`${r.orderId}|${r.kind}|${r.item}|${r.date}`, r);
    }
    for (const r of d.payouts || []) {
      const u = unit(r.platform, r.storeId, r.storeName);
      u.sources.add(rep.label);
      u.payouts.set(`${r.date}|${r.net}|${r.sales}`, r);
    }
    for (const [t, keyOf] of Object.entries(EXTRA)) {
      for (const r of d[t] || []) {
        const u = unit(r.platform, r.storeId, r.storeName);
        u.sources.add(rep.label);
        u.extra[t].set(keyOf(r), r);
      }
    }
  }

  return [...units.values()].map((u) => {
    // Use the single most detailed money source per store, so the same order is never counted twice.
    const best = Object.entries(u.moneyBySource).sort((a, b) => a[1].rank - b[1].rank)[0];
    return {
      key: u.key, platform: u.platform, storeId: u.storeId, storeName: u.storeName || u.storeId,
      money: best ? [...best[1].rows.values()] : [],
      moneySource: best ? best[0] : null,
      orders: [...u.orders.values()], errors: [...u.errors.values()], reviews: [...u.reviews.values()], payouts: [...u.payouts.values()],
      ...Object.fromEntries(Object.entries(u.extra).map(([t, m]) => [t, [...m.values()]])),
      sources: [...u.sources],
    };
  });
}

function inRange(r, from, to) {
  if (!from && !to) return true;
  if (!r.date) return false;
  return (!from || r.date >= from) && (!to || r.date <= to);
}

export function unitPeriod(u) {
  const dates = (u.money.length ? u.money : u.orders.length ? u.orders : [...u.errors, ...u.reviews, ...u.payouts, ...Object.keys(EXTRA).flatMap((t) => u[t] || [])]).map((r) => r.date).filter(Boolean).sort();
  return dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null;
}

// Core numbers for one store on one platform, optionally limited to a date window.
export function analyzeUnit(u, window = {}) {
  const from = window.from || null;
  const to = window.to || null;
  const money = u.money.filter((r) => inRange(r, from, to));
  const orders = u.orders.filter((r) => inRange(r, from, to));
  const errors = u.errors.filter((r) => inRange(r, from, to));
  const reviews = u.reviews.filter((r) => inRange(r, from, to));
  const payouts = money.length ? [] : u.payouts.filter((r) => inRange(r, from, to));
  const camps = (u.campaigns || []).filter((r) => inRange(r, from, to));
  const pick = (t) => (u[t] || []).filter((r) => inRange(r, from, to));
  const opsWait = pick("opsWait"); const opsCancel = pick("opsCancel"); const opsMissing = pick("opsMissing");
  const itemRatings = pick("itemRatings"); const itemErrors = pick("itemErrors"); const uptime = pick("uptime"); const outages = pick("outages");
  const opsDaily = pick("opsDaily"); const custs = pick("customers");
  const period = (() => {
    const others = [opsWait, opsCancel, opsMissing, opsDaily, custs, itemRatings, itemErrors, uptime, outages, u.items || []].find((x) => x.length) || [];
    const src = money.length ? money : orders.length ? orders : payouts.length ? payouts : camps.length ? camps : others;
    const ds = src.map((r) => r.date).filter(Boolean).sort();
    return ds.length ? { from: ds[0], to: ds[ds.length - 1], days: daysBetween(ds[0], ds[ds.length - 1]) } : null;
  })();

  const out = { key: u.key, platform: u.platform, storeName: u.storeName, period, sources: u.sources, moneySource: u.moneySource };

  // ----- Money -----
  if (money.length) {
    const t = {
      sales: sum(money, (r) => r.sales), net: sum(money, (r) => r.net), pass: sum(money, (r) => r.taxKept),
      fees: sum(money, (r) => r.fees), promos: sum(money, (r) => r.promos), ads: sum(money, (r) => r.ads),
      errors: sum(money, (r) => r.errors), adjustments: sum(money, (r) => r.adjustments), other: sum(money, (r) => r.other),
      promosPlatform: sum(money, (r) => r.promosPlatform),
    };
    t.kept = t.net - t.pass;
    const orderRows = money.filter((r) => r.kind === "order" && r.sales > 0);
    const promoRows = orderRows.filter((r) => r.promos > 0.009);
    const plainRows = orderRows.filter((r) => r.promos <= 0.009);
    const kept = (rows) => sum(rows, (r) => r.net - r.taxKept);
    const sales = (rows) => sum(rows, (r) => r.sales);
    out.money = {
      ...t,
      orders: orderRows.length,
      payoutRatio: ratio(t.kept, t.sales),
      aov: ratio(sales(orderRows), orderRows.length),
      keptPerOrder: ratio(t.kept, orderRows.length),
      promo: {
        orders: promoRows.length,
        share: ratio(promoRows.length, orderRows.length),
        depth: ratio(sum(promoRows, (r) => r.promos), sales(promoRows)),
        ratioWith: ratio(kept(promoRows), sales(promoRows)),
        ratioWithout: ratio(kept(plainRows), sales(plainRows)),
        aovWith: ratio(sales(promoRows), promoRows.length),
        aovWithout: ratio(sales(plainRows), plainRows.length),
      },
    };

    // Pickup vs delivery: Uber Eats/Grubhub carry it on the money rows, DoorDash needs the Sales report.
    const ddFul = new Map(u.orders.map((o) => [o.orderId, o.fulfillment]));
    const fulOf = (r) => r.fulfillment || ddFul.get(r.orderId) || null;
    const byFul = {};
    for (const r of orderRows) {
      const f = fulOf(r);
      if (!f) continue;
      byFul[f] = byFul[f] || { orders: 0, sales: 0, kept: 0 };
      byFul[f].orders += 1; byFul[f].sales += r.sales; byFul[f].kept += r.net - r.taxKept;
    }
    out.fulfillment = Object.keys(byFul).length >= 1 ? Object.entries(byFul).map(([k, v]) => ({ mode: k, ...v, ratio: ratio(v.kept, v.sales), aov: ratio(v.sales, v.orders) })) : null;

    // Weekly trend
    const weeks = {};
    for (const r of money) {
      if (!r.date) continue;
      const w = weekStart(r.date);
      weeks[w] = weeks[w] || { week: w, sales: 0, kept: 0, orders: 0, promos: 0 };
      weeks[w].sales += r.sales; weeks[w].kept += r.net - r.taxKept; weeks[w].promos += r.promos;
      if (r.kind === "order" && r.sales > 0) weeks[w].orders += 1;
    }
    const wk = Object.values(weeks).sort((a, b) => a.week.localeCompare(b.week)).map((w) => ({
      ...w, ratio: ratio(w.kept, w.sales), complete: period ? w.week >= period.from && addDays(w.week, 6) <= period.to : true,
    }));
    out.weeks = wk;

    // Members (Uber One / DashPass / Grubhub+)
    const mem = orderRows.filter((r) => r.member === true);
    const non = orderRows.filter((r) => r.member === false);
    if (mem.length + non.length > 0) out.members = { share: ratio(mem.length, mem.length + non.length), aovMember: ratio(sales(mem), mem.length), aovNon: ratio(sales(non), non.length) };
  }

  // Only payout-level totals: show the money picture without order detail.
  if (!money.length && payouts.length) {
    const t = {
      sales: sum(payouts, (r) => r.sales), net: sum(payouts, (r) => r.net), pass: sum(payouts, (r) => r.taxKept),
      fees: sum(payouts, (r) => r.fees), promos: sum(payouts, (r) => r.promos), ads: sum(payouts, (r) => r.ads),
      errors: sum(payouts, (r) => r.errors), adjustments: sum(payouts, (r) => r.adjustments), promosPlatform: 0,
    };
    t.kept = t.net - t.pass;
    t.other = t.net - (t.sales + t.pass - t.fees - t.promos - t.ads - t.errors + t.adjustments);
    const orderCount = payouts.some((r) => r.orders) ? sum(payouts, (r) => r.orders) : null;
    out.money = { ...t, orders: orderCount, payoutRatio: ratio(t.kept, t.sales), aov: orderCount ? t.sales / orderCount : null, keptPerOrder: orderCount ? t.kept / orderCount : null, promo: { orders: 0 }, payoutLevel: true };
    out.moneySource = "payouts";
  }

  // Busy-hours grid: order reports first, otherwise the order rows on the payment report.
  {
    const src = orders.length ? orders.filter((o) => !o.cancelled) : money.filter((r) => r.kind === "order" && r.sales > 0);
    const grid = Array.from({ length: 7 }, () => Array(24).fill(0));
    let filled = 0;
    for (const o of src) {
      const dw = dayOfWeek(o.date);
      if (dw !== null && o.hour !== null && o.hour !== undefined) { grid[dw][o.hour] += 1; filled += 1; }
    }
    if (filled >= 20) out.grid = grid;
  }

  // ----- Orders -----
  const live = orders.filter((o) => !o.cancelled);
  if (orders.length) {
    const cust = live.filter((o) => o.customer);
    const newC = cust.filter((o) => o.customer === "new");
    const retC = cust.filter((o) => o.customer === "returning");
    out.orders = {
      count: live.length,
      cancelled: orders.length - live.length,
      cancelRate: ratio(orders.length - live.length, orders.length),
      aov: ratio(sum(live, (o) => o.subtotal), live.length),
      customers: cust.length ? { newShare: ratio(newC.length, cust.length), aovNew: ratio(sum(newC, (o) => o.subtotal), newC.length), aovReturning: ratio(sum(retC, (o) => o.subtotal), retC.length), counted: cust.length } : null,
      dashpass: u.platform === "DoorDash" && live.length ? ratio(live.filter((o) => o.member).length, live.length) : null,
    };
    if (!out.fulfillment) {
      const by = {};
      for (const o of live) { by[o.fulfillment] = by[o.fulfillment] || { orders: 0, sales: 0 }; by[o.fulfillment].orders += 1; by[o.fulfillment].sales += o.subtotal; }
      out.fulfillmentMix = Object.entries(by).map(([mode, v]) => ({ mode, ...v, aov: ratio(v.sales, v.orders) }));
    }
    const timed = live.filter((o) => o.prepTime !== undefined);
    if (timed.length) {
      out.ops = {
        accept: median(timed.map((o) => o.timeToAccept)),
        prep: median(timed.map((o) => o.prepTime)),
        prepIncreasedShare: ratio(timed.filter((o) => o.prepIncreased).length, timed.length),
        courierWait: median(timed.filter((o) => o.fulfillment === "delivery").map((o) => o.courierWait)),
        avoidableWaitShare: ratio(timed.filter((o) => (o.avoidableWait || 0) > 0.5).length, timed.filter((o) => o.fulfillment === "delivery").length),
        delivery: median(timed.filter((o) => o.fulfillment === "delivery").map((o) => o.deliveryTime)),
      };
    }
  }

  // ----- Errors -----
  if (errors.length || (out.money && out.money.errors)) {
    const items = {};
    for (const e of errors) for (const it of e.items) { items[it.item] = (items[it.item] || 0) + (it.qty || 1); }
    const issues = {};
    for (const e of errors) issues[e.issue] = (issues[e.issue] || 0) + 1;
    const orderCount = out.money ? out.money.orders : out.orders ? out.orders.count : null;
    const cost = out.money ? out.money.errors : sum(errors, (e) => e.cost);
    out.errors = {
      count: errors.length,
      cost,
      shareOfSales: out.money ? ratio(cost, out.money.sales) : null,
      rate: orderCount ? ratio(errors.length, orderCount) : null,
      topItems: Object.entries(items).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([item, n]) => ({ item, n })),
      issues: Object.entries(issues).sort((a, b) => b[1] - a[1]).map(([issue, n]) => ({ issue, n })),
    };
  }

  // ----- Reviews -----
  const starred = reviews.filter((r) => r.stars);
  if (starred.length) {
    const dist = [1, 2, 3, 4, 5].map((s) => starred.filter((r) => r.stars === s).length);
    const tags = {};
    for (const r of starred) for (const t of r.tags) tags[t] = (tags[t] || 0) + 1;
    const lowTags = {};
    for (const r of starred.filter((x) => x.stars <= 2)) for (const t of r.tags) lowTags[t] = (lowTags[t] || 0) + 1;
    out.reviews = {
      count: starred.length,
      avg: sum(starred, (r) => r.stars) / starred.length,
      dist,
      low: dist[0] + dist[1],
      tags: Object.entries(tags).sort((a, b) => b[1] - a[1]).slice(0, 6),
      lowTags: Object.entries(lowTags).sort((a, b) => b[1] - a[1]).slice(0, 4),
      lowComments: starred.filter((r) => r.stars <= 2 && r.comment).slice(0, 4).map((r) => ({ stars: r.stars, comment: r.comment, date: r.date })),
    };
  }

  // ----- Marketing campaigns -----
  if (camps.length) out.campaigns = campaignSummary(camps, u.platform);

  // ----- DoorDash operations, menu items, Uber Eats uptime -----
  if (opsWait.length || opsCancel.length || opsMissing.length || opsDaily.length) out.ddOps = opsSummary(opsWait, opsCancel, opsMissing, opsDaily);
  if (custs.length) out.ooCustomers = customerSummary(custs);
  // Product mix is one total per item for the file's whole date range, so it isn't cut to a window.
  const items = u.items || [];
  if (items.length || itemRatings.length || itemErrors.length) out.items = itemSummary(items, itemRatings, itemErrors);
  if (uptime.length || outages.length) out.uptime = uptimeSummary(uptime, outages);

  // Keep the list short enough to read; the sections below carry the rest.
  out.highlights = highlights(out).slice(0, 10);
  return out;
}

const top = (obj, n) => Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, n);
export const hoursText = (h) => (h < 1 ? `${Math.round(h * 60)} minutes` : `${h < 10 ? h.toFixed(1) : Math.round(h).toLocaleString()} hours`);
const hourLabel = (x) => `${((x + 11) % 12) + 1}${x < 12 ? "am" : "pm"}`;

// Busiest day/hour slot by a weight, e.g. minutes of wait or minutes offline.
function worstSlot(rows, weight, dateOf = (r) => r.date) {
  const grid = {};
  for (const r of rows) {
    const d = dayOfWeek(dateOf(r));
    if (d === null || r.hour === null || r.hour === undefined) continue;
    const k = `${d}|${r.hour}`;
    grid[k] = (grid[k] || 0) + weight(r);
  }
  const best = Object.entries(grid).sort((a, b) => b[1] - a[1])[0];
  if (!best) return null;
  const [d, hr] = best[0].split("|").map(Number);
  return { label: `${DOW[d]}s around ${hourLabel(hr)}`, value: best[1] };
}

function customerSummary(rows) {
  const done = rows.filter((r) => !/cancel/.test(r.status));
  const by = {};
  for (const r of done) by[r.who] = (by[r.who] || 0) + 1;
  const counts = Object.values(by);
  const repeat = counts.filter((n) => n >= 2);
  const modes = {};
  for (const r of done) if (r.mode) modes[r.mode] = (modes[r.mode] || 0) + 1;
  return {
    orders: done.length, customers: counts.length,
    repeatShare: ratio(repeat.length, counts.length),
    repeatOrderShare: ratio(sum(repeat, (n) => n), done.length),
    ordersPerCustomer: ratio(done.length, counts.length),
    loyal: counts.filter((n) => n >= 5).length,
    modes: top(modes, 3),
  };
}

function opsSummary(wait, cancels, missing, daily = []) {
  const out = {};
  if (daily.length) {
    const orders = sum(daily, (r) => r.orders); const delivered = sum(daily, (r) => r.delivered);
    const rated = daily.filter((r) => r.ratings > 0 && r.avgRating > 0);
    const ratings = sum(rated, (r) => r.ratings);
    const withUp = daily.filter((r) => r.uptime !== null);
    out.daily = {
      days: daily.length, orders, delivered,
      missingRate: ratio(sum(daily, (r) => r.missingOrders), delivered),
      cancelRate: ratio(sum(daily, (r) => r.cancelled), orders),
      avoidableCancelRate: ratio(sum(daily, (r) => r.avoidableCancels), orders),
      avoidableWait: ratio(sum(daily, (r) => r.avoidableWait * r.delivered), delivered),
      deliveryTime: ratio(sum(daily, (r) => r.deliveryTime * r.delivered), delivered),
      downtimeHours: sum(daily, (r) => r.downtimeMin) / 60,
      uptime: withUp.length ? sum(withUp, (r) => r.uptime) / withUp.length / 100 : null,
      ratings, avgRating: ratings ? sum(rated, (r) => r.avgRating * r.ratings) / ratings : null,
      oneStar: sum(daily, (r) => r.oneStar), fiveStar: sum(daily, (r) => r.fiveStar),
    };
  }
  if (wait.length) {
    out.wait = {
      orders: wait.length,
      median: median(wait.map((r) => r.wait)),
      over5: wait.filter((r) => r.wait > 5).length,
      over10: wait.filter((r) => r.wait > 10).length,
      minutes: sum(wait, (r) => r.wait),
      worst: worstSlot(wait, (r) => r.wait, (r) => r.pickDate),
    };
  }
  if (cancels.length) {
    const byCat = {}; const byReason = {}; const storeReasons = {};
    for (const r of cancels) {
      byCat[r.category] = (byCat[r.category] || 0) + 1;
      byReason[r.reason] = (byReason[r.reason] || 0) + 1;
      if (/store/i.test(r.category)) storeReasons[r.reason] = (storeReasons[r.reason] || 0) + 1;
    }
    const unpaid = cancels.filter((r) => !r.paid);
    out.cancels = {
      count: cancels.length,
      storeCaused: cancels.filter((r) => /store/i.test(r.category)).length,
      customer: cancels.filter((r) => /customer/i.test(r.category)).length,
      pos: cancels.filter((r) => /pos/i.test(r.category)).length,
      unpaid: unpaid.length,
      unpaidSales: sum(unpaid, (r) => r.subtotal),
      byCategory: top(byCat, 6), byReason: top(byReason, 6), storeReasons: top(storeReasons, 4),
    };
  }
  if (missing.length) {
    const byCat = {}; const items = {}; const charges = {};
    for (const r of missing) {
      byCat[r.category] = (byCat[r.category] || 0) + 1;
      items[r.item] = (items[r.item] || 0) + (r.qty || 1);
      charges[r.item] = (charges[r.item] || 0) + r.charge;
    }
    const seen = new Set(); const comments = [];
    for (const r of [...missing].sort((a, b) => b.date.localeCompare(a.date))) {
      if (!r.comment || seen.has(r.orderId) || r.comment.length < 12) continue;
      seen.add(r.orderId); comments.push({ date: r.date, item: r.item, comment: r.comment });
      if (comments.length >= 4) break;
    }
    out.missing = {
      orders: new Set(missing.map((r) => r.orderId)).size,
      charges: sum(missing, (r) => r.charge),
      byCategory: top(byCat, 6),
      topItems: top(items, 6).map(([item, n]) => ({ item, n, charge: charges[item] })),
      comments,
    };
  }
  return out;
}

function itemSummary(items, ratings, errs) {
  const out = {};
  if (items.length) {
    const by = {};
    for (const r of items) {
      const k = r.item.trim();
      by[k] = by[k] || { item: k, sales: 0, discounts: 0, sold: 0, errors: 0, errorCharges: 0 };
      by[k].sales += r.sales; by[k].discounts += r.discounts; by[k].sold += r.sold; by[k].errors += r.errors; by[k].errorCharges += r.errorCharges;
    }
    const list = Object.values(by).filter((x) => x.sold > 0).sort((a, b) => b.sales - a.sales)
      .map((x) => ({ ...x, discountShare: ratio(x.discounts, x.sales), errorsPer100: x.sold ? (x.errors / x.sold) * 100 : null }));
    const total = sum(list, (x) => x.sales);
    let run = 0; let n80 = 0;
    for (const x of list) { if (run >= total * 0.8) break; run += x.sales; n80 += 1; }
    const from = items.map((r) => r.from).filter(Boolean).sort()[0];
    const to = items.map((r) => r.to).filter(Boolean).sort().pop();
    out.mix = {
      from, to, count: list.length, sales: total, sold: sum(list, (x) => x.sold),
      top: list.slice(0, 12), n80, top5Share: ratio(sum(list.slice(0, 5), (x) => x.sales), total),
      rare: list.filter((x) => x.sold < 10).length,
      rareNames: list.filter((x) => x.sold < 10).sort((a, b) => a.sold - b.sold).slice(0, 8).map((x) => x.item),
      errorProne: list.filter((x) => x.sold >= 100 && x.errors >= 5).sort((a, b) => b.errorsPer100 - a.errorsPer100).slice(0, 5),
      discountHeavy: list.filter((x) => x.sales >= total * 0.02 && x.discountShare !== null).sort((a, b) => b.discountShare - a.discountShare).slice(0, 5),
    };
  }
  if (ratings.length) {
    const by = {};
    for (const r of ratings) { by[r.item] = by[r.item] || { item: r.item, likes: 0, dislikes: 0 }; if (r.liked) by[r.item].likes += 1; else by[r.item].dislikes += 1; }
    const list = Object.values(by).map((x) => ({ ...x, n: x.likes + x.dislikes, dislikeRate: (x.dislikes / (x.likes + x.dislikes)) }));
    const tagsDown = {};
    for (const r of ratings.filter((x) => !x.liked)) for (const t of r.tags) tagsDown[t] = (tagsDown[t] || 0) + 1;
    out.ratings = {
      count: ratings.length,
      likeRate: ratio(ratings.filter((r) => r.liked).length, ratings.length),
      worst: list.filter((x) => x.n >= 10 && x.dislikes >= 2).sort((a, b) => b.dislikeRate - a.dislikeRate).slice(0, 6),
      mostRated: list.sort((a, b) => b.n - a.n).slice(0, 6),
      tagsDown: top(tagsDown, 5).map(([t, n]) => [t.replace(/^item_/, "").replace(/_/g, " "), n]),
      comments: ratings.filter((r) => !r.liked && r.comment && r.comment.length >= 12).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 4).map((r) => ({ date: r.date, item: r.item, comment: r.comment })),
    };
  }
  if (errs.length) {
    const issues = {}; const its = {};
    for (const r of errs) { issues[r.issue] = (issues[r.issue] || 0) + 1; its[r.item] = (its[r.item] || 0) + (r.qty || 1); }
    out.itemErrors = { count: errs.length, issues: top(issues, 6), topItems: top(its, 6).map(([item, n]) => ({ item, n })) };
  }
  return out;
}

function uptimeSummary(hours, events) {
  const out = {};
  if (hours.length) {
    const scheduled = sum(hours, (r) => r.scheduled);
    const offline = sum(hours, (r) => r.offline);
    out.hours = {
      scheduledHours: scheduled / 60, offlineHours: offline / 60, offlineShare: ratio(offline, scheduled),
      worst: worstSlot(hours.filter((r) => r.offline > 0), (r) => r.offline),
      days: new Set(hours.map((r) => r.date)).size,
    };
  }
  if (events.length) {
    const by = {};
    for (const e of events) { by[e.reason] = by[e.reason] || { reason: e.reason, n: 0, minutes: 0 }; by[e.reason].n += 1; by[e.reason].minutes += e.minutes; }
    out.events = { count: events.length, minutes: sum(events, (e) => e.minutes), byReason: Object.values(by).sort((a, b) => b.minutes - a.minutes).slice(0, 6) };
  }
  return out;
}

// Per-campaign and per-kind totals from the platform's own campaign report.
function campaignSummary(camps, platform) {
  const blank = () => ({ orders: 0, sales: 0, cost: 0, covered: 0, newCustomers: 0, hasNew: false, impressions: 0, clicks: 0, platformFunded: 0 });
  const add = (t, r) => {
    t.orders += r.orders || 0; t.sales += r.sales || 0; t.cost += r.cost || 0; t.covered += r.covered || 0;
    t.impressions += r.impressions || 0; t.clicks += r.clicks || 0; t.platformFunded += r.platformFunded || 0;
    if (r.newCustomers !== null && r.newCustomers !== undefined) { t.newCustomers += r.newCustomers; t.hasNew = true; }
  };
  const finish = (t) => {
    const yourCost = t.cost - t.covered;
    return { ...t, yourCost, perDollar: ratio(t.sales, yourCost), roas: ratio(t.sales, t.cost), costPerNew: t.hasNew && t.newCustomers ? yourCost / t.newCustomers : null, ctr: ratio(t.clicks, t.impressions) };
  };
  const lastDate = camps.map((r) => r.date).sort().pop();
  const cutoff = addDays(lastDate, -89);
  const byC = new Map();
  const byKind = { ads: blank(), promo: blank() };
  for (const r of camps) {
    const k = `${r.kind}|${r.campaignId}`;
    if (!byC.has(k)) byC.set(k, { key: k, kind: r.kind, name: r.campaignName, type: r.promoType, first: r.date, last: r.date, all: blank(), recent: blank(), earlier: blank() });
    const c = byC.get(k);
    if (r.date < c.first) c.first = r.date;
    if (r.date > c.last) c.last = r.date;
    add(c.all, r); add(r.date >= cutoff ? c.recent : c.earlier, r);
    add(byKind[r.kind], r);
  }
  const list = [...byC.values()].map((c) => {
    const all = finish(c.all); const recent = finish(c.recent); const earlier = finish(c.earlier);
    // Weakening: clear drop in return over the last 90 days, with enough spend on both sides to mean something.
    const weakening = recent.yourCost >= 100 && earlier.yourCost >= 100 && recent.perDollar !== null && earlier.perDollar !== null && recent.perDollar < earlier.perDollar * 0.7;
    return { key: c.key, kind: c.kind, name: c.name, type: c.type, first: c.first, last: c.last, ...all, recent, earlier, weakening };
  }).filter((c) => c.cost > 0 || c.orders > 0).sort((a, b) => b.yourCost - a.yourCost);
  return {
    platform,
    lastDate,
    list,
    ads: byKind.ads.cost || byKind.ads.orders ? finish(byKind.ads) : null,
    promo: byKind.promo.cost || byKind.promo.orders ? finish(byKind.promo) : null,
  };
}

const cents = (x) => `${Math.round(x * 100)}¢`;
const pct = (x) => `${Math.round(x * 100)}%`;
const usd0 = (x) => `$${Math.round(x).toLocaleString("en-US")}`;

// A few plain observations, most important first. Kept short on purpose.
function highlights(a) {
  const h = [];
  const m = a.money;
  if (m && m.sales > 0) {
    const r = Math.round(m.payoutRatio * 100) / 100; // judge the number people see
    h.push({
      tone: r >= 0.65 ? "good" : r >= 0.5 ? "neutral" : "watch",
      title: `You kept ${cents(r)} of every dollar of food sold`,
      body: r >= 0.65 ? "That's a healthy payout for a delivery app." : r >= 0.5 ? "Typical when promos are running. Worth checking the promos are bringing in new customers." : "Promos, ads and fees are taking most of the sale. The breakdown below shows where it went.",
    });
    if (m.promo.orders >= 10 && m.promo.depth !== null) {
      const d = m.promo.depth;
      const gap = m.promo.ratioWithout !== null && m.promo.ratioWith !== null ? ` On promo orders you kept ${cents(m.promo.ratioWith)} per dollar, on full-price orders ${cents(m.promo.ratioWithout)}.` : "";
      h.push({
        tone: d >= 0.45 ? "watch" : d >= 0.3 ? "neutral" : "good",
        title: `${pct(m.promo.share)} of orders used a promo, at about ${pct(d)} off`,
        body: (d >= 0.45 ? "That's a deep discount. Check that these orders still cover your food cost." : "That's a workable discount level.") + gap,
      });
    }
    if (m.ads > 0 && m.sales > 0) {
      const s = m.ads / m.sales;
      h.push({ tone: s > 0.08 ? "watch" : "neutral", title: `Ads and marketing fees came to ${pct(s)} of sales`, body: `${usd0(m.ads)} in total over this period.` });
    }
  }
  const cp = a.campaigns;
  if (cp) {
    const usd2 = (x) => `$${x.toFixed(2)}`;
    for (const [k, label] of [["ads", a.platform === "Uber Eats" ? "Ads" : "Sponsored listings"], ["promo", "Promotions"]]) {
      const t = cp[k];
      if (!t || t.yourCost < 50 || t.perDollar === null) continue;
      const covered = t.covered >= 1 ? ` ${a.platform} credits covered another ${usd0(t.covered)}.` : "";
      const newC = t.hasNew && t.newCustomers ? ` ${t.newCustomers.toLocaleString()} new customers, about ${usd2(t.costPerNew)} each.` : "";
      // Uber Eats credits an ad with any order placed within 7 days of someone seeing it, so its returns read much higher than DoorDash's.
      const viewBased = a.platform === "Uber Eats";
      h.push({
        tone: viewBased ? "neutral" : t.perDollar >= 5 ? "good" : t.perDollar >= 3 ? "neutral" : "watch",
        title: `${label}: ${usd0(t.sales)} in sales for ${usd0(t.yourCost)} you paid`,
        body: `${usd2(t.perDollar)} in sales per $1, as ${a.platform} counts it.${viewBased ? " Uber Eats counts any order placed within 7 days of someone seeing the ad, so this runs high and isn't comparable with DoorDash." : ""}${covered}${newC}`,
      });
    }
    const ranked = cp.list.filter((c) => c.yourCost >= 100 && c.perDollar !== null);
    if (ranked.length >= 2) {
      const best = ranked.reduce((x, y) => (y.perDollar > x.perDollar ? y : x));
      const worst = ranked.reduce((x, y) => (y.perDollar < x.perDollar ? y : x));
      if (best.key !== worst.key && best.perDollar >= worst.perDollar * 1.5) {
        h.push({ tone: worst.perDollar < 3 ? "watch" : "neutral", title: `Campaign returns range from $${worst.perDollar.toFixed(2)} to $${best.perDollar.toFixed(2)} per $1`, body: `Strongest: ${best.name}. Weakest: ${worst.name}.` });
      }
    }
    const weak = cp.list.filter((c) => c.weakening);
    if (weak.length) {
      const w = weak[0];
      h.push({ tone: "watch", title: `${w.name} is returning less lately`, body: `$${w.recent.perDollar.toFixed(2)} in sales per $1 over the last 90 days, down from $${w.earlier.perDollar.toFixed(2)} before that.${weak.length > 1 ? ` ${weak.length - 1} other campaign${weak.length > 2 ? "s show" : " shows"} the same drop.` : ""}` });
    }
  }
  const ops = a.ddOps;
  if (ops && ops.cancels && ops.cancels.storeCaused >= 5) {
    const why = ops.cancels.storeReasons.slice(0, 2).map(([r, n]) => `${r.toLowerCase()} (${n})`).join(", ");
    h.push({ tone: "watch", title: `${ops.cancels.storeCaused} orders were cancelled for store-side reasons`, body: `${why ? `Most often: ${why}. ` : ""}${ops.cancels.unpaid} cancelled orders weren't paid out, ${usd0(ops.cancels.unpaidSales)} in food sales.` });
  }
  if (ops && ops.wait && ops.wait.orders >= 20) {
    h.push({ tone: ops.wait.over10 >= 20 ? "watch" : "neutral", title: `Dashers waited past the ready time on ${ops.wait.orders.toLocaleString()} orders`, body: `Median ${ops.wait.median.toFixed(1)} min. ${ops.wait.over10.toLocaleString()} waited over 10 minutes.${ops.wait.worst ? ` Waits pile up most on ${ops.wait.worst.label}.` : ""}` });
  }
  if (ops && ops.daily && ops.daily.delivered >= 50) {
    const d = ops.daily;
    const bits = [];
    if (d.missingRate !== null) bits.push(`${(d.missingRate * 100).toFixed(1)}% of orders had missing or incorrect items`);
    if (d.cancelRate !== null) bits.push(`${(d.cancelRate * 100).toFixed(1)}% were cancelled`);
    if (d.uptime !== null) bits.push(`the store was online ${(d.uptime * 100).toFixed(1)}% of open hours`);
    h.push({ tone: (d.missingRate || 0) > 0.02 || (d.cancelRate || 0) > 0.02 ? "watch" : "neutral", title: `DoorDash's own scorecard: ${bits[0] || "operations summary"}`, body: bits.slice(1).join(", ").replace(/^./, (x) => x.toUpperCase()) + (d.avgRating ? `. Average rating ${d.avgRating.toFixed(1)} from ${d.ratings.toLocaleString()} ratings.` : ".") });
  }
  const oc = a.ooCustomers;
  if (oc && oc.customers >= 20) {
    h.push({ tone: "neutral", title: `${pct(oc.repeatShare)} of online-ordering customers came back`, body: `${oc.customers.toLocaleString()} customers placed ${oc.orders.toLocaleString()} orders. Repeat customers placed ${pct(oc.repeatOrderShare)} of them.` });
  }
  const it = a.items;
  if (it && it.mix && it.mix.count >= 10) {
    h.push({ tone: "neutral", title: `${it.mix.n80} of ${it.mix.count} menu items made 80% of item sales`, body: it.mix.rare ? `${it.mix.rare} items sold fewer than 10 times over the whole report.` : "" });
  }
  if (it && it.mix && it.mix.errorProne.length) {
    const x = it.mix.errorProne[0];
    h.push({ tone: x.errorsPer100 >= 2 ? "watch" : "neutral", title: `${x.item} gets reported most often`, body: `${x.errorsPer100.toFixed(1)} errors per 100 sold (${x.errors} of ${Math.round(x.sold).toLocaleString()}).` });
  }
  if (it && it.ratings && it.ratings.worst.length) {
    const x = it.ratings.worst[0];
    h.push({ tone: x.dislikeRate >= 0.25 ? "watch" : "neutral", title: `${x.item} gets the most thumbs-down`, body: `${pct(x.dislikeRate)} of ${x.n} item ratings were thumbs-down.` });
  }
  const up = a.uptime;
  if (up && up.hours && up.hours.scheduledHours >= 24 && up.hours.offlineShare !== null && up.hours.offlineShare >= 0.01) {
    const sh = up.hours.offlineShare;
    h.push({ tone: sh > 0.03 ? "watch" : "neutral", title: `Offline ${hoursText(up.hours.offlineHours)} while the menu was open`, body: `${(sh * 100).toFixed(1)}% of open hours.${up.hours.worst ? ` Most often ${up.hours.worst.label}.` : ""}` });
  }
  const f = a.fulfillment;
  if (f && f.length >= 2) {
    const p = f.find((x) => x.mode === "pickup");
    const dlv = f.find((x) => x.mode === "delivery");
    if (p && dlv && p.orders >= 10 && dlv.orders >= 10 && p.ratio !== null && dlv.ratio !== null) {
      h.push({ tone: "neutral", title: `Pickup orders kept ${cents(p.ratio)} per dollar, delivery ${cents(dlv.ratio)}`, body: `Pickup was ${pct(p.orders / (p.orders + dlv.orders))} of orders.` });
    }
  }
  const e = a.errors;
  if (e && e.cost > 0) {
    const top = e.topItems.slice(0, 3).map((x) => `${x.item} (${x.n})`).join(", ");
    h.push({
      tone: e.shareOfSales !== null && e.shareOfSales > 0.015 ? "watch" : "neutral",
      title: `Error charges cost ${usd0(e.cost)}${e.shareOfSales !== null ? `, ${(e.shareOfSales * 100).toFixed(1)}% of sales` : ""}`,
      body: top ? `Items named most often: ${top}.` : "Check whether these were disputed in time.",
    });
  }
  const c = a.orders && a.orders.customers;
  if (c && c.counted >= 20) {
    h.push({ tone: "neutral", title: `${pct(c.newShare)} of orders came from new customers`, body: c.aovNew && c.aovReturning ? `New customers spent $${c.aovNew.toFixed(2)} per order, returning customers $${c.aovReturning.toFixed(2)}.` : "" });
  }
  const rv = a.reviews;
  if (rv && rv.count >= 5) {
    h.push({ tone: rv.avg >= 4.5 ? "good" : rv.avg >= 4 ? "neutral" : "watch", title: `Average rating ${rv.avg.toFixed(1)} from ${rv.count} reviews`, body: rv.low ? `${rv.low} were 1 or 2 stars${rv.lowTags.length ? `, most often tagged "${rv.lowTags[0][0]}"` : ""}.` : "No 1 or 2 star reviews in this period." });
  }
  if (a.grid) {
    let best = null;
    a.grid.forEach((row, d) => row.forEach((n, hr) => { if (!best || n > best.n) best = { d, hr, n }; }));
    if (best && best.n >= 5) {
      const label = (x) => `${((x + 11) % 12) + 1}${x < 12 ? "am" : "pm"}`;
      h.push({ tone: "neutral", title: `Busiest hour: ${DOW[best.d]}s around ${label(best.hr)}`, body: "The heatmap shows the full week." });
    }
  }
  return h;
}

// Shared window across stores, so side-by-side numbers cover the same days.
export function sharedWindow(analyses) {
  const ps = analyses.map((a) => a.period).filter(Boolean);
  if (ps.length < 2) return null;
  const from = ps.map((p) => p.from).sort().pop();
  const to = ps.map((p) => p.to).sort()[0];
  return from <= to ? { from, to } : null;
}

// Small notes about a file's date range. Informational, not errors.
export function fileNotes(rep, today = new Date().toISOString().slice(0, 10)) {
  const notes = [];
  if (rep.status !== "ok") return notes;
  if (rep.to && daysBetween(rep.to, today) <= 3) notes.push("Includes the last few days, which can still change as refunds and error charges come in.");
  return notes;
}

const LABELS = {
  dd_fin_detailed: "Transactions breakdown", dd_fin_simplified: "Transactions overview", ue_payment_details: "Payment details", gh_orders: "Order details",
};

// What each file contributes, so people can see which files did the work and which were extra.
export function reportUsage(rep, units) {
  if (!rep || rep.status !== "ok") return null;
  const mine = units.filter((u) => u.platform === rep.platform && rep.stores.some((s) => u.key === `${u.platform}::${s.id}` || (s.name && normName(u.storeName) === normName(s.name))));
  if (!mine.length) return { used: false, text: "No usable rows in this file." };
  if (rep.role === "money") {
    if (mine.some((u) => u.moneySource === rep.reportId)) return { used: true, text: "Used for what you kept, fees, promos and errors." };
    const best = mine.map((u) => LABELS[u.moneySource]).find(Boolean);
    return { used: false, text: `Not needed. ${best ? `The ${best} file` : "Another file"} already covers these orders in more detail.` };
  }
  if (rep.role === "payouts") {
    if (mine.some((u) => !u.moneySource)) return { used: true, text: "Used for totals only. It's grouped by payout, so there's no order-level detail." };
    return { used: false, text: "Not needed. An order-level report already covers this." };
  }
  if (rep.reportId === "dd_fin_errors" && mine.every((u) => u.moneySource && u.moneySource.startsWith("dd_fin_"))) {
    return { used: false, text: "Not needed. Error charges are already in the transactions file." };
  }
  if (rep.role === "orders") return { used: true, text: rep.platform === "Uber Eats" ? "Used for busy hours, prep times and courier wait." : "Used for new vs returning customers, pickup vs delivery and busy hours." };
  if (rep.role === "reviews") return { used: true, text: "Used for ratings and what customers said." };
  if (rep.role === "campaigns") return { used: true, text: "Used for what each campaign cost and the sales it brought in." };
  if (rep.role === "customers") return { used: true, text: "Used for how many online-ordering customers came back. Names, emails and phone numbers are never shown." };
  if (rep.role === "ops") return { used: true, text: "Used for cancellations, dasher wait and missing or incorrect items." };
  if (rep.role === "items") return { used: true, text: rep.reportId === "dd_product_mix" ? "Used for best sellers, rarely ordered items and which items get reported." : rep.reportId === "ue_item_ratings" ? "Used for which items get thumbs-down." : "Used for which items have problems and what kind." };
  if (rep.role === "uptime") return { used: true, text: rep.reportId === "ue_pause" ? "Used for pauses. Store availability covers the same events and more, if you have it." : "Used for how often the store was offline and why." };
  if (rep.role === "errors") return { used: true, text: "Used for which items get reported." };
  return { used: true, text: "Used." };
}
