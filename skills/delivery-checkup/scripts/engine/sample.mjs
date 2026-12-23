// Made-up reports for a fictional restaurant, built in the same layout the platforms export,
// so "Try a sample" runs through exactly the same reading and analysis as a real upload.

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
const money = (x) => (Math.round(x * 100) / 100).toFixed(2);
const csvLine = (arr) => arr.map((v) => { const t = String(v ?? ""); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; }).join(",");
const pad = (n) => String(n).padStart(2, "0");

const ITEMS = ["Carne Asada Burrito", "Chicken Quesadilla", "Al Pastor Tacos", "Chips & Guac", "Horchata", "Birria Tacos", "Mexican Coke", "Churros"];
const HOUR_WEIGHTS = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 9, 8, 4, 3, 4, 8, 12, 11, 7, 4, 2, 0];
const DOW_WEIGHTS = [1.15, 0.8, 0.85, 0.9, 1.0, 1.3, 1.35];

function pickWeighted(r, weights) {
  const total = weights.reduce((a, b) => a + b, 0);
  let x = r() * total;
  for (let i = 0; i < weights.length; i += 1) { x -= weights[i]; if (x <= 0) return i; }
  return weights.length - 1;
}

function days(start, n) {
  const out = [];
  const [y, m, d] = start.split("-").map(Number);
  for (let i = 0; i < n; i += 1) out.push(new Date(Date.UTC(y, m - 1, d + i)));
  return out;
}

export function sampleFiles() {
  const r = rng(42);
  const dates = days("2026-09-01", 61);

  // Uber Eats payment details (two header rows, like the real export)
  const ueHead = ["Store Name", "External Store ID", "Store UUID", "Order ID", "Workflow ID", "Dining Mode", "Payment Mode", "Order Channel", "Order Status", "Order Date", "Order Accept Time", "Order Completion time ", "Customer Uber-Membership Status", "Currency Code", "Sales (excl. tax)", "Tax on Sales", "Sales (incl. tax)", "Chargeback Amount", "Tax on Chargeback Amount", "Chargeback Amount (incl. tax)", "Price adjustments (excl. tax)", "Tax on Price Adjustments", "Offers on items (incl. tax)", "Tax On Offers on items", "Delivery Offer Redemptions (incl. tax)", "Tax On Delivery Offer Redemptions", "Offer Redemption Fee", "Bag Fee", "Marketing Adjustment", "Total Sales after Adjustments (incl tax)", "Marketplace Fee", "Marketplace fee %", "Tax on Marketplace Fee", "Delivery Network Fee", "Tax on Delivery Network Fee", "Order Processing Fee", "Delivery Fee", "Tax On Delivery Fee", "Tips", "Capital payments", "Container Deposit Fee", "Other payments description", "Other payments", "Marketplace Facilitator Tax Adjustment", "Marketplace Facilitator Tax", "Backup Withholding Tax", "Garnishment", "Total payout ", "Payout Date", "Markup Amount", "Markup Tax", "Retailer Loyalty ID", "Payout reference ID"];
  const ue = [csvLine(ueHead.map((h) => `Description of ${h.trim()}`)), csvLine(ueHead)];
  const ueOrders = [];
  const ueReviews = [csvLine(["Store", "External Store ID", "Store UUID", "Country", "Country Code", "City", "Order ID", "Order UUID", "Date Ordered", "Time Customer Ordered", "Order Completion Time", "Rating Date", "Rating Time", "Rating Type", "Rating Value", "Rating Tags", "Comment", "Fulfillment Type", "Order Channel", "Eats Brand"])];
  const ueErr = [csvLine(["Store", "External Store ID", "Store UUID", "Country", "Country Code", "City", "Order ID", "Workflow UUID", "Order UUID", "Time Customer Ordered", "Time Merchant Accepted", "Order Completion Time", "Time Customer Was Refunded", "Order Issue", "Item Issue Details", "Items with error", "Inaccurate Customizations", "Customer Feedback", "Currency Code", "Ticket Size", "Customer Refunded", "Chargeback Amount", "Refund Not Covered by Merchant", "Fulfillment Type", "Order Channel", "Eats Brand"])];
  const store = "Sample Taqueria (Main St)";
  const uuid = "00000000-sample-uber-0000-000000000001";
  let n = 0;
  for (const dt of dates) {
    const iso = dt.toISOString().slice(0, 10);
    const us = `${dt.getUTCMonth() + 1}/${dt.getUTCDate()}/${String(dt.getUTCFullYear()).slice(2)}`;
    const promoOn = iso >= "2026-09-22"; // BOGO starts three weeks in
    const count = Math.round((promoOn ? 15 : 10) * DOW_WEIGHTS[dt.getUTCDay()] * (0.8 + r() * 0.4));
    for (let k = 0; k < count; k += 1) {
      n += 1;
      const id = `S${(1000 + n).toString(36).toUpperCase()}`;
      const hour = pickWeighted(r, HOUR_WEIGHTS);
      const min = Math.floor(r() * 60);
      const pickup = r() < 0.28;
      const sales = Math.round((18 + r() * 34) * 100) / 100;
      const promo = promoOn && r() < 0.7 ? -Math.round(sales * (0.36 + r() * 0.14) * 100) / 100 : 0;
      const tax = sales * 0.08875;
      const mfRate = pickup ? 0.06 : 0.3;
      const mf = -sales * mfRate;
      const redemption = promo ? -0.99 : 0;
      const chargeback = r() < 0.012 ? -Math.round(sales * 0.35 * 100) / 100 : 0;
      const facilitator = -(tax + promo * 0.08875 + chargeback * 0.08875);
      const payout = sales + tax + chargeback * 1.08875 + promo * 1.08875 + redemption + mf + facilitator;
      const member = r() < 0.55 ? "Uber One member" : "Non-member";
      const row = {};
      ueHead.forEach((h) => { row[h] = "0"; });
      Object.assign(row, {
        "Store Name": store, "External Store ID": "", "Store UUID": uuid, "Order ID": id, "Workflow ID": `wf-${n}`,
        "Dining Mode": pickup ? "Pickup" : "Delivery - Partner Using Uber App", "Payment Mode": "Card", "Order Channel": "UberEats iOS",
        "Order Status": chargeback ? "Refund" : "Completed", "Order Date": us, "Order Accept Time": `${((hour + 11) % 12) + 1}:${pad(min)} ${hour < 12 ? "AM" : "PM"}`,
        "Order Completion time ": `${iso} ${pad(hour)}:${pad(min)}:00`, "Customer Uber-Membership Status": member, "Currency Code": "USD",
        "Sales (excl. tax)": money(sales), "Tax on Sales": money(tax), "Sales (incl. tax)": money(sales + tax),
        "Chargeback Amount": money(chargeback), "Tax on Chargeback Amount": money(chargeback * 0.08875), "Chargeback Amount (incl. tax)": money(chargeback * 1.08875),
        "Offers on items (incl. tax)": money(promo * 1.08875), "Tax On Offers on items": money(promo * 0.08875), "Offer Redemption Fee": money(redemption),
        "Marketplace Fee": money(mf), "Marketplace fee %": String(mfRate * 100), "Marketplace Facilitator Tax": money(facilitator),
        "Other payments description": "", "Other payments": "0", "Total payout ": money(payout), "Payout Date": us, "Payout reference ID": "SAMPLE",
      });
      ue.push(csvLine(ueHead.map((h) => row[h])));
      ueOrders.push({ id, iso, hour, min, sales, pickup });
      if (r() < 0.09) {
        const stars = r() < 0.8 ? 5 : r() < 0.5 ? 4 : r() < 0.5 ? 2 : 1;
        const tags = stars >= 4 ? "restaurant_great_selection, restaurant_reliable_service" : "restaurant_missed_request";
        const comment = stars <= 2 ? (r() < 0.5 ? "Missing my horchata again" : "Food arrived cold") : "";
        ueReviews.push(csvLine([store, "", uuid, "United States", "USA", "Springfield", id, `ou-${n}`, iso, `${iso} ${pad(hour)}:${pad(min)}:00.000`, "", iso, `${iso} ${pad(hour + 1 > 23 ? 23 : hour + 1)}:00:00.000`, "consumer_to_merchant", stars, tags, comment, pickup ? "Pickup" : "Delivery", "iOS", "Uber Eats"]));
      }
      if (chargeback) {
        const item = r() < 0.6 ? "Horchata" : ITEMS[Math.floor(r() * ITEMS.length)];
        ueErr.push(csvLine([store, "", uuid, "United States", "USA", "Springfield", id, `wf-${n}`, `ou-${n}`, `${iso} ${pad(hour)}:${pad(min)}:00.000`, "", "", "", "ISSUE_WITH_ITEMS", "<MISSING_ITEM>", item, "", "", "USD", money(sales), money(-chargeback), money(-chargeback), "0", pickup ? "Pickup" : "Delivery", "iOS", "Uber Eats"]));
      }
    }
    // Weekly ad spend line, like Uber's "Ad Spend" other payment rows
    if (dt.getUTCDay() === 1 && iso >= "2026-09-15") {
      const row = {};
      ueHead.forEach((h) => { row[h] = "0"; });
      Object.assign(row, { "Store Name": store, "Store UUID": uuid, "Order Channel": "UberEats Unknown", "Order Status": "", "Order Date": us, "Other payments description": "Ad Spend", "Other payments": money(-(70 + r() * 30)), "Payout reference ID": "SAMPLE" });
      row["Total payout "] = row["Other payments"];
      ue.push(csvLine(ueHead.map((h) => row[h])));
    }
  }

  // DoorDash transactions breakdown + sales by order
  const ddHead = ["Timestamp UTC time", "Timestamp UTC date", "Timestamp local time", "Timestamp local date", "Order received local time", "Order pickup local time", "Payout time", "Payout date", "Business ID", "Business name", "Store ID", "Store name", "Merchant store ID", "Transaction type", "Delivery UUID", "DoorDash transaction ID", "DoorDash order ID", "Merchant delivery ID", "POS order ID", "Channel", "Description", "Final order status", "Currency", "Subtotal", "Subtotal tax passed to merchant", "Bag fee", "Commission", "Payment processing fee", "Marketing fees | (including any applicable taxes)", "Customer discounts from marketing | (funded by you)", "Customer discounts from marketing | (funded by DoorDash)", "Customer discounts from marketing | (funded by a third-party)", "DoorDash marketing credit", "Third-party contribution", "Error charges", "Adjustments", "Net total"];
  const dd = [csvLine(ddHead)];
  const sales = [csvLine(["Order ID", "Business ID", "Business name", "Store ID", "Store name", "Merchant supplied store ID", "Store address", "Timezone", "Delivery UUID", "Order placed date", "Order placed time", "Pickup timestamp", "Delivery date", "Delivery time", "Channel", "Fulfillment type", "Order protocol", "POS error status", "POS provider", "Is cancelled", "Is DashPass", "Is group order", "Is missing or incorrect", "Error charge", "Customer type", "Customer rating", "Customer emoji rating", "Currency", "Subtotal", "Total item count"])];
  let tx = 5000;
  for (const dt of dates) {
    const iso = dt.toISOString().slice(0, 10);
    const count = Math.round(12 * DOW_WEIGHTS[dt.getUTCDay()] * (0.8 + r() * 0.4));
    for (let k = 0; k < count; k += 1) {
      tx += 1;
      const oid = `SAMP${tx.toString(16).toUpperCase()}`;
      const hour = pickWeighted(r, HOUR_WEIGHTS);
      const min = Math.floor(r() * 60);
      const pickup = r() < 0.18;
      const sub = Math.round((16 + r() * 30) * 100) / 100;
      const promo = r() < 0.35 ? Math.round(sub * 0.25 * 100) / 100 : 0;
      const comm = -sub * (pickup ? 0.06 : 0.25);
      const proc = -(sub * 0.025);
      const mkt = promo ? -1.0 : 0;
      const err = r() < 0.015 ? -Math.round((3 + r() * 9) * 100) / 100 : 0;
      const net = sub + comm + proc + mkt - promo;
      const local = `${iso} ${pad(hour)}:${pad(min)}:00`;
      dd.push(csvLine([local, iso, local, iso, local, local, "", "", "999", "Sample Taqueria", "123456", "Sample Taqueria (Main St)", "123456", "Order", `uuid-${tx}`, `${tx}`, oid, "", "", "Marketplace", "NULL", "Delivered", "USD", money(sub), "0", "0", money(comm), money(proc), money(mkt), money(-promo), "0", "0", "0", "0", "0", "0", money(net)]));
      const isNew = r() < 0.42;
      sales.push(csvLine([oid.toLowerCase(), "999", "Sample Taqueria", "123456", "Sample Taqueria (Main St)", "NULL", "1 Main St", "US/Eastern", `uuid-${tx}`, iso, `${pad(hour)}:${pad(min)}:00`, "", iso, "", "Marketplace", pickup ? "consumer_pickup" : "dasher", "POINT_OF_SALE", "false", "sample", "false", r() < 0.4 ? "true" : "false", "false", err ? "true" : "false", money(-err), isNew ? "new" : "repeat", "NULL", "NULL", "USD", money(sub), 1 + Math.floor(r() * 4)]));
      if (err) {
        tx += 1;
        const item = r() < 0.5 ? "Mexican Coke" : ITEMS[Math.floor(r() * ITEMS.length)];
        dd.push(csvLine([local, iso, local, iso, local, local, "", "", "999", "Sample Taqueria", "123456", "Sample Taqueria (Main St)", "123456", "Error Charge", `uuid-${tx}`, `${tx}`, oid, "", "", "Marketplace", `1 ${item} missing`, "Delivered", "USD", "0", "0", "0", "0", "0", "0", "0", "0", "0", "0", "0", money(err), "0", money(err)]));
      }
    }
  }

  return [
    { name: "sample_ubereats_payment-details.csv", text: ue.join("\n") },
    { name: "sample_ubereats_reviews.csv", text: ueReviews.join("\n") },
    { name: "sample_ubereats_orders-with-errors.csv", text: ueErr.join("\n") },
    { name: "sample_doordash_financials_transactions-breakdown.csv", text: dd.join("\n") },
    { name: "sample_doordash_sales_by-order.csv", text: sales.join("\n") },
  ];
}
