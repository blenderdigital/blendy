// Recognizes DoorDash, Uber Eats and Grubhub exports and turns them into a few common record shapes.
// Everything here runs in the browser. Nothing is sent anywhere.

import { normHeader, num, isoDate, hourOf } from "./csv.mjs";

const has = (hs, ...keys) => keys.every((k) => hs.includes(k));
const hasStart = (hs, prefix) => hs.some((h) => h.startsWith(prefix));

// Column getter that matches on normalized header names (exact first, then prefix).
function columns(headers) {
  const hs = headers.map(normHeader);
  const cache = {};
  const idx = (...names) => {
    const key = names.join("|");
    if (key in cache) return cache[key];
    let found = -1;
    for (const nm of names) {
      const n = normHeader(nm);
      found = hs.indexOf(n);
      if (found >= 0) break;
    }
    if (found < 0) {
      for (const nm of names) {
        const n = normHeader(nm);
        found = hs.findIndex((h) => h.startsWith(n) && !h.includes("historicalreferenceonly"));
        if (found >= 0) break;
      }
    }
    cache[key] = found;
    return found;
  };
  return {
    has: (...names) => idx(...names) >= 0,
    str: (row, ...names) => { const i = idx(...names); return i >= 0 ? String(row[i] ?? "").trim() : ""; },
    num: (row, ...names) => { const i = idx(...names); return i >= 0 ? num(row[i]) : 0; },
  };
}

const clean = (s) => (s && s.toUpperCase() !== "NULL" ? s : "");

function fulfillmentFrom(text) {
  const t = String(text || "").toLowerCase();
  if (!t) return null;
  if (t.includes("pickup") || t.includes("pick-up") || t.includes("pick up")) return "pickup";
  if (t.includes("dine")) return "dine-in";
  if (t.includes("deliver") || t.includes("dasher") || t.includes("courier") || t.includes("merchant_fleet")) return "delivery";
  return null;
}

// Every money row follows: net = sales + taxKept - fees - promos - ads - errors + adjustments + other
function moneyRow(r) {
  const known = r.sales + r.taxKept - r.fees - r.promos - r.ads - r.errors + r.adjustments;
  return { ...r, other: Math.round((r.net - known) * 100) / 100 };
}

// Parse "1 Sodas missing; 2 Spicy Smash Burger incorrect" into item names.
function itemsFromDescription(desc) {
  const out = [];
  for (const part of String(desc || "").split(";")) {
    const m = part.trim().match(/^(\d+)\s+(.+?)\s+(missing|incorrect)$/i);
    if (m) out.push({ item: m[2], qty: Number(m[1]), kind: m[3].toLowerCase() });
  }
  return out;
}

// ---------- DoorDash ----------

function ddMoney(rows, headers, variant) {
  const c = columns(headers);
  const out = { money: [], errors: [] };
  for (const r of rows) {
    const type = c.str(r, "Transaction type").toLowerCase();
    if (!type && !c.str(r, "Subtotal")) continue;
    const storeId = c.str(r, "Store ID");
    const storeName = c.str(r, "Store name") || c.str(r, "Business name");
    const date = isoDate(c.str(r, "Timestamp local date", "Timestamp local time")) || isoDate(c.str(r, "Timestamp UTC date"));
    const hour = hourOf(c.str(r, "Order received local time") || c.str(r, "Timestamp local time"));
    const desc = clean(c.str(r, "Description"));
    let kind = "other";
    if (type === "order" || type.includes("delivery")) kind = "order";
    else if (type.includes("error")) kind = "error";
    else if (type.includes("adjust")) kind = "adjustment";
    else if (type.includes("fee") || type.includes("ad")) kind = /ad/i.test(desc) || type.includes("ad") ? "ad" : "fee";

    let fees; let promos; let ads; let taxKept; let promosPlatform;
    if (variant === "detailed") {
      fees = -(c.num(r, "Commission") + c.num(r, "Payment processing fee"));
      promos = -c.num(r, "Customer discounts from marketing | (funded by you)", "Customer discounts from marketing (funded by you)");
      promosPlatform = -(c.num(r, "Customer discounts from marketing | (funded by DoorDash)") + c.num(r, "Customer discounts from marketing | (funded by a third-party)"));
      ads = -c.num(r, "Marketing fees | (including any applicable taxes)", "Marketing fees");
      taxKept = c.num(r, "Subtotal tax passed to merchant") + c.num(r, "Bag fee");
      // Rows from before DoorDash's early-2025 format change only fill the "historical reference" columns.
      if (!promos && !ads) {
        const histAll = c.num(r, "Marketing fees (for historical reference only) | (all discounts and fees)")
          + c.num(r, "Marketing fee tax (for historical reference only) | (taxes on any applicable marketing fees)");
        const histAd = c.num(r, "Ad fee (for historical reference only)") + c.num(r, "Ad fee tax (for historical reference only)");
        const histDisc = c.num(r, "Merchant funded subtotal discount amount | (for historical reference only)");
        if (histAll || histAd) {
          promos = Math.abs(histDisc);
          ads = -(histAll + histAd) - promos;
        }
      }
    } else {
      fees = -(c.num(r, "Commission") + c.num(r, "Merchant fees") + c.num(r, "Tax (merchant fees)"));
      promos = -c.num(r, "Customer discounts");
      promosPlatform = 0;
      ads = -c.num(r, "Marketing fees");
      taxKept = c.num(r, "Tax (subtotal)");
    }
    const errorsAmt = -c.num(r, "Error charges");
    const row = moneyRow({
      platform: "DoorDash",
      storeId,
      storeName,
      date,
      hour,
      orderId: (c.str(r, "DoorDash order ID") || "").toUpperCase(),
      txId: c.str(r, "DoorDash transaction ID"),
      kind,
      channel: c.str(r, "Channel"),
      fulfillment: null,
      member: null,
      sales: c.num(r, "Subtotal"),
      taxKept,
      fees,
      promos,
      promosPlatform,
      ads,
      errors: errorsAmt,
      adjustments: c.num(r, "Adjustments"),
      net: c.num(r, "Net total"),
    });
    out.money.push(row);
    if (kind === "error" && errorsAmt) {
      out.errors.push({
        platform: "DoorDash", storeId, storeName, date, orderId: row.orderId,
        issue: /incorrect/i.test(desc) ? "Incorrect item" : /missing/i.test(desc) ? "Missing item" : "Other",
        items: itemsFromDescription(desc), cost: errorsAmt, detail: desc,
      });
    }
  }
  return out;
}

function ddErrorsOnly(rows, headers) {
  const c = columns(headers);
  const errors = [];
  for (const r of rows) {
    const amt = -c.num(r, "Error charges");
    if (!amt) continue;
    const desc = clean(c.str(r, "Description"));
    errors.push({
      platform: "DoorDash", storeId: c.str(r, "Store ID"), storeName: c.str(r, "Store name"),
      date: isoDate(c.str(r, "Timestamp local time")), orderId: c.str(r, "DoorDash order ID").toUpperCase(),
      issue: /incorrect/i.test(desc) ? "Incorrect item" : /missing/i.test(desc) ? "Missing item" : "Other",
      items: itemsFromDescription(desc), cost: amt, detail: desc,
    });
  }
  return { errors };
}

function ddPayouts(rows, headers) {
  const c = columns(headers);
  const payouts = [];
  for (const r of rows) {
    const sales = c.num(r, "Subtotal");
    const net = c.num(r, "Net total");
    if (!sales && !net) continue;
    payouts.push({
      platform: "DoorDash", storeId: c.str(r, "Store ID"), storeName: c.str(r, "Store name"),
      date: isoDate(c.str(r, "Payout date")), sales, net,
      taxKept: c.num(r, "Subtotal tax passed to merchant"),
      fees: -(c.num(r, "Commission") + c.num(r, "Payment processing fee")),
      promos: -c.num(r, "Customer discounts from marketing | (funded by you)"),
      ads: -c.num(r, "Marketing fees | (including any applicable taxes)", "Marketing fees"),
      errors: -c.num(r, "Error charges"), adjustments: c.num(r, "Adjustments"),
      status: c.str(r, "Payout status"),
    });
  }
  return { payouts };
}

function ddSalesByOrder(rows, headers) {
  const c = columns(headers);
  const orders = [];
  for (const r of rows) {
    const id = c.str(r, "Order ID");
    if (!id) continue;
    const ful = c.str(r, "Fulfillment type").toLowerCase();
    const ctype = c.str(r, "Customer type").toLowerCase();
    orders.push({
      platform: "DoorDash", storeId: c.str(r, "Store ID"), storeName: c.str(r, "Store name"),
      orderId: id.toUpperCase(), date: isoDate(c.str(r, "Order placed date")), hour: hourOf(c.str(r, "Order placed time")),
      subtotal: c.num(r, "Subtotal"), items: c.num(r, "Total item count"),
      fulfillment: ful.includes("pickup") ? "pickup" : fulfillmentFrom(ful) || "delivery",
      cancelled: c.str(r, "Is cancelled").toLowerCase() === "true",
      member: c.str(r, "Is DashPass").toLowerCase() === "true",
      customer: ctype === "new" ? "new" : ctype === "repeat" || ctype === "returning" ? "returning" : null,
      hadError: c.str(r, "Is missing or incorrect").toLowerCase() === "true",
      channel: c.str(r, "Channel"),
    });
  }
  return { orders };
}

// ---------- Uber Eats ----------

function uePaymentDetails(rows, headers) {
  const c = columns(headers);
  const money = [];
  for (const r of rows) {
    const storeId = c.str(r, "Store UUID");
    if (!storeId) continue;
    const status = c.str(r, "Order Status").toLowerCase();
    const otherDesc = c.str(r, "Other payments description");
    const otherPay = c.num(r, "Other payments");
    const isAd = /ad spend|ads/i.test(otherDesc);
    let kind = "order";
    if (isAd) kind = "ad";
    else if (status === "refund") kind = "refund";
    else if (status === "cancelled" || status === "unfulfilled") kind = "cancelled";
    else if (!status) kind = otherDesc ? "fee" : "other";
    const offersExTax = c.num(r, "Offers on items (incl. tax)") - c.num(r, "Tax On Offers on items");
    const deliveryOffersExTax = c.num(r, "Delivery Offer Redemptions (incl. tax)") - c.num(r, "Tax On Delivery Offer Redemptions");
    const promos = -(offersExTax + deliveryOffersExTax + c.num(r, "Offer Redemption Fee") + c.num(r, "Marketing Adjustment"));
    const fees = -(c.num(r, "Marketplace Fee") + c.num(r, "Tax on Marketplace Fee") + c.num(r, "Delivery Network Fee")
      + c.num(r, "Tax on Delivery Network Fee") + c.num(r, "Order Processing Fee"));
    money.push(moneyRow({
      platform: "Uber Eats", storeId, storeName: c.str(r, "Store Name"),
      date: isoDate(c.str(r, "Order Date")), hour: hourOf(c.str(r, "Order Accept Time")),
      orderId: c.str(r, "Order ID").toUpperCase(), txId: null, kind,
      channel: c.str(r, "Order Channel"),
      fulfillment: fulfillmentFrom(c.str(r, "Dining Mode")),
      member: c.str(r, "Customer Uber-Membership Status") ? /member/i.test(c.str(r, "Customer Uber-Membership Status")) && !/non/i.test(c.str(r, "Customer Uber-Membership Status")) : null,
      sales: c.num(r, "Sales (excl. tax)"),
      // Sales tax that stays with the restaurant (not withheld by Uber as marketplace facilitator).
      taxKept: c.num(r, "Tax on Sales") + c.num(r, "Tax on Chargeback Amount") + c.num(r, "Tax on Price Adjustments")
        + c.num(r, "Tax On Offers on items") + c.num(r, "Tax On Delivery Offer Redemptions")
        + c.num(r, "Marketplace Facilitator Tax") + c.num(r, "Marketplace Facilitator Tax Adjustment") + c.num(r, "Bag Fee"),
      fees,
      promos,
      promosPlatform: 0,
      ads: isAd ? -otherPay : 0,
      errors: -(c.num(r, "Chargeback Amount")),
      adjustments: c.num(r, "Price adjustments (excl. tax)"),
      net: c.num(r, "Total payout"),
    }));
  }
  return { money };
}

function uePayoutSummary(rows, headers) {
  const c = columns(headers);
  const payouts = [];
  for (const r of rows) {
    const storeId = c.str(r, "Store UUID");
    if (!storeId) continue;
    payouts.push({
      platform: "Uber Eats", storeId, storeName: c.str(r, "Store Name"), date: isoDate(c.str(r, "Payout Date")),
      sales: c.num(r, "Sales (excl. tax)"), net: c.num(r, "Total payout"), orders: c.num(r, "Order Count"),
      fees: -(c.num(r, "Marketplace Fee") + c.num(r, "Tax on Marketplace Fee") + c.num(r, "Delivery Network Fee") + c.num(r, "Tax on Delivery Network Fee") + c.num(r, "Order Processing Fee")),
      promos: -((c.num(r, "Offers on items (incl. tax)") - c.num(r, "Tax On Offers on items"))
        + (c.num(r, "Delivery Offer Redemptions (incl. tax)") - c.num(r, "Tax On Delivery Offer Redemptions"))
        + c.num(r, "Offer Redemption Fee") + c.num(r, "Marketing Adjustment")),
      // The payout summary has no description for "Other payments"; on Uber Eats this is almost always ad spend.
      ads: -c.num(r, "Other payments"), errors: -c.num(r, "Chargeback Amount"), adjustments: c.num(r, "Price adjustments (excl. tax)"),
      taxKept: c.num(r, "Tax on Sales") + c.num(r, "Tax on Chargeback Amount") + c.num(r, "Tax on Price Adjustments")
        + c.num(r, "Tax On Offers on items") + c.num(r, "Tax On Delivery Offer Redemptions")
        + c.num(r, "Marketplace Facilitator Tax") + c.num(r, "Marketplace Facilitator Tax Adjustment") + c.num(r, "Bag Fee"),
    });
  }
  return { payouts };
}

function ueOrderHistory(rows, headers) {
  const c = columns(headers);
  const orders = [];
  for (const r of rows) {
    const id = c.str(r, "Order ID");
    if (!id) continue;
    const status = c.str(r, "Order Status").toLowerCase();
    const t = (name) => { const v = c.str(r, name); return v === "" ? null : num(v); };
    orders.push({
      platform: "Uber Eats", storeId: c.str(r, "Store UUID"), storeName: c.str(r, "Store"),
      orderId: id.toUpperCase(), date: isoDate(c.str(r, "Time Customer Ordered") || c.str(r, "Date Ordered")),
      hour: hourOf(c.str(r, "Time Customer Ordered")),
      subtotal: c.num(r, "Ticket Size"), items: c.num(r, "Menu Item Count"),
      fulfillment: fulfillmentFrom(c.str(r, "Fulfillment Type")) || "delivery",
      cancelled: status === "canceled" || status === "cancelled" || status === "failed",
      canceledBy: c.str(r, "Canceled By"),
      member: !!c.str(r, "Subscription Pass"),
      customer: null, hadError: null, channel: c.str(r, "Order Channel"),
      scheduled: c.str(r, "Scheduled?") === "1",
      timeToAccept: t("Time to Accept"), prepTime: t("Original Prep Time"),
      prepIncreased: c.str(r, "Prep Time Increased?") === "1",
      courierWait: t("Courier Wait Time (Restaurant)"), avoidableWait: t("Avoidable Courier Wait Time (Restaurant)"),
      deliveryTime: t("Total Delivery Time"), handoff: t("Total Prep & Handoff Time"),
    });
  }
  return { orders };
}

function ueOrdersWithErrors(rows, headers) {
  const c = columns(headers);
  const errors = [];
  for (const r of rows) {
    const id = c.str(r, "Order ID");
    if (!id) continue;
    const issueRaw = c.str(r, "Item Issue Details") || c.str(r, "Order Issue");
    const issue = /WRONG_ORDER/i.test(issueRaw) ? "Wrong order" : /MISSING/i.test(issueRaw) ? "Missing item"
      : /QUALITY|BURNT|COLD|TEMPERATURE/i.test(issueRaw) ? "Food quality" : /WRONG|INCORRECT|CUSTOM/i.test(issueRaw) ? "Incorrect item" : "Other";
    const items = c.str(r, "Items with error").split(/,\s*/).filter(Boolean).map((item) => ({ item, qty: 1, kind: issue }));
    errors.push({
      platform: "Uber Eats", storeId: c.str(r, "Store UUID"), storeName: c.str(r, "Store"),
      date: isoDate(c.str(r, "Time Customer Ordered")), orderId: id.toUpperCase(), issue, items,
      cost: c.num(r, "Chargeback Amount"), refunded: c.num(r, "Customer Refunded"), detail: c.str(r, "Customer Feedback"),
    });
  }
  return { errors };
}

const TAG_LABELS = {
  restaurant_sustainable_packaging: "Good packaging", restaurant_reliable_service: "Reliable", restaurant_great_selection: "Great selection",
  restaurant_consistent: "Consistent", restaurant_convenient: "Convenient", restaurant_store_accommodating: "Accommodating",
  restaurant_missed_request: "Missed a request", restaurant_too_slow: "Too slow", restaurant_inconsistent: "Inconsistent",
};
const tagLabel = (t) => TAG_LABELS[t] || t.replace(/^restaurant_|^item_|^menu_item_/, "").replace(/_/g, " ").replace(/^\w/, (m) => m.toUpperCase());

function ueReviews(rows, headers) {
  const c = columns(headers);
  const reviews = [];
  for (const r of rows) {
    const type = c.str(r, "Rating Type");
    const val = c.str(r, "Rating Value");
    if (!type && !val) continue;
    const isStore = !type || /merchant|restaurant|store/i.test(type);
    const n = num(val);
    reviews.push({
      platform: "Uber Eats", storeId: c.str(r, "Store UUID"), storeName: c.str(r, "Store"),
      date: isoDate(c.str(r, "Rating Date") || c.str(r, "Rating Time")), orderId: c.str(r, "Order ID").toUpperCase(),
      kind: isStore ? "store" : "item", item: c.str(r, "Menu Item", "Item Name"),
      stars: isStore && n >= 1 && n <= 5 ? n : null,
      thumbs: !isStore ? (/up|like|1|true/i.test(val) ? "up" : /down|dislike|0|false/i.test(val) ? "down" : null) : null,
      tags: c.str(r, "Rating Tags").split(",").map((t) => t.trim()).filter(Boolean).map(tagLabel),
      comment: c.str(r, "Comment"),
    });
  }
  return { reviews };
}

// ---------- Grubhub ----------

function ghOrders(rows, headers) {
  const c = columns(headers);
  const money = [];
  const orders = [];
  for (const r of rows) {
    const id = c.str(r, "order_number");
    if (!id) continue;
    const storeId = c.str(r, "grubhub_store_id");
    const storeName = c.str(r, "store_name");
    const date = isoDate(c.str(r, "order_date"));
    const hour = hourOf(c.str(r, "order_time_local") || c.str(r, "hour_of_day"));
    const ful = fulfillmentFrom(c.str(r, "fulfillment_type")) || "delivery";
    const sales = c.num(r, "order_subtotal");
    const fees = -(c.num(r, "order_commission") + c.num(r, "order_delivery_commission") + c.num(r, "order_gh_plus_commission") + c.num(r, "order_processing_fee"));
    const promos = -c.num(r, "order_merchant_funded_promotion_and_loyalty");
    const ct = c.str(r, "customer_type").toLowerCase();
    money.push(moneyRow({
      platform: "Grubhub", storeId, storeName, date, hour, orderId: id, txId: null, kind: "order", channel: c.str(r, "order_channel"),
      fulfillment: ful, member: /gh\+|plus/i.test(c.str(r, "gh_plus_customer")) && !/non/i.test(c.str(r, "gh_plus_customer")),
      sales, taxKept: c.num(r, "order_sales_tax") + c.num(r, "order_withheld_sales_tax"), fees, promos, promosPlatform: 0, ads: 0, errors: 0, adjustments: c.num(r, "order_subtotal_adjustments"),
      net: c.num(r, "order_merchant_total"),
    }));
    orders.push({
      platform: "Grubhub", storeId, storeName, orderId: id, date, hour, subtotal: sales, items: null, fulfillment: ful,
      cancelled: false, member: null, customer: ct === "new" ? "new" : ct ? "returning" : null, hadError: null, channel: c.str(r, "order_channel"),
    });
  }
  return { money, orders };
}

// ---------- Marketing results (one row per campaign per day) ----------
// Common shape for DoorDash Marketing and Uber Eats Ad performance:
// cost = what the platform charges against the campaign (fees + discounts you fund, or ad spend),
// covered = the part the platform or a third party paid back (DoorDash marketing credits),
// sales/orders = what the platform attributes to the campaign, counted the platform's own way.

function ddMarketing(rows, headers, kind) {
  const c = columns(headers);
  const campaigns = [];
  for (const r of rows) {
    const date = isoDate(c.str(r, "Date"));
    const campaignId = c.str(r, "Campaign ID");
    if (!date || !campaignId) continue;
    const fees = c.num(r, "Marketing fees");
    const you = kind === "promo" ? c.num(r, "Customer discounts from marketing | (Funded by you)") : 0;
    const credit = c.num(r, "DoorDash marketing credit");
    const third = c.num(r, "Third-party contribution");
    const cost = fees + you;
    // Credits show as negative amounts that offset the cost. Never let them exceed the cost itself.
    const covered = Math.min(cost, Math.max(0, -credit) + Math.max(0, third));
    const newC = c.num(r, "New customers acquired");
    const oldC = c.num(r, "Existing customers acquired");
    if (!cost && !c.num(r, "Orders") && !c.num(r, "Impressions")) continue;
    campaigns.push({
      platform: "DoorDash", storeId: c.str(r, "Store ID"), storeName: c.str(r, "Store name"), date,
      campaignId, campaignName: c.str(r, "Campaign name") || "Unnamed campaign",
      kind: kind === "promo" ? "promo" : "ads",
      promoType: kind === "promo" ? clean(c.str(r, "Type of promotion")) || (/loyalty/i.test(c.str(r, "Campaign name")) ? "Loyalty" : "Promotion") : "Sponsored listing",
      selfServe: /true/i.test(c.str(r, "Is self serve campaign")),
      impressions: c.num(r, "Impressions"), clicks: c.num(r, "Clicks"),
      orders: c.num(r, "Orders"), sales: c.num(r, "Sales"),
      cost, covered, platformFunded: kind === "promo" ? c.num(r, "Customer discounts from marketing | (Funded by DoorDash)") : 0,
      newCustomers: newC, existingCustomers: oldC,
    });
  }
  return { campaigns };
}

function ueAds(rows, headers) {
  const c = columns(headers);
  const campaigns = [];
  for (const r of rows) {
    const storeId = c.str(r, "Location UUID");
    const date = isoDate(c.str(r, "Start date"));
    if (!storeId || !date) continue;
    const cost = c.num(r, "Ad spend");
    const sales = c.num(r, "Ad Sales (View Attributed)");
    const impressions = c.num(r, "Ad Impressions");
    if (!cost && !sales && !impressions) continue;
    campaigns.push({
      platform: "Uber Eats", storeId, storeName: c.str(r, "Location name"), date,
      campaignId: "ue-ads", campaignName: "Uber Eats ads", kind: "ads", promoType: "Ads", selfServe: true,
      impressions, clicks: c.num(r, "Ad Clicks"),
      orders: c.num(r, "Ad Orders (View Attributed)"), sales,
      cost, covered: 0, platformFunded: 0, newCustomers: null, existingCustomers: null,
    });
  }
  return { campaigns };
}

// ---------- DoorDash Operations (View data by: Order) ----------

function ddOpsWait(rows, headers) {
  const c = columns(headers);
  const opsWait = [];
  for (const r of rows) {
    const orderId = c.str(r, "DD Order ID");
    const date = isoDate(c.str(r, "Order Delivered Date"));
    if (!orderId || !date) continue;
    const pick = c.str(r, "Order Pick Up Time") || c.str(r, "Dasher Arrival Time");
    opsWait.push({
      platform: "DoorDash", storeId: c.str(r, "Store ID"), storeName: c.str(r, "Store Name"), date, orderId,
      hour: hourOf(pick) ?? hourOf(c.str(r, "Order Delivered Time")), pickDate: isoDate(pick) || date,
      wait: c.num(r, "Avoidable Wait Time"), deliveryTime: c.num(r, "Total Delivery Time"), subtotal: c.num(r, "Order Subtotal"),
    });
  }
  return { opsWait };
}

function ddOpsCancel(rows, headers) {
  const c = columns(headers);
  const opsCancel = [];
  for (const r of rows) {
    const orderId = c.str(r, "DD Order ID");
    const date = isoDate(c.str(r, "Order Placed Date"));
    if (!orderId || !date) continue;
    opsCancel.push({
      platform: "DoorDash", storeId: c.str(r, "Store ID"), storeName: c.str(r, "Store Name"), date, orderId,
      hour: hourOf(c.str(r, "Order Placed Time")),
      category: clean(c.str(r, "Cancellation Category - Short")) || "Not given",
      reason: clean(c.str(r, "Cancellation Category - Description")) || clean(c.str(r, "Non-payment reason")) || "Not given",
      paid: /true/i.test(c.str(r, "Paid")), minutesToCancel: c.num(r, "Minutes to Cancel"),
      subtotal: c.num(r, "Order Subtotal"), net: c.num(r, "Net Payout"),
    });
  }
  return { opsCancel };
}

function ddOpsMissing(rows, headers) {
  const c = columns(headers);
  const opsMissing = [];
  for (const r of rows) {
    const orderId = c.str(r, "DD Order ID");
    const date = isoDate(c.str(r, "Order Delivered Date"));
    if (!orderId || !date) continue;
    opsMissing.push({
      platform: "DoorDash", storeId: c.str(r, "Store ID"), storeName: c.str(r, "Store Name"), date, orderId,
      category: clean(c.str(r, "Error Category")) || "Other", item: clean(c.str(r, "Item Name")) || "Unknown item",
      qty: c.num(r, "Quantity") || 1, charge: c.num(r, "Error Charge"), comment: clean(c.str(r, "Customer Comment")),
    });
  }
  return { opsMissing };
}

// ---------- Item-level reports ----------

function ddProductMix(rows, headers) {
  const c = columns(headers);
  const items = [];
  for (const r of rows) {
    const item = c.str(r, "Item name");
    if (!item) continue;
    items.push({
      platform: "DoorDash", storeId: c.str(r, "Store ID"), storeName: c.str(r, "Store name"),
      date: isoDate(c.str(r, "End date")), from: isoDate(c.str(r, "Start date")), to: isoDate(c.str(r, "End date")),
      item, channel: c.str(r, "Channel"), popular: c.str(r, "Popular item") === "1",
      sales: c.num(r, "Gross sales"), discounts: c.num(r, "Discounts"), sold: c.num(r, "Total sold"),
      errors: c.num(r, "Total item errors"), errorCharges: c.num(r, "Total error charges"),
    });
  }
  return { items };
}

function ueItemRatings(rows, headers) {
  const c = columns(headers);
  const itemRatings = [];
  for (const r of rows) {
    const storeId = c.str(r, "Store UUID");
    const item = c.str(r, "Item Name");
    const date = isoDate(c.str(r, "Rating Date")) || isoDate(c.str(r, "Date Ordered"));
    if (!storeId || !item || !date) continue;
    const v = c.str(r, "Rating Value");
    if (v !== "0" && v !== "1") continue;
    itemRatings.push({
      platform: "Uber Eats", storeId, storeName: c.str(r, "Store"), date, orderId: c.str(r, "Order ID").toUpperCase(),
      item, liked: v === "1", comment: clean(c.str(r, "Comment")),
      tags: c.str(r, "Rating Tags").split(",").map((t) => t.trim()).filter(Boolean),
    });
  }
  return { itemRatings };
}

const ISSUE_LABEL = (t) => String(t || "").replace(/[<>]/g, "").toLowerCase().replace(/_/g, " ").replace(/^./, (x) => x.toUpperCase());

function ueItemErrors(rows, headers) {
  const c = columns(headers);
  const itemErrors = [];
  for (const r of rows) {
    const storeId = c.str(r, "Store UUID");
    const item = c.str(r, "Item Name");
    const date = isoDate(c.str(r, "Time Customer Ordered"));
    if (!storeId || !item || !date) continue;
    itemErrors.push({
      platform: "Uber Eats", storeId, storeName: c.str(r, "Store"), date, orderId: c.str(r, "Order ID").toUpperCase(),
      item, issue: ISSUE_LABEL(c.str(r, "Item Issue") || c.str(r, "Order Issue")) || "Other",
      qty: c.num(r, "Item Quantity Refunded") || 1, price: c.num(r, "Incorrect Item Price"),
    });
  }
  return { itemErrors };
}

// ---------- Uber Eats uptime ----------

// "0 00:02:40.000" or "03:39:42" -> minutes
function durationMinutes(v) {
  const t = String(v || "").trim();
  const m = t.match(/^(?:(\d+)\s+)?(\d{1,3}):(\d{2})(?::(\d{2}))?/);
  if (!m) return 0;
  return Number(m[1] || 0) * 1440 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4] || 0) / 60;
}

function ueDowntime(rows, headers) {
  const c = columns(headers);
  const uptime = [];
  for (const r of rows) {
    const storeId = c.str(r, "Store UUID");
    const at = c.str(r, "Restaurant Opened At");
    const date = isoDate(c.str(r, "Date")) || isoDate(at);
    if (!storeId || !date) continue;
    const scheduled = c.num(r, "Menu Available");
    if (!scheduled) continue;
    uptime.push({ platform: "Uber Eats", storeId, storeName: c.str(r, "Store"), date, hour: hourOf(at), scheduled, online: c.num(r, "Restaurant Online"), offline: c.num(r, "Restaurant Offline") });
  }
  return { uptime };
}

function ueAvailability(rows, headers, kind) {
  const c = columns(headers);
  const outages = [];
  for (const r of rows) {
    const storeName = c.str(r, "Store");
    const start = kind === "pause" ? c.str(r, "Pause Start") : c.str(r, "Start Time (Local)");
    const date = isoDate(start);
    if (!storeName || !date) continue;
    outages.push({
      platform: "Uber Eats", storeId: "", storeName, date, start, hour: hourOf(start),
      minutes: durationMinutes(kind === "pause" ? c.str(r, "Pause Duration") : c.str(r, "Duration")),
      reason: (kind === "pause" ? c.str(r, "Reason For Pausing") : c.str(r, "Event Summary")).replace(/\.$/, "") || "Not given",
      recovery: kind === "pause" ? "" : c.str(r, "Recovery"),
    });
  }
  return { outages };
}

function ddOpsDaily(rows, headers) {
  const c = columns(headers);
  const opsDaily = [];
  for (const r of rows) {
    const storeId = c.str(r, "Store ID");
    const date = isoDate(c.str(r, "Start Date"));
    if (!storeId || !date) continue;
    opsDaily.push({
      platform: "DoorDash", storeId, storeName: c.str(r, "Store Name"), date, to: isoDate(c.str(r, "End Date")) || date,
      orders: c.num(r, "Total Orders Including Cancelled Orders"), delivered: c.num(r, "Total Delivered or Picked Up Orders"),
      missingOrders: c.num(r, "Total Missing or Incorrect Orders"), errorCharges: c.num(r, "Total Error Charges"),
      cancelled: c.num(r, "Total Cancelled Orders"), avoidableCancels: c.num(r, "Total Avoidable Cancellations"),
      avoidableWait: c.num(r, "Average Avoidable Dasher Wait"), dasherWait: c.num(r, "Average Dasher Wait"), deliveryTime: c.num(r, "Average Delivery Time (ASAP)"),
      uptime: c.has("Uptime %") ? c.num(r, "Uptime %") : null, downtimeMin: c.num(r, "Total Downtime in Minutes"),
      ratings: c.num(r, "Total Number of Ratings Received"), avgRating: c.num(r, "Average Rating"),
      oneStar: c.num(r, "Total 1 Star Ratings"), fiveStar: c.num(r, "Total 5 Star Ratings"),
    });
  }
  return { opsDaily };
}

// DoorDash Customers (Online Ordering). The file has names, emails and phone numbers; only an anonymous key is kept.
function ddCustomers(rows, headers) {
  const c = columns(headers);
  const customers = [];
  for (const r of rows) {
    const orderId = c.str(r, "Order ID");
    const date = isoDate(c.str(r, "Date"));
    if (!orderId || !date) continue;
    const raw = (clean(c.str(r, "Email")) || clean(c.str(r, "Phone number")) || `${c.str(r, "First name")}|${c.str(r, "Last name")}`).toLowerCase();
    let hsh = 0;
    for (let i = 0; i < raw.length; i += 1) hsh = (hsh * 31 + raw.charCodeAt(i)) | 0;
    customers.push({
      platform: "DoorDash", storeId: c.str(r, "Store ID"), storeName: c.str(r, "Store name"), date, hour: hourOf(c.str(r, "Time")), orderId,
      who: `c${hsh >>> 0}`, mode: fulfillmentFrom(c.str(r, "Order type")) || c.str(r, "Order type").toLowerCase() || null,
      status: c.str(r, "Order status").toLowerCase(), type: c.str(r, "Customer type").toLowerCase(),
    });
  }
  return { customers };
}

// ---------- Report catalog ----------
// Order matters: more specific fingerprints first.
export const REPORTS = [
  {
    id: "dd_fin_detailed", platform: "DoorDash", label: "Financials · Transactions breakdown", level: "transaction", role: "money", rank: 1,
    detect: (hs) => has(hs, "doordashtransactionid", "nettotal", "subtotal") && hasStart(hs, "customerdiscountsfrommarketing") && hs.includes("timestamputctime"),
    parse: (rows, headers) => ddMoney(rows, headers, "detailed"),
  },
  {
    id: "dd_fin_simplified", platform: "DoorDash", label: "Financials · Transactions overview", level: "transaction", role: "money", rank: 2,
    detect: (hs) => has(hs, "doordashtransactionid", "nettotal", "subtotal", "transactiontype"),
    parse: (rows, headers) => ddMoney(rows, headers, "simplified"),
  },
  {
    id: "dd_fin_errors", platform: "DoorDash", label: "Financials · Error charges and adjustments", level: "transaction", role: "errors", rank: 3,
    detect: (hs) => has(hs, "errorcharges", "adjustments", "doordashorderid") && !hs.includes("nettotal"),
    parse: ddErrorsOnly,
  },
  {
    id: "dd_fin_payouts", platform: "DoorDash", label: "Financials · Payouts", level: "payout", role: "payouts", rank: 4,
    detect: (hs) => has(hs, "payoutdate", "payoutid", "nettotal", "subtotal") && !hs.includes("doordashtransactionid"),
    parse: ddPayouts,
  },
  {
    id: "dd_sales_order", platform: "DoorDash", label: "Sales · by order", level: "order", role: "orders", rank: 1,
    detect: (hs) => has(hs, "orderid", "orderplaceddate", "subtotal") && (hs.includes("customertype") || hs.includes("isdashpass")),
    parse: ddSalesByOrder,
  },
  {
    id: "ue_payment_details", platform: "Uber Eats", label: "Payment details", level: "order", role: "money", rank: 1,
    detect: (hs) => has(hs, "orderid", "storeuuid") && hasStart(hs, "salesexcltax") && hasStart(hs, "totalpayout"),
    parse: uePaymentDetails,
  },
  {
    id: "ue_payout_summary", platform: "Uber Eats", label: "Payout summary", level: "payout", role: "payouts", rank: 4,
    detect: (hs) => hs.includes("ordercount") && hasStart(hs, "salesexcltax") && hasStart(hs, "totalpayout"),
    parse: uePayoutSummary,
  },
  {
    id: "ue_order_history", platform: "Uber Eats", label: "Order history", level: "order", role: "orders", rank: 1,
    detect: (hs) => has(hs, "orderid", "ticketsize", "timecustomerordered") && hs.includes("timetoaccept"),
    parse: ueOrderHistory,
  },
  {
    id: "ue_orders_errors", platform: "Uber Eats", label: "Orders with errors", level: "order", role: "errors", rank: 1,
    detect: (hs) => has(hs, "orderid", "orderissue", "customerrefunded"),
    parse: ueOrdersWithErrors,
  },
  {
    id: "ue_reviews", platform: "Uber Eats", label: "Customer and delivery reviews", level: "order", role: "reviews", rank: 1,
    detect: (hs) => has(hs, "ratingtype", "ratingvalue"),
    parse: ueReviews,
  },
  {
    id: "dd_mkt_sponsored", platform: "DoorDash", label: "Marketing · Sponsored listings", level: "campaign", role: "campaigns", rank: 1,
    detect: (hs) => has(hs, "campaignid", "campaignname", "impressions", "clicks", "roas") && hasStart(hs, "marketingfees") && !hs.includes("typeofpromotion"),
    parse: (rows, headers) => ddMarketing(rows, headers, "ads"),
  },
  {
    id: "dd_mkt_promo", platform: "DoorDash", label: "Marketing · Promotions", level: "campaign", role: "campaigns", rank: 1,
    detect: (hs) => has(hs, "campaignid", "typeofpromotion", "roas") && hasStart(hs, "customerdiscountsfrommarketing"),
    parse: (rows, headers) => ddMarketing(rows, headers, "promo"),
  },
  {
    id: "ue_ads", platform: "Uber Eats", label: "Ad performance", level: "campaign", role: "campaigns", rank: 1,
    detect: (hs) => has(hs, "locationuuid", "adspend") && hasStart(hs, "adsalesviewattributed"),
    parse: ueAds,
  },
  {
    id: "dd_ops_wait", platform: "DoorDash", label: "Operations · Avoidable dasher wait", level: "order", role: "ops", rank: 1,
    detect: (hs) => has(hs, "ddorderid", "avoidablewaittime", "dasherarrivaltime"),
    parse: ddOpsWait,
  },
  {
    id: "dd_ops_cancel", platform: "DoorDash", label: "Operations · Cancelled orders", level: "order", role: "ops", rank: 1,
    detect: (hs) => has(hs, "ddorderid", "cancellationcategoryshort"),
    parse: ddOpsCancel,
  },
  {
    id: "dd_ops_missing", platform: "DoorDash", label: "Operations · Missing and incorrect items", level: "order", role: "ops", rank: 1,
    detect: (hs) => has(hs, "ddorderid", "errorcategory", "itemname", "errorcharge"),
    parse: ddOpsMissing,
  },
  {
    id: "dd_ops_daily", platform: "DoorDash", label: "Operations · by store over time", level: "day", role: "ops", rank: 2,
    detect: (hs) => has(hs, "granularity", "storeid", "totalmissingorincorrectorders", "uptime"),
    parse: ddOpsDaily,
  },
  {
    id: "dd_customers", platform: "DoorDash", label: "Customers · Online Ordering", level: "order", role: "customers", rank: 1,
    detect: (hs) => has(hs, "orderid", "storeid", "ordertype", "customertype") && (hs.includes("email") || hs.includes("phonenumber")),
    parse: ddCustomers,
  },
  {
    id: "dd_product_mix", platform: "DoorDash", label: "Product mix", level: "item", role: "items", rank: 1,
    detect: (hs) => has(hs, "itemname", "grosssales", "totalsold", "totalitemerrors"),
    parse: ddProductMix,
  },
  {
    id: "ue_item_ratings", platform: "Uber Eats", label: "Menu item ratings", level: "item", role: "items", rank: 1,
    detect: (hs) => has(hs, "itemname", "ratingvalue", "storeuuid") && !hs.includes("ratingtype"),
    parse: ueItemRatings,
  },
  {
    id: "ue_item_errors", platform: "Uber Eats", label: "Items with errors", level: "item", role: "items", rank: 1,
    detect: (hs) => has(hs, "itemname", "itemissue", "storeuuid"),
    parse: ueItemErrors,
  },
  {
    id: "ue_downtime", platform: "Uber Eats", label: "Downtime", level: "hour", role: "uptime", rank: 1,
    detect: (hs) => has(hs, "storeuuid", "menuavailable", "restaurantonline", "restaurantoffline"),
    parse: ueDowntime,
  },
  {
    id: "ue_availability", platform: "Uber Eats", label: "Store availability", level: "event", role: "uptime", rank: 1,
    detect: (hs) => has(hs, "store", "starttimelocal", "duration", "eventsummary"),
    parse: (rows, headers) => ueAvailability(rows, headers, "availability"),
  },
  {
    id: "ue_pause", platform: "Uber Eats", label: "Pause", level: "event", role: "uptime", rank: 2,
    detect: (hs) => has(hs, "store", "pausestart", "pauseduration"),
    parse: (rows, headers) => ueAvailability(rows, headers, "pause"),
  },
  {
    id: "gh_orders", platform: "Grubhub", label: "Order details", level: "order", role: "money", rank: 1,
    detect: (hs) => has(hs, "ordernumber", "ordersubtotal", "ordermerchanttotal"),
    parse: ghOrders,
  },
];

// Known exports we recognize but can't analyze yet, with what to download instead.
const KNOWN_UNSUPPORTED = [
  { platform: "DoorDash", label: "Operations · combined view", detect: (hs) => (hs.includes("granularity") || hs.includes("itemmissingincorrect")) && !hs.includes("storeid"),
    hint: "This file combines every store. The same Operations zip has a by-store file, or create the report with View data by: Order." },
  { platform: "DoorDash", label: "Sales · by time or by store", detect: (hs) => hs.includes("totalorders") && hasStart(hs, "subtotal") && !hs.includes("orderid"),
    hint: "This is a summary view. In DoorDash Reports, create a Sales report and choose View data by: Order." },
  { platform: "Uber Eats", label: "Aggregated report", detect: (hs) => hasStart(hs, "salesexcltax") && !hs.includes("orderid") && !hs.includes("ordercount"),
    hint: "This file is summarized. Re-run it in Uber Eats Manager with Data aggregation set to No aggregation." },
];

export function detectReport(rows) {
  // Uber Eats payment details put a row of long descriptions above the real header, so look at the first few rows.
  for (let i = 0; i < Math.min(rows.length, 4); i += 1) {
    const hs = rows[i].map(normHeader);
    const def = REPORTS.find((d) => d.detect(hs));
    if (def) return { def, headerIndex: i };
  }
  for (let i = 0; i < Math.min(rows.length, 4); i += 1) {
    const hs = rows[i].map(normHeader);
    const u = KNOWN_UNSUPPORTED.find((d) => d.detect(hs));
    if (u) return { unsupported: u, headerIndex: i };
  }
  return null;
}

export function readReport(rows, fileName) {
  const found = detectReport(rows);
  if (!found) return { fileName, status: "unknown" };
  if (found.unsupported) return { fileName, status: "unsupported", platform: found.unsupported.platform, label: found.unsupported.label, hint: found.unsupported.hint };
  const { def, headerIndex } = found;
  const headers = rows[headerIndex];
  const body = rows.slice(headerIndex + 1).filter((r) => r.length >= Math.min(3, headers.length));
  const data = def.parse(body, headers);
  const records = [...(data.money || []), ...(data.orders || []), ...(data.errors || []), ...(data.reviews || []), ...(data.payouts || []), ...(data.campaigns || []),
    ...(data.opsWait || []), ...(data.opsCancel || []), ...(data.opsMissing || []), ...(data.items || []), ...(data.itemRatings || []),
    ...(data.itemErrors || []), ...(data.uptime || []), ...(data.outages || []), ...(data.opsDaily || []), ...(data.customers || [])];
  const dates = records.flatMap((r) => [r.date, r.from, r.to]).filter(Boolean).sort();
  const stores = new Map();
  for (const r of records) if (r.storeId || r.storeName) stores.set(r.storeId || r.storeName, r.storeName || r.storeId);
  return {
    fileName, status: "ok", reportId: def.id, platform: def.platform, label: def.label, level: def.level, role: def.role, rank: def.rank,
    rows: body.length, from: dates[0] || null, to: dates[dates.length - 1] || null, stores: [...stores.entries()].map(([id, name]) => ({ id, name })),
    data,
  };
}
