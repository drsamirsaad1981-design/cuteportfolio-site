import fs from "node:fs";
import path from "node:path";
import * as C from "../samsam-core.js";
import { ecbRates, xaDay, xaValues } from "./spot-sources.mjs";
import { dxyPlace } from "./pillars.mjs";
const DAY = 864e5, FAST = !!process.env.MACRO_FAST;
const BV = process.env.BV_API || "https://bitview.space";
const BV0 = Math.floor(Date.parse("2009-01-01T00:00:00Z") / 864e5);
const BG = process.env.BG_API || "https://api.bitget.com/api/v2/mix/market";
const GT = process.env.GATE_API || "https://api.gateio.ws/api/v4/futures/usdt";
const HL = process.env.HL_INFO || "https://api.hyperliquid.xyz/info";
const RELAY = process.env.BN_RELAY || "https://me-central1-samsam-portfolio.cloudfunctions.net/binanceRelay";
const log = (...a) => console.log("[macro]", ...a);
const sleep = (ms) => new Promise((z) => setTimeout(z, FAST ? 5 : ms));
const dn = (iso2) => Math.floor(Date.parse(String(iso2).slice(0, 10) + "T00:00:00Z") / DAY), iso = (d) => new Date(d * DAY).toISOString().slice(0, 10);
const r4 = (v) => +(+v).toFixed(4), r6 = (v) => +(+v).toPrecision(6);
const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch (_) {
    return null;
  }
};
async function get(url, { post = null, tries = 2 } = {}) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { method: post ? "POST" : "GET", body: post ? JSON.stringify(post) : void 0, headers: { "user-agent": "Mozilla/5.0 (cute-portfolio macro)", accept: "application/json", ...post ? { "content-type": "application/json" } : {} }, signal: AbortSignal.timeout(3e4) });
      if (r.ok) return await r.json();
      if (r.status !== 429 && r.status < 500) return null;
    } catch (_) {
    }
    if (i + 1 < tries) await sleep(2e3 * (i + 1));
  }
  return null;
}
const MVRV_FROM = "2011-01-01";
const HALVINGS = ["2012-11-28", "2016-07-09", "2020-05-11", "2024-04-20"].map(dn);
const HIST_FROM = "2012-01-01";
function cyclesOf(ds, get2) {
  const peaks = [], lows = [];
  for (let c = 0; c <= HALVINGS.length; c++) {
    const a = c ? HALVINGS[c - 1] : -Infinity, b = c < HALVINGS.length ? HALVINGS[c] : Infinity, in_ = ds.filter((d) => d >= a && d < b);
    if (!in_.length) continue;
    const hi = in_.reduce((x, y) => get2(y) > get2(x) ? y : x), lo = in_.reduce((x, y) => get2(y) < get2(x) ? y : x);
    peaks.push([+iso(hi).slice(0, 4), r4(get2(hi)), iso(hi)]);
    lows.push([+iso(lo).slice(0, 4), r4(get2(lo)), iso(lo)]);
  }
  return { peaks, lows };
}
function histOver(ds, get2, now) {
  const hs = ds.filter((d) => d >= dn(HIST_FROM)), hlo = hs.length ? hs.reduce((x, y) => get2(y) < get2(x) ? y : x) : null, hhi = hs.length ? hs.reduce((x, y) => get2(y) > get2(x) ? y : x) : null;
  return hs.length > 365 ? { from: HIST_FROM, days: hs.length, under: +(hs.filter((d) => get2(d) < now).length / hs.length * 100).toFixed(1), lo: [r4(get2(hlo)), iso(hlo)], hi: [r4(get2(hhi)), iso(hhi)] } : null;
}
function mvrvSummary(days, { price = null, via = null, nowMs = Date.now() } = {}) {
  const ds = [...days.keys()].filter((d) => d >= dn(MVRV_FROM) && days.get(d) > 0).sort((a, b) => a - b);
  if (ds.length < 30) return null;
  const get2 = (d) => days.get(d), last = ds[ds.length - 1], now = days.get(last), back = (n) => {
    for (let d = last - n; d > last - n - 4; d--) if (days.get(d) > 0) return r4(days.get(d));
    return null;
  };
  const { peaks, lows } = cyclesOf(ds, get2);
  const lastAt = (f) => {
    for (let i = ds.length - 1; i >= 0; i--) if (f(days.get(ds[i]))) return iso(ds[i]);
    return null;
  };
  const hist = histOver(ds, get2, now);
  return { v: 1, ...hist ? { hist } : {}, day: iso(last), now: r4(now), price: price > 0 ? Math.round(price) : null, realized: price > 0 ? Math.round(price / now) : null, wk: back(7), mo: back(30), peaks, lows, over35: lastAt((v) => v >= 3.5), over3: lastAt((v) => v >= 3), under1: lastAt((v) => v < 1), src: "Bitview", ...via ? { via } : {}, at: new Date(nowMs).toISOString() };
}
const LINE_N = 180;
function thin(days, ds) {
  const v = (d) => days.get(d), last = ds[ds.length - 1], every = (ds.length - 2) / (LINE_N - 2), keep = new Set([ds[0], last, ds.reduce((x, y) => v(y) > v(x) ? y : x), ds.reduce((x, y) => v(y) < v(x) ? y : x)]);
  const part = (k) => ds.slice(1 + Math.floor(k * every), 1 + Math.floor((k + 1) * every)).filter((d) => d !== last);
  for (let k = 0, a = ds[0]; k < LINE_N - 2; k++) {
    const next = part(k + 1), nx = next.length ? next : [last], mx = nx.reduce((s, d) => s + d, 0) / nx.length, my = nx.reduce((s, d) => s + v(d), 0) / nx.length;
    let best = null, area = -1;
    for (const d of part(k)) {
      const s = Math.abs((a - mx) * (v(d) - v(a)) - (a - d) * (my - v(a)));
      if (s > area) {
        area = s;
        best = d;
      }
    }
    if (best != null) {
      keep.add(best);
      a = best;
    }
  }
  return [...keep].sort((a, b) => a - b);
}
function mvrvLine(days) {
  const from = dn(HIST_FROM), ds = [...days.keys()].filter((d) => d >= from && days.get(d) > 0).sort((a, b) => a - b);
  if (ds.length < 366) return null;
  return { v: 1, start: HIST_FROM, to: iso(ds[ds.length - 1]), src: "Bitview (Bitcoin Research Kit) · series mvrv/day1 · CC BY 4.0", p: thin(days, ds).map((d) => [d - from, r4(days.get(d))]) };
}
function fundLine(h) {
  if (!h || !Array.isArray(h.p) || !Array.isArray(h.k) || h.k.length !== h.p.length || !/^\d{4}-\d\d-\d\d$/.test(h.start || "") || h.k.some((k) => k !== "H" && k !== "")) return null;
  const from = dn(h.start), days = new Map();
  h.p.forEach((v, i) => {
    if (h.k[i] === "H" && typeof v === "number" && isFinite(v)) days.set(from + i, v);
  });
  const ds = [...days.keys()].sort((a, b) => a - b);
  if (ds.length < 366) return null;
  return { v: 1, start: iso(ds[0]), to: iso(ds[ds.length - 1]), src: "Hyperliquid · BTC funding, a day's mean, % per 8 hours", p: thin(days, ds).map((d) => [d - ds[0], +days.get(d).toFixed(5)]) };
}
const ZCHECK_MAX = 0.05;
const zOk = (v) => v != null && v !== "" && isFinite(+v) && Math.abs(+v) < 1e3;
function mvrvZSummary(days, { nowMs = Date.now() } = {}) {
  const ds = [...days.keys()].filter((d) => d >= dn(MVRV_FROM) && zOk(days.get(d))).sort((a, b) => a - b);
  if (ds.length < 30) return null;
  const get2 = (d) => days.get(d), last = ds[ds.length - 1], now = days.get(last), back = (n) => {
    for (let d = last - n; d > last - n - 4; d--) if (zOk(days.get(d))) return r4(days.get(d));
    return null;
  };
  const { peaks, lows } = cyclesOf(ds, get2), hist = histOver(ds, get2, now);
  return { v: 1, ...hist ? { hist } : {}, day: iso(last), now: r4(now), wk: back(7), mo: back(30), peaks, lows, src: "Bitview", at: new Date(nowMs).toISOString() };
}
function zFromCaps(mc, rc, day) {
  const ds = [...mc.keys()].filter((d) => d <= day && rc.has(d) && mc.get(d) > 0).sort((a, b) => a - b);
  let n = 0, mean2 = 0, m2 = 0;
  for (const d of ds) {
    const x = mc.get(d);
    n++;
    const dl = x - mean2;
    mean2 += dl / n;
    m2 += dl * (x - mean2);
  }
  if (!ds.length || ds[ds.length - 1] !== day || n <= 365) return null;
  const sd = Math.sqrt(m2 / n);
  return sd > 0 ? (mc.get(day) - rc.get(day)) / sd : null;
}
async function bitview(fromDay) {
  const st = Math.max(0, fromDay - BV0), m = await get(`${BV}/api/series/mvrv/day1?start=${st}`);
  if (!m || !Array.isArray(m.data)) return null;
  const days = new Map(), px = new Map(), m0 = BV0 + (+m.start || 0);
  m.data.forEach((v, i) => {
    if (+v > 0 && +v < 1e3) days.set(m0 + i, +v);
  });
  const p = await get(`${BV}/api/series/price/day1?start=${st}`);
  if (p && Array.isArray(p.data)) {
    const p0 = BV0 + (+p.start || 0);
    p.data.forEach((v, i) => {
      const c = typeof v === "number" ? v : Array.isArray(v) ? v[3] : v && (v.close ?? v.c);
      if (+c > 0) px.set(p0 + i, +c);
    });
  }
  return { days, px };
}
async function bvSeries(name, fromDay, ok = zOk) {
  const st = Math.max(0, fromDay - BV0), j = await get(`${BV}/api/series/${name}/day1?start=${st}`);
  if (!j || !Array.isArray(j.data)) return null;
  const m = new Map(), d0 = BV0 + (+j.start || 0);
  j.data.forEach((v, i) => {
    if (ok(v)) m.set(d0 + i, +v);
  });
  return m;
}
function keptZ(kept, from) {
  const days = new Map();
  if (kept && kept.v === 1 && kept.start === MVRV_FROM && Array.isArray(kept.z)) kept.z.forEach((v, i) => {
    if (zOk(v)) days.set(from + i, +v);
  });
  return days;
}
const Z_REASK = 3, Z_BUDGET_MS = 45e3;
async function zPart(kept0, from, want, deadline = Infinity) {
  const days = new Map(kept0);
  let zm = days.size ? Math.max(...days.keys()) : null;
  const a = await bvSeries("mvrv_z", zm == null ? from : zm - (Z_REASK - 1));
  if (!a) {
    log("mvrv z: Bitview did not answer");
    return { days, zm, changed: false };
  }
  const got = [...a.keys()].filter((d) => d >= from && d <= want), top = got.length ? Math.max(...got) : null;
  let n = 0, rev = 0;
  for (const d of got) {
    const v = a.get(d);
    if (d === top && v === 0) {
      log("mvrv z: newest day", iso(d), "is an exact 0 — not computed yet, asked again next run");
      continue;
    }
    if (!days.has(d)) {
      days.set(d, v);
      n++;
    } else if (r4(days.get(d)) !== r4(v)) {
      log("mvrv z: Bitview revised", iso(d), r4(days.get(d)), "→", r4(v));
      days.set(d, v);
      rev++;
    }
  }
  if (!n && !rev) {
    log("mvrv z: Bitview has no new day yet (last", zm == null ? "—" : iso(zm), ")");
    return { days, zm, changed: false };
  }
  const was = zm;
  zm = Math.max(...days.keys());
  log("mvrv z: Bitview", n, "new day(s),", rev, "revised → to", iso(zm), "·", r4(days.get(zm)));
  if (zm !== was) {
    if (Date.now() < deadline) await zCheck(zm, days.get(zm), deadline);
    else log("mvrv z: check skipped — out of time");
  }
  return { days, zm, changed: true };
}
async function zCheck(day, theirs, deadline = Infinity) {
  const cap = (v) => v != null && v !== "" && +v > 0 && isFinite(+v), mc = await bvSeries("market_cap", 0, cap), rc = mc && Date.now() < deadline ? await bvSeries("realized_cap", 0, cap) : null, ours = mc && rc ? zFromCaps(mc, rc, day) : null;
  if (ours == null) {
    log("mvrv z: check — no own value for", iso(day), "(market_cap / realized_cap missing)");
    return null;
  }
  const gap = Math.abs(ours - theirs);
  if (gap > ZCHECK_MAX) {
    log("⚠️ WARNING mvrv z: Bitview", r4(theirs), "but our own computation", r4(ours), "on", iso(day), "— a gap of", r4(gap));
    console.log(`::warning::MVRV Z-Score: Bitview ${r4(theirs)} against our own ${r4(ours)} on ${iso(day)}`);
  } else log("mvrv z: check — our own", r4(ours), "(a gap of", r4(gap) + ")");
  return { ours, gap };
}
async function mvrvPart(OUT, old, nowMs) {
  const F = path.join(OUT, "mvrv.json"), kept = readJson(F), from = dn(MVRV_FROM), want = Math.floor(nowMs / DAY) - 1, days = new Map();
  if (kept && kept.v === 1 && kept.start === MVRV_FROM && Array.isArray(kept.p) && /^Bitview/.test(kept.src || "")) kept.p.forEach((v, i) => {
    if (v > 0) days.set(from + i, +v);
  });
  let cm = days.size ? Math.max(...days.keys()) : null, px = kept && kept.px > 0 ? +kept.px : null, changed = false;
  if (cm == null || cm < want) {
    const a = await bitview(cm == null ? from : cm + 1);
    if (a) {
      let n = 0;
      for (const [d, v] of a.days) if (d >= from && d <= want) {
        days.set(d, v);
        n++;
      }
      if (n) {
        cm = Math.max(...days.keys());
        px = a.px.get(cm) || null;
        changed = true;
        log("mvrv: Bitview", n, "day(s) → to", iso(cm));
      } else log("mvrv: Bitview has no new day yet (last", cm == null ? "—" : iso(cm), ")");
    } else log("mvrv: Bitview did not answer");
  }
  if (cm == null) return old || null;
  const kz = keptZ(kept, from);
  const write = (zd) => {
    const p = [], z = [], zm = zd.size ? Math.max(...zd.keys()) : null;
    for (let d = from; d <= cm; d++) p.push(days.has(d) ? r4(days.get(d)) : null);
    if (zm != null) for (let d = from; d <= zm; d++) z.push(zd.has(d) ? r4(zd.get(d)) : null);
    fs.writeFileSync(F, JSON.stringify({ v: 1, start: MVRV_FROM, src: "Bitview (Bitcoin Research Kit) · series mvrv/day1, mvrv_z/day1", cm: iso(cm), px, p, ...zm != null ? { z } : {} }));
  };
  if (changed) write(kz);
  try {
    const L = mvrvLine(days), LF = path.join(OUT, "mvrvline.json"), txt = L && JSON.stringify(L);
    if (txt && !(fs.existsSync(LF) && fs.readFileSync(LF, "utf8") === txt)) {
      fs.writeFileSync(LF, txt);
      log("mvrv line:", L.p.length, "points to", L.to);
    }
  } catch (e) {
    log("mvrv line: not written —", e && e.message);
  }
  const budget = +process.env.MVRVZ_BUDGET_MS || Z_BUDGET_MS;
  let timer;
  const Z = await Promise.race([zPart(kz, from, want, Date.now() + budget).catch((e) => {
    log("mvrv z: failed —", e && e.message);
    return null;
  }), new Promise((r) => {
    timer = setTimeout(() => r(null), budget);
  })]).finally(() => clearTimeout(timer)) || (log("mvrv z: no answer within its budget (or failed) — the last Z stays"), { days: kz, changed: false });
  if (Z.changed) write(Z.days);
  const zs = Z.changed || !(old && old.z && old.z.hist) ? mvrvZSummary(Z.days, { nowMs }) || old && old.z || null : old.z;
  const withZ = (m) => m && zs ? { ...m, z: zs } : m;
  if (!changed && old && old.day >= iso(cm) && old.hist && old.src === "Bitview" && !old.via) return withZ(old);
  return withZ(mvrvSummary(days, { price: px, nowMs }) || old || null);
}
const DXY_W = Object.freeze({ EUR: 0.576, JPY: 0.136, GBP: 0.119, CAD: 0.091, SEK: 0.042, CHF: 0.036 });
const dxyFormula = (r) => r && Object.keys(DXY_W).every((k) => r[k] > 0) ? 50.14348112 * Object.entries(DXY_W).reduce((a, [k, w]) => a * Math.pow(r[k], w), 1) : null;
function dxyFrom(rows, price, t, src) {
  if (!rows || rows.length < 6 || !(price > 0)) return null;
  const day = Math.floor(t / DAY), done = rows.filter((x) => x[0] < day), prev = done.length ? done[done.length - 1][1] : null, wk = done.length >= 5 ? done[done.length - 5][1] : null;
  const yr = rows.filter((x) => x[0] > day - 366).map((x) => x[1]).concat(price);
  return { v: 1, price: r6(price), prev: prev ? r6(prev) : null, ch24: prev ? +((price / prev - 1) * 100).toFixed(3) : null, ch7: wk ? +((price / wk - 1) * 100).toFixed(3) : null, lo52: rows.length > 200 ? r6(Math.min(...yr)) : null, hi52: rows.length > 200 ? r6(Math.max(...yr)) : null, spark: rows.slice(-22).map((x) => r6(x[1])), at: new Date(t).toISOString(), src };
}
const DXY_DAYS = 403;
const DXY_ECB = "ICE's formula over the ECB's reference rates";
async function dxyPart(old, nowMs = Date.now()) {
  if (old && old.asked && "pl" in old && nowMs - Date.parse(old.asked) < 3 * 36e5) return old;
  const rates = await ecbRates(iso(Math.floor(nowMs / DAY) - DXY_DAYS));
  if (rates) {
    const rows2 = [...rates].map(([d3, r]) => [d3, dxyFormula(r)]).filter((x) => x[1] > 0), last2 = rows2[rows2.length - 1];
    const d2 = last2 && dxyFrom(rows2, last2[1], last2[0] * DAY + 15 * 36e5, DXY_ECB);
    if (d2) {
      d2.pl = dxyPlace(rows2) || null;
      d2.asked = new Date(nowMs).toISOString();
      log("dxy (ECB, " + iso(last2[0]) + ")", d2.price, "day", d2.ch24, "week", d2.ch7);
      return d2;
    }
  }
  log("dxy: the ECB did not answer");
  if (old && old.src === DXY_ECB && nowMs - Date.parse(old.asked || old.at) < 2 * DAY) return old;
  const rows = [];
  for (let i = 9; i >= 0; i--) {
    const v = xaValues(await xaDay(iso(Math.floor(nowMs / DAY) - i)));
    const p = v && dxyFormula(v);
    if (p) rows.push([dn(v.day), p]);
  }
  const u = [...new Map(rows).entries()].sort((a, b) => a[0] - b[0]), last = u[u.length - 1];
  const d = last && dxyFrom(u, last[1], last[0] * DAY + 12 * 36e5, "ICE's formula over exchange-api's daily rates");
  if (!d) return old || null;
  if (old) {
    d.lo52 = old.lo52 != null ? Math.min(old.lo52, d.price) : null;
    d.hi52 = old.hi52 != null ? Math.max(old.hi52, d.price) : null;
  }
  d.pl = null;
  d.asked = new Date(nowMs).toISOString();
  log("dxy (exchange-api)", d.price);
  return d;
}
const mean = (a) => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
const num = (v) => v !== "" && v != null && isFinite(+v) ? +v : NaN;
const m7of = (hist, nowMs) => mean(hist.filter((p) => p[0] > nowMs - 7 * DAY && isFinite(p[1])).map((p) => p[1]));
const VENUES = { Bitget: async (now) => {
  const a = await get(`${BG}/current-fund-rate?symbol=BTCUSDT&productType=usdt-futures`), f = a && a.data && a.data[0];
  if (!f) return null;
  const h = await get(`${BG}/history-fund-rate?symbol=BTCUSDT&productType=usdt-futures&pageSize=100`), o = await get(`${BG}/open-interest?symbol=BTCUSDT&productType=usdt-futures`), tk = await get(`${BG}/ticker?symbol=BTCUSDT&productType=usdt-futures`);
  const px = tk && tk.data && tk.data[0] ? +tk.data[0].lastPr : null, sz = o && o.data && o.data.openInterestList && o.data.openInterestList[0] ? +o.data.openInterestList[0].size : null;
  return { rate: num(f.fundingRate) * 100, oi: px && sz ? px * sz : null, m7: m7of((h && Array.isArray(h.data) ? h.data : []).map((x) => [+x.fundingTime, num(x.fundingRate) * 100]), now) };
}, Gate: async (now) => {
  const a = await get(`${GT}/contracts/BTC_USDT`);
  if (!a || a.funding_rate == null) return null;
  const h = await get(`${GT}/funding_rate?contract=BTC_USDT&limit=100`), k = +a.funding_interval > 0 ? 28800 / +a.funding_interval : 1;
  return { rate: num(a.funding_rate) * 100 * k, oi: +a.position_size * +a.quanto_multiplier * +a.mark_price || null, m7: m7of((Array.isArray(h) ? h : []).map((x) => [+x.t * 1e3, num(x.r) * 100 * k]), now) };
}, Hyperliquid: async (now) => {
  const a = await get(HL, { post: { type: "metaAndAssetCtxs" } }), i = Array.isArray(a) && a[0] && Array.isArray(a[0].universe) ? a[0].universe.findIndex((u) => u.name === "BTC") : -1, c = i >= 0 && a[1] ? a[1][i] : null;
  if (!c) return null;
  const h = await get(HL, { post: { type: "fundingHistory", coin: "BTC", startTime: now - 7 * DAY } });
  return { rate: num(c.funding) * 800, oi: +c.openInterest * +c.markPx || null, m7: m7of((Array.isArray(h) ? h : []).map((x) => [+x.time, num(x.fundingRate) * 800]), now) };
} };
const FAR_VENUES = Object.freeze(["Binance", "Bybit"]);
const FUNDING_VENUES = Object.freeze([...Object.keys(VENUES).map((k) => ({ k, far: false })), ...FAR_VENUES.map((k) => ({ k, far: true }))].map((x) => Object.freeze({ ...x, on: C.FUNDING_OK.includes(x.k) })));
const venuesOn = (list = FUNDING_VENUES) => list.filter((x) => x.on).map((x) => x.k);
async function viaRelay(on) {
  const j = await get(`${RELAY}?pub=btcFunding`, { tries: 1 });
  return j && Array.isArray(j.venues) ? j.venues.filter((x) => x && on.includes(x.k)) : [];
}
const sane = (x) => x && typeof x.rate === "number" && Number.isFinite(x.rate) && Math.abs(x.rate) <= 2;
function fundingMix(rows, nowMs = Date.now(), on = venuesOn()) {
  const v = rows.filter((x) => sane(x) && on.includes(x.k)).map((x) => ({ k: x.k, rate: r4(x.rate), oi: x.oi > 1e6 && x.oi < 1e12 ? Math.round(x.oi) : null, m7: x.m7 != null && isFinite(x.m7) && Math.abs(x.m7) <= 2 ? r4(x.m7) : null }));
  const need = Math.min(3, on.length);
  if (!need) return null;
  const at = new Date(nowMs).toISOString();
  if (on.length === 1) return v.length ? { v: 1, rate: v[0].rate, m7: v[0].m7, oi: v[0].oi, n: 1, venues: [v[0]], missing: [], at } : null;
  const w = v.filter((x) => x.oi);
  if (v.length < need || w.length < need) return null;
  const tot = w.reduce((a, x) => a + x.oi, 0), w7 = w.filter((x) => x.m7 != null), tot7 = w7.reduce((a, x) => a + x.oi, 0);
  return { v: 1, rate: r4(w.reduce((a, x) => a + x.rate * x.oi, 0) / tot), m7: w7.length >= need ? r4(w7.reduce((a, x) => a + x.m7 * x.oi, 0) / tot7) : null, oi: tot, n: w.length, venues: v.sort((a, b) => (b.oi || 0) - (a.oi || 0)), missing: [], at };
}
const keptOk = (old, on) => old && Array.isArray(old.venues) && old.venues.length && old.venues.every((x) => x && on.includes(x.k)) ? old : null;
const fundingKept = (old, list = FUNDING_VENUES) => keptOk(old, venuesOn(list));
async function fundingPart(old, nowMs, list = FUNDING_VENUES) {
  const rows = [], on = venuesOn(list);
  for (const { k, far } of list) {
    if (far || !on.includes(k) || !VENUES[k]) continue;
    let x = null;
    try {
      x = await VENUES[k](nowMs);
    } catch (_) {
    }
    if (sane(x)) rows.push({ k, ...x });
    else log("funding:", k, "did not answer");
  }
  if (list.some((x) => x.far && x.on)) {
    for (const x of await viaRelay(on).catch(() => [])) if (sane(x)) rows.push(x);
  }
  const f = fundingMix(rows, nowMs, on);
  if (!f) {
    log("funding:", rows.length, "of", on.length, "venue(s) answered — kept the last one");
    return keptOk(old, on);
  }
  log("funding", f.rate, "%/8h ·", f.venues.map((x) => x.k + " " + x.rate).join(", "));
  return f;
}
async function main(dir, nowMs = Date.now()) {
  const OUT = path.resolve(dir, "m"), F = path.join(OUT, "macro.json");
  fs.mkdirSync(OUT, { recursive: true });
  const old = readJson(F) || {}, out = { v: 1, updated: new Date(nowMs).toISOString() };
  for (const [k, fn] of [["mvrv", () => mvrvPart(OUT, old.mvrv, nowMs)], ["dxy", () => dxyPart(old.dxy, nowMs)], ["funding", () => fundingPart(old.funding, nowMs)]]) {
    try {
      const v = await fn();
      if (v) out[k] = v;
    } catch (e) {
      log(k + ":", e && e.message);
      if (old[k]) out[k] = old[k];
    }
  }
  try {
    const L = fundLine(readJson(path.join(OUT, "fundhist.json"))), LF = path.join(OUT, "fundline.json"), txt = L && JSON.stringify(L);
    if (txt && !(fs.existsSync(LF) && fs.readFileSync(LF, "utf8") === txt)) {
      fs.writeFileSync(LF, txt);
      log("funding line:", L.p.length, "points to", L.to);
    }
  } catch (e) {
    log("funding line: not written —", e && e.message);
  }
  fs.writeFileSync(F, JSON.stringify(out));
  const m = C.mvrvRead(out.mvrv, nowMs);
  log("written ·", m ? `MVRV ${m.v} (${m.day}${m.via ? ", via " + m.via : ""})` : "no MVRV", "·", out.dxy ? "DXY " + out.dxy.price : "no DXY", "·", out.funding ? "funding " + out.funding.rate : "no funding");
  return out;
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main(process.argv[2] || "out").catch((e) => {
    log("FAILED:", e.message);
    process.exit(1);
  });
}
export {
  DXY_DAYS,
  DXY_W,
  FAR_VENUES,
  FUNDING_VENUES,
  HIST_FROM,
  LINE_N,
  MVRV_FROM,
  ZCHECK_MAX,
  Z_BUDGET_MS,
  Z_REASK,
  dxyFormula,
  dxyFrom,
  dxyPart,
  fundLine,
  fundingKept,
  fundingMix,
  fundingPart,
  main,
  mvrvLine,
  mvrvPart,
  mvrvSummary,
  mvrvZSummary,
  zCheck,
  zFromCaps
};
