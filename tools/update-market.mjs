import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import * as SP from "./spot-sources.mjs";
import * as CM from "./cmc-market.mjs";
import * as ST from "./cmc-stables.mjs";
import { CG_TOP_N } from "./cg-size.mjs";
import { cgSettle, top500Alive } from "./cg-keep.mjs";
import * as FG from "./cg-fng.mjs";
const OUT = path.resolve(process.argv[2] || "out", "m");
const FILE = path.join(OUT, "market.json");
const HIST = path.join(OUT, "hist.json");
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const DAY = 864e5, PERIOD = 90, DEEP = 460, KEEP_DAYS = DEEP + 2;
const histBudget = Date.now() + (process.env.CG_FAST ? 2e4 : 4 * 6e4);
const BN = process.env.BN_API || "https://data-api.binance.vision/api/v3";
const CMC_PRO = process.env.CMC_PRO || "https://pro-api.coinmarketcap.com";
const CMC_PUB = process.env.CMC_PUB || "https://pro-api.coinmarketcap.com/public-api";
const CMC_KEY = process.env.CMC_API_KEY || "";
const MARKET_SRC = process.env.MARKET_SRC === "cg" ? "cg" : "cmc";
const cmcOk = (j) => j && j.data && (!j.status || +j.status.error_code === 0);
async function cmc(p) {
  if (CMC_KEY) {
    const j2 = await get(CMC_PRO + p, 2, { "X-CMC_PRO_API_KEY": CMC_KEY });
    if (cmcOk(j2)) return j2.data;
    log("cmc (key)", p, "no answer", j2 && j2.status ? JSON.stringify(j2.status).slice(0, 160) : "", "→ the public API");
  }
  const j = await get(CMC_PUB + p, 2);
  if (!cmcOk(j)) log("cmc", p, "no answer", j && j.status ? JSON.stringify(j.status).slice(0, 160) : "");
  return cmcOk(j) ? j.data : null;
}
async function cmcListing(start, limit) {
  if (!CMC_KEY) return [];
  const j = await get(`${CMC_PRO}/v1/cryptocurrency/listings/latest?start=${start}&limit=${limit}&convert=USD&sort=market_cap&cryptocurrency_type=all`, 2, { "X-CMC_PRO_API_KEY": CMC_KEY });
  if (!cmcOk(j) || !Array.isArray(j.data)) {
    log("cmc listing", start, "no answer", j && j.status ? JSON.stringify(j.status).slice(0, 160) : "");
    return [];
  }
  return j.data.map(oldShape);
}
const oldShape = (c) => {
  const q = c.quote && c.quote.USD || {};
  return { symbol: c.symbol, slug: c.slug, name: c.name, tags: c.tags || [], quotes: [{ name: "USD", price: +q.price || 0, marketCap: +q.market_cap || 0 }] };
};
async function cmcRaw(p) {
  if (!CMC_KEY) return null;
  const j = await get(CMC_PRO + p, 2, { "X-CMC_PRO_API_KEY": CMC_KEY });
  if (!cmcOk(j)) {
    log("cmc", p.split("?")[0], "no answer", j && j.status ? JSON.stringify(j.status).slice(0, 160) : "");
    return null;
  }
  return j.data;
}
const fngLabel = FG.fngLabel;
const sleep = (ms) => new Promise((r) => setTimeout(r, process.env.CG_FAST ? Math.min(ms, 50) : ms));
const log = (...a) => console.log((new Date()).toISOString().slice(11, 19), "[market]", ...a);
async function get(url, tries = 3, headers = {}) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { accept: "application/json", ...headers } });
      if (r.ok) return await r.json();
      log("retry", r.status, url.split("?")[0]);
    } catch (e) {
      log("retry network", url.split("?")[0]);
    }
    await sleep([15e3, 4e4, 6e4][i]);
  }
  return null;
}
function appMarket() {
  const ctx = { window: {}, location: { hostname: "", pathname: "/" }, localStorage: { getItem() {
    return null;
  }, setItem() {
  } }, navigator: {}, fetch() {
  } };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, "samsam-market.js"), "utf8"), ctx);
  return ctx.window.SamsamMarket;
}
function row(c) {
  const sp = c.sparkline_in_7d && c.sparkline_in_7d.price || [];
  const step = Math.max(1, Math.floor(sp.length / 42)), s = [];
  for (let i = 0; i < sp.length; i += step) s.push(+(+sp[i]).toPrecision(6));
  if (sp.length && (sp.length - 1) % step) s.push(+(+sp[sp.length - 1]).toPrecision(6));
  const d1 = sp.slice(-25).map((v) => +(+v).toPrecision(6));
  return { id: c.id, sym: String(c.symbol || "").toUpperCase(), name: c.name || "", img: c.image || "", rank: c.market_cap_rank || null, price: c.current_price, mcap: c.market_cap, vol: c.total_volume, ch24: c.price_change_percentage_24h_in_currency != null ? c.price_change_percentage_24h_in_currency : c.price_change_percentage_24h, ch7: c.price_change_percentage_7d_in_currency != null ? c.price_change_percentage_7d_in_currency : null, ch30: c.price_change_percentage_30d_in_currency, spark: s, spark24: d1 };
}
async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  let old = {};
  try {
    old = JSON.parse(fs.readFileSync(FILE, "utf8"));
  } catch (_) {
  }
  const snap = { updated: (new Date()).toISOString(), global: old.global || null, fng: old.fng || null, top: old.top || [], parts: { ...old.parts || {} } };
  const now = snap.updated;
  try {
    const rb = JSON.parse(fs.readFileSync(path.join(OUT, "rainbow.json"), "utf8"));
    if (rb && rb.v === 1 && rb.fit && Array.isArray(rb.closes)) snap.rainbow = { v: 1, fit: rb.fit, closes: rb.closes, held: rb.held || null, peaks: rb.peaks || [], ...rb.w200 ? { w200: { ma: rb.w200.ma, day: rb.w200.day, under: { days: rb.w200.under.days, pct: rb.w200.under.pct, last: rb.w200.under.last } } } : {}, ...rb.pi ? { pi: rb.pi } : {} };
  } catch (_) {
  }
  if (!snap.rainbow && old.rainbow) snap.rainbow = old.rainbow;
  try {
    const mc = JSON.parse(fs.readFileSync(path.join(OUT, "macro.json"), "utf8"));
    if (mc && mc.v === 1) {
      for (const k of ["mvrv", "dxy", "funding"]) if (mc[k] && mc[k].v === 1) snap[k] = mc[k];
    }
  } catch (_) {
  }
  for (const k of ["mvrv", "dxy", "funding", "stables"]) if (!snap[k] && old[k]) snap[k] = old[k];
  if (MARKET_SRC === "cg") delete snap.stables;
  const nowMs = Date.parse(now);
  const IDMAP = path.join(OUT, "idmap.json"), SPARK = path.join(OUT, "spark.json");
  let idmap = { v: 1, map: {} }, spark = { v: 1, s: {} };
  try {
    const j = JSON.parse(fs.readFileSync(IDMAP, "utf8"));
    if (j && j.map) idmap = j;
  } catch (_) {
  }
  try {
    const j = JSON.parse(fs.readFileSync(SPARK, "utf8"));
    if (j && j.s) spark = j;
  } catch (_) {
  }
  let oldBig = [], oldBigFile = null;
  try {
    oldBigFile = JSON.parse(fs.readFileSync(path.join(OUT, "top500.json"), "utf8"));
    oldBig = oldBigFile && oldBigFile.top || [];
  } catch (_) {
  }
  const cgFresh = new Set();
  const cmcFresh = new Set();
  let all = [], big = [], list500 = [], cgRun = null, cgApi = null;
  if (MARKET_SRC === "cg") try {
    const CG = await import("./cg-market.mjs");
    const cgState = path.join(OUT, "cg-state.json");
    let st = {};
    try {
      st = JSON.parse(fs.readFileSync(cgState, "utf8")) || {};
    } catch (_) {
    }
    const api = cgApi = CG.client({ key: process.env.CG_API_KEY || "", log, budget: +process.env.CG_BUDGET || CG.BUDGET });
    cgRun = await CG.marketStep({ api, M: appMarket(), state: st, known: CG.knownFrom(old, { top: oldBig }, idmap), oldStocks: old.stocks || [], nowMs, log });
    if (cgRun.rows.length >= 100) fs.writeFileSync(cgState, JSON.stringify(cgRun.state));
    log("coingecko calls this run:", api.calls);
  } catch (e) {
    log("coingecko:", e.message);
  }
  if (cgRun && cgRun.rows.length >= 100) {
    all = cgRun.top;
    big = cgRun.big.slice(0, CG_TOP_N - 100);
    snap.top = all;
    snap.parts.top = now;
    cgFresh.add("top");
    fs.writeFileSync(path.join(OUT, "top500.json"), JSON.stringify({ updated: now, from: 101, top: big, src: "cg", fetchedAt: nowMs }));
    if (cgRun.stocks.length) {
      snap.stocks = cgRun.stocks;
      snap.parts.stocks = now;
      cgFresh.add("stocks");
    } else if (old.stocks) snap.stocks = old.stocks;
    if (cgRun.global) {
      snap.global = { ...cgRun.global, cg: { mcap: cgRun.global.mcap, vol: cgRun.global.vol, ch: cgRun.global.mcapCh24 } };
      snap.parts.dom = now;
      cgFresh.add("global");
    }
    log("top (CoinGecko):", cgRun.rows.length, "coins");
  } else if (MARKET_SRC === "cg") {
    all = snap.top;
    big = top500Alive(oldBigFile, nowMs) ? oldBig : [];
    if (!big.length && oldBig.length) fs.writeFileSync(path.join(OUT, "top500.json"), JSON.stringify({ updated: now, from: 101, top: [] }));
    if (old.stocks) snap.stocks = old.stocks;
    log("top: CoinGecko no answer, kept the last lists (24 h at most)");
  }
  if (CMC_KEY && MARKET_SRC === "cmc") list500 = await cmcRaw(`/v1/cryptocurrency/listings/latest?start=1&limit=500&convert=USD&sort=market_cap&cryptocurrency_type=all`) || [];
  if (list500.length) {
    const MK = appMarket(), n0 = list500.length;
    list500 = list500.filter((c) => !CM.isTokenStock(c, MK.isTokenStock));
    if (list500.length < n0) log("top: left out", n0 - list500.length, "tokenized stocks / ETFs");
  }
  if (list500.length >= 100) {
    idmap.map = CM.matchIds(idmap.map, list500, (old.top || []).concat(oldBig));
    const rows = list500.map((c) => CM.cmcRow(c, idmap.map[c.id]));
    for (const r of rows) CM.sparkAdd(spark, r.cmc, r.price, nowMs);
    all = rows.slice(0, 150);
    big = rows.slice(100);
    snap.top = all;
    snap.parts.top = now;
    cmcFresh.add("top");
    fs.writeFileSync(path.join(OUT, "top500.json"), JSON.stringify({ updated: now, from: 101, top: big }));
    log("top (CoinMarketCap):", rows.length, "coins ·", rows.filter((r) => /^cmc-/.test(r.id)).length, "new to the app");
  } else if (MARKET_SRC === "cmc") {
    all = snap.top;
    big = oldBig;
    log("top: CoinMarketCap no answer, kept the last lists");
  }
  if (!snap.global) snap.global = old.global || null;
  if (MARKET_SRC === "cmc") {
    const oldF = old.fng, oldAt = Date.parse(oldF && oldF.at || old.parts && old.parts.fng || 0) || 0;
    const fh = await cmc("/v3/fear-and-greed/historical?start=1&limit=35"), a = (Array.isArray(fh) ? fh : []).filter((x) => x && x.value != null && +x.timestamp > 0);
    if (a.length) {
      const today0 = Math.floor(Date.now() / DAY), rows = a.slice(0, 35).map((x) => [Math.floor(+x.timestamp * 1e3 / DAY), Math.round(+x.value)]);
      const back = (n) => {
        const r = rows.find((x) => x[0] === today0 - n) || rows.find((x) => x[0] === today0 - n - 1);
        return r ? +r[1] : null;
      };
      const v = Math.round(+a[0].value);
      snap.fng = { value: v, label: fngLabel(v), prev: back(1), week: back(7), month: back(30), src: "cmc", at: now, hist: rows };
      snap.parts.fng = now;
      log("fng (CoinMarketCap)", v);
    } else if (oldF && oldF.src === "cmc" && Date.now() - oldAt < 6 * 36e5) {
      snap.fng = { ...oldF };
      log("fng: CoinMarketCap silent, kept its last one", oldF.value);
    } else {
      snap.fng = null;
      log("fng: no answer");
    }
  } else {
    const gNow = cgRun && cgRun.fngNow;
    const r = await FG.fngStep({ api: cgApi, old: old.fng, gNow, nowMs: Date.parse(now), log });
    if (r.fng) {
      snap.fng = r.fng;
      if (gNow || !r.kept || !snap.parts.fng) snap.parts.fng = now;
      if (r.fng.fetchedAt === Date.parse(now)) cgFresh.add("fng");
    } else {
      snap.fng = null;
      delete snap.parts.fng;
    }
  }
  const sane = (v, max) => v != null && Math.abs(v) <= max ? v : null;
  let stockList = [], catsAll = null;
  if (CMC_KEY && MARKET_SRC === "cmc") {
    catsAll = await cmcRaw("/v1/cryptocurrency/categories?limit=5000");
    const c = Array.isArray(catsAll) && catsAll.find((x) => x && /^bstocks$/i.test(String(x.name || "").trim()));
    if (c) idmap.cat = { id: c.id };
    else log("bstocks: the category was not found this run", idmap.cat ? "— the last one is used" : "");
    if (idmap.cat && idmap.cat.id) {
      const cd = await cmcRaw(`/v1/cryptocurrency/category?id=${encodeURIComponent(idmap.cat.id)}&limit=1000&convert=USD`);
      stockList = cd && Array.isArray(cd.coins) ? cd.coins : [];
    }
  }
  if (CMC_KEY && MARKET_SRC === "cmc") try {
    snap.stables = await ST.stablesStep({ raw: cmcRaw, cats: catsAll, file: path.join(OUT, "stables.json"), old: snap.stables || null, fs, log }) || snap.stables || null;
  } catch (e) {
    log("stables:", e.message);
  }
  if (MARKET_SRC === "cg") {
  } else if (stockList.length) {
    const was = new Map((old.stocks || []).map((r) => [r.sym, r.id]));
    snap.stocks = stockList.map((c) => CM.cmcRow(c, was.get(String(c.symbol || "").toUpperCase()))).filter((r) => r.price > 0).sort((a, b) => (b.mcap || 0) - (a.mcap || 0)).slice(0, 300).map((r) => ({ id: r.id, cmc: r.cmc, slug: r.slug, sym: r.sym, name: r.name, img: r.img, price: r.price, ch24: sane(r.ch24, 60), ch7: sane(r.ch7, 85), ch30: sane(r.ch30, 300), mcap: r.mcap || null, vol: r.vol || null, spark: [] }));
    for (const r of snap.stocks) CM.sparkAdd(spark, r.cmc, r.price, nowMs);
    snap.parts.stocks = now;
    cmcFresh.add("stocks");
    log("bstocks (CoinMarketCap):", snap.stocks.length);
  } else {
    if (old.stocks) snap.stocks = old.stocks;
    log("bstocks: no answer, kept the last one");
  }
  if (CMC_KEY && (list500.length || stockList.length)) {
    const ids = [...snap.top || [], ...big, ...snap.stocks || []].map((r) => r.cmc).filter((x) => x != null);
    const short = [...new Set(CM.sparkShort(spark, ids, nowMs))].slice(0, 20 * 8);
    for (let i = 0; i < short.length; i += 20) {
      const part = short.slice(i, i + 20).join(",");
      const f = await cmcRaw(`/v2/cryptocurrency/quotes/historical?id=${part}&interval=4h&count=43&convert=USD`);
      const h = f ? await cmcRaw(`/v2/cryptocurrency/quotes/historical?id=${part}&interval=1h&count=25&convert=USD`) : null;
      if (f) CM.sparkFill(spark, f, "f", nowMs);
      if (h) CM.sparkFill(spark, h, "h", nowMs);
      if (!f) break;
    }
    if (short.length) log("lines: filled from history", Math.min(short.length, 160), "coins,", CM.sparkShort(spark, ids, nowMs).length, "still short");
    for (const r of [...snap.top || [], ...big, ...snap.stocks || []]) if (r.cmc != null) Object.assign(r, CM.sparkOf(spark, r.cmc, r.price));
    if (list500.length) fs.writeFileSync(path.join(OUT, "top500.json"), JSON.stringify({ updated: now, from: 101, top: big }));
    CM.sparkPrune(spark, ids, nowMs);
    fs.writeFileSync(SPARK, JSON.stringify(spark));
    fs.writeFileSync(IDMAP, JSON.stringify(idmap));
  }
  try {
    const S = (snap.stocks || []).filter((r) => r.price > 0 && r.mcap > 0), ot = old.stocksTot || {};
    if (S.length && snap.parts.stocks === now) {
      const line = (key, n) => {
        const out = [];
        for (let k = 0; k < n; k++) {
          let t = 0;
          for (const r of S) {
            const a = r[key] || [], v = a.length ? a[Math.max(0, a.length - n + k)] : r.price;
            t += r.mcap / r.price * (v > 0 ? v : r.price);
          }
          out.push(Math.round(t));
        }
        return out;
      };
      const mcap = Math.round(S.reduce((a, r) => a + r.mcap, 0)), vol = Math.round(S.reduce((a, r) => a + (r.vol || 0), 0));
      const d24 = line("spark24", 25), d7 = line("spark", 43), hour = Math.floor(nowMs / 36e5) * 36e5, day = Math.floor(nowMs / 864e5);
      const keepOld = MARKET_SRC === "cmc" && ot.src !== "cg";
      const vh = (keepOld && Array.isArray(ot.vh) ? ot.vh : []).filter((x) => x[0] > nowMs - 7 * 864e5 - 36e5 && x[0] !== hour).concat([[hour, vol]]).sort((a, b) => a[0] - b[0]);
      const d30 = keepOld ? (Array.isArray(ot.d30) ? ot.d30 : []).filter((x) => x[0] > day - 31 && x[0] !== day).concat([[day, mcap, vol]]).sort((a, b) => a[0] - b[0]) : [];
      const v24 = vh.filter((x) => x[0] <= nowMs - 23.5 * 36e5 && x[0] >= nowMs - 25.5 * 36e5).pop();
      snap.stocksTot = { mcap, vol, n: S.length, ch24: d24[0] > 0 ? +((mcap / d24[0] - 1) * 100).toFixed(2) : null, volCh24: v24 && v24[1] > 0 ? +((vol / v24[1] - 1) * 100).toFixed(2) : null, d24, d7, d30, vh, at: now };
      if (MARKET_SRC === "cg") {
        snap.stocksTot.src = "cg";
        snap.stocksTot.fetchedAt = nowMs;
        cgFresh.add("stocksTot");
      } else if (cmcFresh.has("stocks")) cmcFresh.add("stocksTot");
      log("bstocks total:", Math.round(mcap / 1e6) + "M", "vol", Math.round(vol / 1e6) + "M", "ch24", snap.stocksTot.ch24);
    } else if (ot.mcap) snap.stocksTot = ot;
  } catch (e) {
    log("bstocks total:", e.message);
    if (old.stocksTot) snap.stocksTot = old.stocksTot;
  }
  {
    const nowMs2 = Date.parse(now), dayOf = (t) => SP.isoDay(t), today = dayOf(nowMs2), DK = 40;
    const DK_LONG = 400, LONG = ["gold", "silver"], XA_BACK = 40;
    const kept = SP.keptMetals(old.metals, old.metalsFix), oldM = kept.list, oldFx = old.fx && typeof old.fx === "object" ? old.fx : {}, P0 = old.parts || {};
    const okAt = P0.mc ? Date.parse(P0.mc) : 0, tryAt = P0.mcTry ? Date.parse(P0.mcTry) : 0;
    let mc = null;
    if ((kept.reset || nowMs2 - okAt >= SP.MC_EVERY) && nowMs2 - tryAt >= 36e5) {
      mc = await SP.metalCharts(process.env.METALCHARTS_KEY);
      if (mc.by) {
        snap.parts.mc = now;
        log("metals: MetalCharts", Object.entries(mc.by).map(([k, v]) => k + " " + v.price).join(", "));
        if (mc.refused) log("metals: MetalCharts, refused (out of range — steel over $" + SP.STEEL_MAX + " / t is a yuan reading):", mc.refused.join(", "));
      } else {
        log("metals: MetalCharts", mc.none);
        if (process.env.METALCHARTS_KEY) snap.parts.mcTry = now;
      }
    }
    if (kept.reset) log("metals: the steel fix (" + SP.METALS_FIX + ") — steel's saved price and days dropped");
    if (!snap.parts.mc && P0.mc) snap.parts.mc = P0.mc;
    if (!snap.parts.mcTry && P0.mcTry) snap.parts.mcTry = P0.mcTry;
    const xaNow = SP.xaValues(await SP.xaLatest(nowMs2));
    if (!xaNow) log("metals: exchange-api did not answer");
    const daysOf = (e, k) => new Map(e && Array.isArray(e.days) ? e.days.filter((x) => Array.isArray(x) && SP.metalOk(k, x[1])) : []);
    const XAK = ["gold", "silver", "platinum", "palladium", "EGP", "SAR"], keep = {};
    const MCK = Object.keys(SP.MC_SYM).filter((k) => !XAK.includes(k));
    for (const k of XAK) keep[k] = daysOf(k.length === 3 ? oldFx[k] : oldM.find((x) => x.k === k), k);
    for (const k of MCK) keep[k] = daysOf(oldM.find((x) => x.k === k), k);
    if (xaNow && xaNow.day < today) {
      for (const k of XAK) if (xaNow[k] > 0 && !keep[k].has(xaNow.day)) keep[k].set(xaNow.day, xaNow[k]);
    }
    const want = [];
    for (let i = 31; i >= 1; i--) {
      const d = dayOf(nowMs2 - i * DAY);
      if (XAK.some((k) => !keep[k].has(d))) want.push(d);
    }
    if (want.length > 3) {
      let got = 0;
      for (const d of want) {
        const v = SP.xaValues(await SP.xaDay(d));
        if (!v) continue;
        got++;
        for (const k of XAK) if (v[k] > 0 && !keep[k].has(v.day)) keep[k].set(v.day, v[k]);
      }
      log("metals: exchange-api, the daily closes of", got, "of", want.length, "day(s) filled");
    }
    {
      const tried0 = old.xaTried && typeof old.xaTried === "object" ? old.xaTried : {}, tried2 = {}, yearFrom = dayOf(nowMs2 - DK_LONG * DAY);
      for (const [d, t] of Object.entries(tried0)) if (d >= yearFrom && LONG.some((k) => !keep[k].has(d))) tried2[d] = t;
      const back = [];
      for (let i = 32; i < DK_LONG && back.length < XA_BACK; i++) {
        const d = dayOf(nowMs2 - i * DAY);
        if (LONG.some((k) => !keep[k].has(d)) && !(tried2[d] && nowMs2 - Date.parse(tried2[d]) < DAY)) back.push(d);
      }
      let got = 0, asked = 0, miss = 0;
      for (const d of back) {
        if (miss >= 3) break;
        asked++;
        const v = SP.xaValues(await SP.xaDay(d, 8e3));
        if (!v) {
          miss++;
          tried2[d] = now;
          continue;
        }
        miss = 0;
        got++;
        delete tried2[d];
        for (const k of LONG) if (v[k] > 0 && !keep[k].has(v.day)) keep[k].set(v.day, v[k]);
        if (v.day !== d && LONG.some((k) => !keep[k].has(d))) tried2[d] = now;
      }
      if (Object.keys(tried2).length) snap.xaTried = tried2;
      if (back.length) log("metals: exchange-api, gold / silver's year:", got, "of", asked, "older day(s) filled" + (miss >= 3 ? " — 3 misses in a row, the rest waits for a later run" : ""));
    }
    const hTry = {};
    for (const x of oldM) if (x.hTry) hTry[x.k] = x.hTry;
    const R0 = old.steelRefill && typeof old.steelRefill === "object" ? old.steelRefill : null, refill = kept.reset || !!R0;
    const steelLive = !!(mc && mc.by && mc.by.steel) || oldM.some((x) => x.k === "steel" && x.src === "MetalCharts" && SP.metalOk("steel", x.price));
    let tried = R0 && R0.tried && isFinite(Date.parse(R0.tried)) ? R0.tried : null;
    const steelDue = refill && steelLive && keep.steel.size < 8 && !(tried && nowMs2 - Date.parse(tried) < DAY);
    if (process.env.METALCHARTS_KEY && (steelDue || !(P0.mcHist && nowMs2 - Date.parse(P0.mcHist) < 20 * 36e5))) {
      let due = MCK.filter((k) => keep[k].size < 8 && !(hTry[k] && nowMs2 - Date.parse(hTry[k]) < DAY) && !(k === "steel" && refill && !steelLive));
      if (steelDue && !due.includes("steel")) due.push("steel");
      due = due.sort((a, b) => refill ? (b === "steel") - (a === "steel") : 0).slice(0, 2);
      for (const k of due) {
        const h = await SP.metalHistory(process.env.METALCHARTS_KEY, SP.MC_SYM[k]);
        hTry[k] = now;
        if (k === "steel" && refill) {
          tried = now;
          log("metals: the steel fix — its month asked from MetalCharts' history");
        }
        if (h instanceof Map) {
          let n = 0;
          for (const [d, v] of h) if (d < today && !keep[k].has(d) && SP.metalOk(k, v)) {
            keep[k].set(d, v);
            n++;
          }
          log("metals: MetalCharts history,", k, n, "day(s) filled");
        } else log("metals: MetalCharts history,", k, h.none);
      }
      if (due.length) snap.parts.mcHist = now;
      else if (P0.mcHist) snap.parts.mcHist = P0.mcHist;
    } else if (P0.mcHist) snap.parts.mcHist = P0.mcHist;
    if (refill && keep.steel.size < 8) snap.steelRefill = { since: R0 && R0.since || now, ...tried ? { tried } : {} };
    else if (refill) log("metals: the steel fix — refill done,", keep.steel.size, "day(s) kept");
    const r7 = (v) => +(+v).toPrecision(7);
    const finish = (days, price, mcCh, dk = DK) => {
      days.set(today, price);
      const ds = [...days].filter((x) => x[0] <= today).sort((a, b) => a[0] < b[0] ? -1 : 1).slice(-dk), past = ds.filter((x) => x[0] < today);
      const prev = past.length ? past[past.length - 1][1] : null, wkDay = dayOf(nowMs2 - 7 * DAY), wk = past.filter((x) => x[0] <= wkDay).pop();
      return { price, prev: prev ? r7(prev) : null, ch24: mcCh != null ? +mcCh.toFixed(3) : prev ? +((price / prev - 1) * 100).toFixed(3) : null, ch7: wk ? +((price / wk[1] - 1) * 100).toFixed(3) : null, spark: ds.slice(-22).map((x) => r7(x[1])), days: ds.map((x) => [x[0], r7(x[1])]) };
    };
    const METALS = [["gold", "XAU", "oz"], ["silver", "XAG", "oz"], ["platinum", "XPT", "oz"], ["palladium", "XPD", "oz"], ["copper", "HG", "lb"], ["aluminum", "ALI", "mt"], ["nickel", "NI", "mt"], ["zinc", "ZN", "mt"], ["lead", "PB", "mt"], ["steel", "JBP", "mt"], ["cobalt", "CO", "lb"], ["lithium", "LC", "mt"], ["uranium", "UXA", "lb"]];
    const metals = [];
    for (const [k, sym, unit] of METALS) {
      const was = oldM.find((x) => x.k === k), fresh = mc && mc.by && mc.by[k];
      let live = null;
      if (fresh) live = { price: fresh.price, at: fresh.at || now, src: "MetalCharts", mcCh: fresh.ch24 };
      else if (was && was.src === "MetalCharts" && SP.metalOk(k, was.price) && (MCK.includes(k) || nowMs2 - Date.parse(was.at || 0) < 12 * 36e5)) live = { price: was.price, at: was.at, src: "MetalCharts", mcCh: was.ch24 != null && dayOf(Date.parse(was.at || 0)) === today ? was.ch24 : null };
      else if (xaNow && xaNow[k] > 0) live = { price: xaNow[k], at: xaNow.day + "T00:00:00.000Z", src: "exchange-api", mcCh: null };
      if (!live) {
        if (was && (!(was.price > 0) || SP.metalOk(k, was.price))) metals.push(was);
        continue;
      }
      metals.push({ k, sym, unit, ...finish(keep[k], r7(live.price), live.mcCh, LONG.includes(k) ? DK_LONG : DK), at: live.at, src: live.src, ...hTry[k] ? { hTry: hTry[k] } : {} });
    }
    snap.metalsFix = SP.METALS_FIX;
    if (metals.length) {
      snap.metals = metals;
      if (metals.some((m) => !oldM.includes(m))) snap.parts.metals = now;
      else if (P0.metals) snap.parts.metals = P0.metals;
      log("metals", metals.map((x) => `${x.k} ${x.price} (${x.src})`).join(", "));
    } else {
      if (oldM.length) snap.metals = oldM;
      log("metals: no answer, kept the last one");
    }
    const fx = {};
    for (const c of ["EGP", "SAR"]) {
      if (xaNow && xaNow[c] > 0) {
        const f = finish(keep[c], r7(xaNow[c]), null);
        fx[c] = { rate: f.price, prev: f.prev, ch24: f.ch24, ch7: f.ch7, spark: f.spark, days: f.days, at: xaNow.day + "T00:00:00.000Z", src: "exchange-api" };
      } else if (oldFx[c]) fx[c] = oldFx[c];
    }
    if (Object.keys(fx).length) {
      snap.fx = fx;
      if (["EGP", "SAR"].some((c) => fx[c] && fx[c] !== oldFx[c])) snap.parts.fx = now;
      else if (P0.fx) snap.parts.fx = P0.fx;
      log("fx", Object.entries(fx).map(([c, x]) => c + " " + x.rate).join(", "));
    } else log("fx: no answer");
  }
  if (cgRun && cgRun.sectors && cgRun.sectors.length) {
    snap.sectors = cgRun.sectors;
    snap.parts.sectors = now;
    cgFresh.add("sectors");
    log("sectors (CoinGecko)", cgRun.sectors.length);
  } else if (Array.isArray(catsAll) && catsAll.length) {
    const sec = catsAll.filter((c) => c && c.id && +c.market_cap >= 5e8 && isFinite(+c.market_cap_change)).sort((a, b) => b.market_cap - a.market_cap).slice(0, 120).map((c) => ({ id: c.id, name: String(c.name || c.id).slice(0, 60), mcap: Math.round(+c.market_cap), ch24: +(+c.market_cap_change).toFixed(2), syms: [], src: "cmc" }));
    const named = sec.filter((x) => x.mcap >= 1e9), pick = [...[...named].sort((a, b) => b.ch24 - a.ch24).slice(0, 3), ...[...named].sort((a, b) => a.ch24 - b.ch24).slice(0, 3)];
    for (const x of new Set(pick)) {
      const cd = await cmcRaw(`/v1/cryptocurrency/category?id=${encodeURIComponent(x.id)}&limit=10&convert=USD`);
      const coins = cd && Array.isArray(cd.coins) ? cd.coins : [];
      x.syms = coins.filter((c) => !STABLE_TAGS.test((c.tags || []).join(" "))).sort((a, b) => ((b.quote || {}).USD || {}).market_cap - ((a.quote || {}).USD || {}).market_cap).slice(0, 3).map((c) => String(c.symbol || "").toUpperCase());
    }
    snap.sectors = sec;
    snap.parts.sectors = now;
    cmcFresh.add("sectors");
    log("sectors (CoinMarketCap)", sec.length);
  } else {
    if (old.sectors) snap.sectors = old.sectors;
    log("sectors: no answer, kept the last one");
  }
  if (old.whales && old.parts && old.parts.whales && Date.parse(now) - Date.parse(old.parts.whales) < 3 * 36e5) {
    snap.whales = old.whales;
    snap.parts.whales = old.parts.whales;
  } else {
    const w = await whales(old.whales).catch((e) => {
      log("whales failed", String(e && e.message).slice(0, 100));
      return null;
    });
    if (w) {
      snap.whales = w;
      snap.parts.whales = now;
      log("whales", w.n, "traders,", Object.keys(w.coins).length, "coins");
    } else if (old.whales) {
      snap.whales = old.whales;
      if (old.parts && old.parts.whales) snap.parts.whales = old.parts.whales;
      log("whales: no answer, kept the last one");
    }
  }
  const ca = MARKET_SRC === "cg" ? null : await cmc("/v1/altcoin-season-index/latest");
  const official = ca && ca.altcoin_index != null ? Math.round(+ca.altcoin_index) : null;
  if (official != null) log("alt season (CoinMarketCap):", official);
  let order = null, cmcList = [];
  try {
    cmcList = list500.length ? list500.slice(0, 200).map(oldShape) : await cmcListing(1, 200);
  } catch (_) {
  }
  try {
    order = await cmcTop100(all.concat(big), cmcList);
  } catch (e) {
    log("cmc top 100:", e.message);
  }
  if (MARKET_SRC === "cg") {
    if (!(cgRun && cgRun.global) && old.global) snap.global = old.global;
  } else try {
    const gm = await cmc("/v1/global-metrics/quotes/latest");
    const tot = gm && gm.quote && gm.quote.USD && +gm.quote.USD.total_market_cap;
    if (gm && gm.btc_dominance > 0 && tot > 0) {
      if (!snap.global) snap.global = {};
      if (gm.active_cryptocurrencies > 0) snap.global.coins = +gm.active_cryptocurrencies;
      const M = appMarket(), mcOf = (c) => {
        const q = (c.quotes || []).find((x) => x.name === "USD") || (c.quotes || [])[0] || {};
        return +q.marketCap || 0;
      };
      const usdt = cmcList.find((c) => String(c.symbol).toUpperCase() === "USDT"), r2 = (v) => Math.round(v * 1e3) / 1e3;
      const top = [];
      for (const c of cmcList) {
        const sym = String(c.symbol || "").toUpperCase();
        if (/^(BTC|ETH|USDT)$/.test(sym)) continue;
        const tags = (c.tags || []).map((t) => String(t && (t.slug || t) || "").toLowerCase());
        if (tags.some((t) => CMC_SKIP.test(t)) || M.isExcluded({ sym, name: c.name || "", id: c.slug || "", price: ((c.quotes || [])[0] || {}).price })) continue;
        const v = mcOf(c) / tot * 100;
        if (v > 0) top.push([sym, r2(v)]);
        if (top.length === 5) break;
      }
      const U = gm.quote.USD, cgG = snap.global.src === "cmc" ? snap.global.cg || {} : { mcap: snap.global.mcap, vol: snap.global.vol, ch: snap.global.mcapCh24 };
      if (+U.total_volume_24h > 0) snap.global.vol = +U.total_volume_24h;
      if (U.total_market_cap_yesterday_percentage_change != null) snap.global.mcapCh24 = +U.total_market_cap_yesterday_percentage_change;
      if (+U.total_market_cap_yesterday > 0) snap.global.mcapYday = +U.total_market_cap_yesterday;
      else delete snap.global.mcapYday;
      snap.global.mcap = tot;
      snap.global.cg = cgG;
      snap.global.src = "cmc";
      delete snap.global.kept;
      log("total market cap (CoinMarketCap):", Math.round(tot / 1e9) + "B", "vol", Math.round((snap.global.vol || 0) / 1e9) + "B", "ch24", snap.global.mcapCh24, "· CoinGecko", Math.round((cgG.mcap || 0) / 1e9) + "B");
      snap.global = { ...snap.global, dom: { btc: r2(+gm.btc_dominance), eth: r2(+gm.eth_dominance || 0), usdt: usdt ? r2(mcOf(usdt) / tot * 100) : (snap.global.dom || {}).usdt || 0 }, domTop: top, domSrc: "cmc" };
      snap.parts.dom = now;
      cmcFresh.add("global");
      log("dominance (CoinMarketCap): BTC", snap.global.dom.btc, "ETH", snap.global.dom.eth, "USDT", snap.global.dom.usdt, top.map((x) => x.join(" ")).join(", "));
    } else keepCmcGlobal(snap, old) || log("dominance: CoinMarketCap no answer, CoinGecko's kept");
  } catch (e) {
    log("dominance:", e.message);
    keepCmcGlobal(snap, old);
  }
  if (MARKET_SRC === "cg") {
    const pool = all.concat(big.filter((r) => !all.some((t) => t.id === r.id)));
    try {
      await tgStrength(pool, order);
    } catch (e) {
      log("tg strength:", e.message);
    }
    try {
      await tgPrices();
    } catch (e) {
      log("tg prices:", e.message);
    }
    snap.alt = null;
  } else try {
    const alt = await altSeason(all.concat(big.filter((r) => !all.some((t) => t.id === r.id))), snap.global, order, official);
    try {
      await tgStrength(all.concat(big.filter((r) => !all.some((t) => t.id === r.id))), order);
    } catch (e) {
      log("tg strength:", e.message);
    }
    try {
      await tgPrices();
    } catch (e) {
      log("tg prices:", e.message);
    }
    const base = alt || old.alt || null;
    if (official != null) {
      snap.alt = { ...base || {}, value: official, label: seasonLabel(official), ready: true, src: "cmc", own: alt && alt.value != null ? alt.value : null, at: ca.snapshot_time || now };
      snap.parts.alt = now;
    } else if (alt) {
      snap.alt = { ...alt, src: "own" };
      snap.parts.alt = now;
    } else if (old.alt) snap.alt = old.alt;
  } catch (e) {
    log("alt season:", e.message);
    if (official != null) {
      snap.alt = { ...old.alt || {}, value: official, label: seasonLabel(official), ready: true, src: "cmc" };
      snap.parts.alt = now;
    } else if (old.alt) snap.alt = old.alt;
  }
  {
    const st = cgSettle(snap, old, nowMs, cgFresh, cmcFresh, { cgPath: MARKET_SRC === "cg" });
    if (st.dropped.length) log("coingecko: past 24 h, dropped", st.dropped.join(", "));
  }
  const keepAny = snap.rainbow || snap.metals || snap.mvrv || snap.fx || snap.fng || snap.funding || snap.dxy;
  if (!snap.top.length && !snap.global && !keepAny) {
    log("nothing to save yet");
    return;
  }
  fs.writeFileSync(FILE, JSON.stringify(snap));
  log("wrote", FILE);
  if (!process.env.NO_LINKS) try {
    await links(snap.top.concat(big.filter((r) => !snap.top.some((t) => t.id === r.id))), snap.stocks || [], snap.metals || []);
  } catch (e) {
    log("links:", e.message);
  }
}
const CC_STOCK = process.env.CC_STOCK || "https://coincodex.com/stock/";
const CC_SITE = process.env.CC_SITE || "https://coincodex.com/", MC_SITE = process.env.MC_SITE || "https://metalcharts.org/";
const CC_API = process.env.CC_API || "https://coincodex.com/api/v1/assets/get_asset_list";
const HL_BOARD = process.env.HL_BOARD || "https://stats-data.hyperliquid.xyz/Mainnet/leaderboard", HL_INFO = process.env.HL_INFO || "https://api.hyperliquid.xyz/info";
const sideOf = (c) => {
  const t = c.longUsd + c.shortUsd;
  return t <= 0 ? "mixed" : c.longUsd / t >= 0.6 ? "long" : c.shortUsd / t >= 0.6 ? "short" : "mixed";
};
async function whales(prev) {
  const r = await fetch(HL_BOARD, { headers: { accept: "application/json" } });
  if (!r.ok) throw new Error("leaderboard " + r.status);
  const rows = (await r.json() || {}).leaderboardRows;
  if (!Array.isArray(rows) || !rows.length) throw new Error("leaderboard empty");
  const perf = (x, win) => {
    const p = (x.windowPerformances || []).find((a) => a && a[0] === win);
    return p && p[1] ? +p[1].pnl || 0 : 0;
  };
  const top = rows.filter((x) => x && /^0x[0-9a-fA-F]{40}$/.test(x.ethAddress || "") && +x.accountValue >= 1e6).sort((a, b) => perf(b, "allTime") - perf(a, "allTime")).slice(0, 40);
  if (top.length < 10) throw new Error("too few traders: " + top.length);
  const coins = {};
  let n = 0;
  for (const t of top) {
    let j = null;
    try {
      const q = await fetch(HL_INFO, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "clearinghouseState", user: t.ethAddress }) });
      if (q.ok) j = await q.json();
    } catch (_) {
    }
    await sleep(250);
    if (!j || !Array.isArray(j.assetPositions)) continue;
    n++;
    for (const a of j.assetPositions) {
      const p = a && a.position, sz = p && +p.szi, v = p && Math.abs(+p.positionValue);
      if (!p || !sz || !(v >= 1e4)) continue;
      const sym = String(p.coin || "").toUpperCase().replace(/^K(?=PEPE|SHIB|BONK|FLOKI)/, ""), c = coins[sym] || (coins[sym] = { long: 0, short: 0, longUsd: 0, shortUsd: 0 });
      if (sz > 0) {
        c.long++;
        c.longUsd += v;
      } else {
        c.short++;
        c.shortUsd += v;
      }
    }
  }
  if (n < 10) throw new Error("too few answers: " + n);
  const out = {};
  for (const [sym, c] of Object.entries(coins).sort((a, b) => b[1].longUsd + b[1].shortUsd - (a[1].longUsd + a[1].shortUsd)).slice(0, 60)) {
    const side = sideOf(c), old = prev && prev.coins && prev.coins[sym], nowT = (new Date()).toISOString();
    const flip = old && old.side !== side && old.side !== "mixed" && side !== "mixed" ? { was: old.side, flipT: nowT } : old && old.side === side && old.flipT && Date.now() - Date.parse(old.flipT) < 24 * 36e5 ? { was: old.was, flipT: old.flipT } : {};
    out[sym] = { long: c.long, short: c.short, longUsd: Math.round(c.longUsd), shortUsd: Math.round(c.shortUsd), side, ...flip };
  }
  return { t: (new Date()).toISOString(), src: "Hyperliquid", n, coins: out };
}
const capStep = (v) => v > 0 ? Math.round(Math.log10(v) * 2) : 0;
async function links(top, stocks = [], metals = []) {
  const FILE_L = path.join(OUT, "links.json");
  let old = {};
  try {
    old = JSON.parse(fs.readFileSync(FILE_L, "utf8"));
  } catch (_) {
  }
  const out = { updated: (new Date()).toISOString(), cmc: old.cmc || {}, cmcDay: old.cmcDay || 0, ccStock: old.ccStock || {}, ccStockDay: old.ccStockDay || 0, metal: old.metal || {}, metalDay: old.metalDay || 0, metalTry: old.metalTry || {}, cc: old.cc || {}, fut: old.fut || [], ccDay: old.ccDay || 0, ccMiss: old.ccMiss || {} };
  const CC_V = 2, today = Math.floor(Date.now() / 864e5), fullCc = out.ccDay !== today || old.ccV !== CC_V;
  const cmc2 = {};
  let got = 0;
  if (out.cmcDay !== today) {
    const list = await cmcListing(1, 5e3);
    for (const c of list) {
      const sym = String(c.symbol || "").toUpperCase(), slug = String(c.slug || "");
      if (!sym || !/^[a-z0-9][a-z0-9-]{0,99}$/.test(slug)) continue;
      const q = (c.quotes || []).find((x) => x.name === "USD") || (c.quotes || [])[0] || {};
      (cmc2[sym] = cmc2[sym] || []).push([slug, c.name || "", capStep(+q.marketCap || 0)]);
      got++;
    }
  }
  if (got > 1e3) {
    out.cmc = cmc2;
    out.cmcDay = today;
    log("links: CoinMarketCap", got);
  } else if (out.cmcDay !== today) log("links: CoinMarketCap no answer, kept the last one");
  for (const k in out.cmc) for (const x of out.cmc[k]) if (x[2] > 100) x[2] = capStep(x[2]);
  const known = (() => {
    try {
      const ctx = { window: {}, document: { getElementById: () => true, createElement: () => ({}), head: { appendChild() {
      } } }, localStorage: { getItem() {
        return null;
      }, setItem() {
      } }, location: { hostname: "", pathname: "/" }, setTimeout() {
      }, setInterval() {
      } };
      vm.runInNewContext(fs.readFileSync(path.join(ROOT, "samsam-coins.js"), "utf8"), ctx);
      return ctx.window.SamsamCoins;
    } catch (e) {
      log("links: samsam-coins", e.message);
      return null;
    }
  })();
  const want = new Map();
  for (const c of top || []) want.set(c.id, { sym: c.sym, name: c.name, mcap: c.mcap });
  if (known) {
    for (const [sym, id] of Object.entries(known.CG_IDS || {})) if (id && !want.has(id)) want.set(id, { sym, name: (known.NAMES || {})[sym] || "", mcap: 0 });
  }
  if (!fullCc) {
    for (const id of [...want.keys()]) if (out.cc[id] || out.ccMiss[id] === today) want.delete(id);
  }
  const bySym = new Map();
  for (const [id, w] of want) {
    const s = String(w.sym || "").toUpperCase();
    if (s) (bySym.get(s) || bySym.set(s, []).get(s)).push([id, w]);
  }
  const mc = (x) => +(x.market_cap_usd || x.last_market_cap_usd || x.marketcap_usd || 0);
  const syms = [...bySym.keys()], cc = {};
  const norm = (x) => String(x || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\b(token|coin|network|protocol|the)\b/g, "").replace(/[^a-z0-9]/g, "");
  const slugOf = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const sameCoin = (x, S, id, nm, cap) => x && /^[a-z0-9][a-z0-9-]{0,99}$/.test(x.slug || "") && !x.not_trading_anymore && (String(x.display_symbol || x.symbol || "").toUpperCase() === S && (x.slug === id || x.slug.replace(/-/g, "") === id.replace(/-/g, "") || nm && norm(x.name) === nm || near(norm(x.name), nm) || cap > 1e7 && mc(x) > 0 && mc(x) / cap > 0.5 && mc(x) / cap < 2) || x.slug === id && nm && norm(x.name) === nm);
  const near = (a, b) => {
    const [s, l] = a.length < b.length ? [a, b] : [b, a];
    return s.length >= 5 && l.startsWith(s) && s.length / l.length >= 0.6;
  };
  const ccRows = async (q) => {
    const j = await get(`${CC_API}?${q}&limit=1000`, 2);
    return Array.isArray(j && j.data) ? j.data : [];
  };
  let found = 0;
  for (let i = 0; i < syms.length; i += 8) {
    const group = syms.slice(i, i + 8).flatMap((s) => bySym.get(s));
    const guesses = [...new Set(group.flatMap(([id, w]) => [id, slugOf(w.name)]).filter((g) => /^[a-z0-9][a-z0-9-]{0,99}$/.test(g)))];
    const list = (await ccRows("select_bysymbol=" + syms.slice(i, i + 8).map(encodeURIComponent).join(","))).concat(await ccRows("select_byslug=" + guesses.map(encodeURIComponent).join(",")));
    for (const [id, w] of group) {
      const S = String(w.sym).toUpperCase(), nm = norm(w.name);
      const ok = list.filter((x) => sameCoin(x, S, id, nm, +w.mcap || 0)).sort((a, b) => (b.slug === id) - (a.slug === id) || mc(b) - mc(a));
      if (ok[0]) {
        cc[id] = ok[0].slug;
        found++;
      }
    }
    await sleep(700);
  }
  if (fullCc) {
    if (found < 30 && out.cc && Object.keys(out.cc).length) log("links: CoinCodex looks down, kept the last list");
    else {
      out.cc = cc;
      out.ccDay = today;
      out.ccMiss = {};
      out.ccV = CC_V;
    }
  } else Object.assign(out.cc, cc);
  for (const id of want.keys()) if (!cc[id]) out.ccMiss[id] = today;
  log("links: CoinCodex", found, "of", want.size, fullCc ? "(daily pass)" : "(new coins)");
  const X = (sym) => String(sym || "").toUpperCase().replace(/^XBT$/, "BTC");
  const unPrefix = (x) => x.replace(/^(?:1000000|100000|10000|1000|1M)(?=[A-Z]{2})/, "");
  const FUT_SRC = { hyperliquid: async () => {
    let j = null;
    try {
      const r = await fetch("https://api.hyperliquid.xyz/info", { method: "POST", headers: { "content-type": "application/json" }, body: '{"type":"meta"}' });
      if (r.ok) j = await r.json();
    } catch (_) {
    }
    return (j && j.universe || []).filter((x) => !x.isDelisted && x.name).map((x) => String(x.name).replace(/^k(?=[A-Z])/, ""));
  }, gate: async () => {
    const j = await get("https://api.gateio.ws/api/v4/futures/usdt/contracts", 2);
    return (Array.isArray(j) ? j : []).filter((x) => !x.in_delisting && x.status !== "delisted").map((x) => String(x.name || "").split("_")[0]);
  }, bitget: async () => {
    const j = await get("https://api.bitget.com/api/v2/mix/market/contracts?productType=USDT-FUTURES", 2);
    return (j && j.data || []).filter((x) => x.symbolStatus === "normal").map((x) => x.baseCoin);
  }, kucoin: async () => {
    const j = await get("https://api-futures.kucoin.com/api/v1/contracts/active", 2);
    return (j && j.data || []).filter((x) => x.status === "Open" && /^USDT?$/.test(x.quoteCurrency || "")).map((x) => x.baseCurrency);
  }, mexc: async () => {
    const j = await get("https://contract.mexc.com/api/v1/contract/detail", 2);
    return (j && j.data || []).filter((x) => x.state === 0 && x.quoteCoin === "USDT").map((x) => x.baseCoin);
  }, bingx: async () => {
    const j = await get("https://open-api.bingx.com/openApi/swap/v2/quote/contracts", 2);
    return (j && j.data || []).filter((x) => x.status === 1 && /-USDT$/.test(x.symbol || "")).map((x) => String(x.symbol).split("-")[0]);
  } };
  out.futBy = out.futBy || {};
  delete out.futBy.okx;
  for (const [name, read] of Object.entries(FUT_SRC)) {
    let list = [];
    try {
      list = [...new Set((await read()).map(X).flatMap((x) => [x, unPrefix(x)]).filter((x) => /^[A-Z0-9]{1,20}$/.test(x)))];
    } catch (_) {
    }
    if (list.length > 20) {
      out.futBy[name] = list.sort();
      log("links: futures", name, list.length);
    } else log("links: futures", name, "no answer, kept its last list (" + (out.futBy[name] || []).length + ")");
  }
  const fut = new Set([...Object.values(out.futBy).flat(), ...Object.keys(out.futBy).length ? [] : out.fut || []]);
  if (fut.size > 100) {
    out.fut = [...fut].sort();
    log("links: futures in all", fut.size);
  } else log("links: futures no answer, kept the last one");
  if (stocks.length && today - (out.ccStockDay || 0) >= 7) {
    const ok = {};
    let asked = 0, seen = 0;
    for (const x of stocks.slice(0, 300)) {
      const t = String(x.sym || "").replace(/B$/, "");
      if (!/^[A-Z0-9.]{1,10}$/.test(t)) continue;
      asked++;
      try {
        const r = await fetch(`${CC_STOCK}${encodeURIComponent(t)}/price-prediction/`, { method: "GET", redirect: "manual", headers: { accept: "text/html" } });
        if (r.status === 200) {
          ok[x.sym] = t;
          seen++;
        }
      } catch (_) {
      }
      await sleep(250);
    }
    if (seen > 3) {
      out.ccStock = ok;
      out.ccStockDay = today;
      log("links: CoinCodex stock pages", seen, "of", asked);
    } else log("links: CoinCodex stock pages: only", seen, "of", asked, "answered — kept the last list");
  }
  for (const o of [out.metal, out.metalTry]) for (const k of Object.keys(o || {})) if (!SP.MC_SYM[k]) delete o[k];
  const fresh = metals.filter((m) => m.k && !(out.metal || {})[m.k] && !((out.metalTry || {})[m.k] === today));
  if (metals.length && (today - (out.metalDay || 0) >= 7 || fresh.length)) {
    const all = today - (out.metalDay || 0) >= 7, ok = all ? {} : { ...out.metal || {} }, tried = { ...out.metalTry || {} };
    const first = async (urls) => {
      for (const u of urls) {
        try {
          const r = await fetch(u, { redirect: "manual", headers: { accept: "text/html" } });
          if (r.status === 200) return u;
        } catch (_) {
        }
        await sleep(250);
      }
      return null;
    };
    const CC_TOKEN = { platinum: "crypto/platinum-derivatives/price-prediction/", palladium: "crypto/palladium-derivatives/price-prediction/", copper: "crypto/copper-tokenized-index/price-prediction/" };
    for (const m of all ? metals : fresh) {
      const k = String(m.k || ""), sy = String(m.sym || "").toLowerCase();
      if (!/^[a-z]{2,12}$/.test(k)) continue;
      tried[k] = today;
      const mc2 = await first([`${MC_SITE}metals/${sy}`, `${MC_SITE}${k}-price`]);
      const cc2 = await first([`${CC_SITE}precious-metal/${k}/forecast/`, ...CC_TOKEN[k] ? [CC_SITE + CC_TOKEN[k]] : [], `${CC_SITE}commodity/${k}/forecast/`]);
      if (mc2 || cc2) ok[k] = { ...mc2 ? { mc: mc2 } : {}, ...cc2 ? { cc: cc2 } : {}, ...cc2 && CC_TOKEN[k] && cc2.endsWith(CC_TOKEN[k]) ? { ccToken: 1 } : {} };
    }
    out.metalTry = tried;
    if (Object.keys(ok).length > 2) {
      out.metal = ok;
      if (all) out.metalDay = today;
      log("links: metal pages", Object.entries(ok).map(([k, v]) => k + (v.mc ? " mc" : "") + (v.cc ? " cc" : "")).join(", "));
    } else log("links: metal pages: only", Object.keys(ok).length, "answered — kept the last list");
  }
  fs.writeFileSync(FILE_L, JSON.stringify(out));
  log("wrote", FILE_L);
}
function appCoins() {
  const out = {};
  try {
    const j = JSON.parse(fs.readFileSync(path.join(ROOT, "tools", "cg-ids.json"), "utf8"));
    for (const k in j) if (/^[a-z0-9-]+$/.test(j[k])) out[j[k]] = k.toUpperCase();
    return out;
  } catch (_) {
  }
  try {
    const src = fs.readFileSync(path.join(ROOT, "samsam-coins.js"), "utf8"), m = src.match(/var CG_IDS = \{([\s\S]*?)\};/);
    if (m) for (const x of m[1].matchAll(/"([^"]+)"\s*:\s*"([a-z0-9-]+)"/g)) out[x[2]] = x[1].toUpperCase();
  } catch (_) {
  }
  return out;
}
function lastPrice(id) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(OUT, "..", "p", id + ".json"), "utf8"));
    for (let i = j.p.length - 1; i >= 0; i--) if (j.p[i] > 0) return Date.now() - (j.t0 + i * j.step) < 2 * DAY ? j.p[i] : null;
  } catch (_) {
  }
  return null;
}
const STABLE_TAGS = /\b(stablecoin|usd-stablecoin|fiat-stablecoin)\b/;
const CMC_SKIP = /^(stablecoin|usd-stablecoin|fiat-stablecoin|asset-backed-stablecoin|algorithmic-stablecoin|wrapped-tokens|tokenized-gold|tokenized-commodities|liquid-staking-derivatives|tokenized-stock)$/;
async function cmcTop100(pool, list) {
  list = list || [];
  if (list.length < 120) {
    log("cmc top 100: no answer");
    return null;
  }
  const M = appMarket(), bySym = new Map();
  for (const r of pool) {
    const k = String(r.sym || "").toUpperCase();
    if (k) (bySym.get(k) || bySym.set(k, []).get(k)).push(r);
  }
  const out = [], used = new Set();
  for (const c of list) {
    const sym = String(c.symbol || "").toUpperCase();
    if (sym === "BTC") continue;
    const tags = (c.tags || []).map((t) => String(t && (t.slug || t) || "").toLowerCase());
    if (tags.some((t) => CMC_SKIP.test(t))) continue;
    const q = (c.quotes || []).find((x) => x.name === "USD") || (c.quotes || [])[0] || {}, mc = +q.marketCap || 0;
    const cand = (bySym.get(sym) || []).filter((r2) => !used.has(r2.id) && r2.mcap > 0 && mc > 0 && r2.mcap / mc < 2 && mc / r2.mcap < 2).sort((a, b) => Math.abs(Math.log(a.mcap / mc)) - Math.abs(Math.log(b.mcap / mc)));
    const r = cand[0];
    if (!r || M.isExcluded(r)) continue;
    used.add(r.id);
    out.push(r);
    if (out.length === 100) break;
  }
  log("cmc top 100:", out.length, "matched");
  return out.length >= 90 ? out : null;
}
async function altSeason(all, glob, order, official) {
  if (!all.length) return null;
  const M = appMarket();
  const btc = all.find((c) => c.id === "bitcoin");
  const alts = order && order.length ? order : all.filter((c) => !M.isExcluded(c)).slice(0, 100);
  if (!btc || alts.length < 50) return null;
  const today = Math.floor(Date.now() / DAY);
  let hist = {};
  try {
    hist = JSON.parse(fs.readFileSync(HIST, "utf8"));
  } catch (_) {
  }
  const ids = [btc, ...alts].map((c) => c.id);
  const mineSym = appCoins();
  const extras = Object.keys(mineSym).filter((id) => !ids.includes(id));
  const put = (id, day, v) => {
    if (!(v > 0)) return;
    const h = hist[id] || (hist[id] = { d: {} });
    h.d[day] = +(+v).toPrecision(8);
  };
  const byId = Object.fromEntries(all.map((c) => [c.id, c]));
  for (const c of [btc, ...alts]) put(c.id, today, c.price);
  for (const id of extras) put(id, today, byId[id] ? byId[id].price : lastPrice(id));
  const sym = (id) => byId[id] && byId[id].sym || mineSym[id] || "";
  const price = (id) => byId[id] && byId[id].price || hist[id] && hist[id].d[today] || 0;
  const ready = (id) => hist[id] && hist[id].deep && (hist[id].src !== "binance" || hist[id].open);
  let need = ids.concat(extras).filter((id) => !ready(id));
  log("alt season:", need.length, "coins still need their history");
  let bn = 0;
  for (const id of need) {
    const pair = sym(id).replace(/[^A-Z0-9]/g, "") + "USDT", now = price(id);
    if (!pair || pair === "USDT") continue;
    try {
      const r = await fetch(`${BN}/klines?symbol=${pair}&interval=1d&limit=${DEEP + 3}`);
      if (r.ok) {
        const k = await r.json();
        const last = k.length && +k[k.length - 1][4];
        if (last > 0 && now > 0 && Math.abs(last / now - 1) <= 0.05 && k.length >= PERIOD) {
          for (const row2 of k) {
            const day = Math.floor(row2[0] / DAY);
            if (day < today) put(id, day, +row2[1]);
          }
          Object.assign(hist[id], { full: true, deep: true, src: "binance", open: true });
          bn++;
        }
      }
    } catch (_) {
    }
    await sleep(120);
  }
  need = ids.concat(extras).filter((id) => !ready(id));
  log("alt season:", bn, "from Binance,", need.length, "left for CoinMarketCap");
  const cmcOf = new Map(all.filter((r) => r && r.cmc != null).map((r) => [r.id, r.cmc]));
  for (const id of need.slice(0, 25)) {
    if (Date.now() > histBudget) {
      log("alt season: out of time — the rest next run");
      break;
    }
    const cid = cmcOf.get(id);
    if (cid == null || !CMC_KEY) continue;
    const d = await cmcRaw(`/v2/cryptocurrency/ohlcv/historical?id=${cid}&time_period=daily&count=${DEEP + 2}&convert=USD`);
    if (!d) continue;
    const q = d.quotes || d[cid] && d[cid].quotes || [];
    for (const x of q) {
      const t = Date.parse(x.time_open), v = x.quote && x.quote.USD && +x.quote.USD.open;
      if (t > 0 && v > 0 && Math.floor(t / DAY) < today) put(id, Math.floor(t / DAY), v);
    }
    {
      const h = hist[id] || (hist[id] = { d: {} });
      Object.assign(h, { full: true, deep: true, src: "cmc" });
    }
  }
  for (const id of Object.keys(hist)) {
    if (!ids.includes(id) && !extras.includes(id)) {
      delete hist[id];
      continue;
    }
    for (const k of Object.keys(hist[id].d)) if (+k < today - KEEP_DAYS) delete hist[id].d[k];
  }
  fs.writeFileSync(HIST, JSON.stringify(hist));
  const CAPS = path.join(OUT, "caps.json");
  let caps = {};
  try {
    caps = JSON.parse(fs.readFileSync(CAPS, "utf8"));
  } catch (_) {
  }
  if ((!caps.tether || caps.tether.at !== today) && CMC_KEY) {
    try {
      const dd = await cmcRaw("/v2/cryptocurrency/quotes/historical?id=825&interval=daily&count=365&convert=USD"), d = {};
      const q = dd && (dd.quotes || dd["825"] && dd["825"].quotes) || [];
      for (const x of q) {
        const t = Date.parse(x.timestamp), v = x.quote && x.quote.USD && +x.quote.USD.market_cap;
        if (t > 0 && v > 0) d[Math.floor(t / DAY)] = Math.round(v);
      }
      if (Object.keys(d).length > 30) {
        caps.tether = { at: today, d };
        fs.writeFileSync(CAPS, JSON.stringify(caps));
        log("usdt caps (CoinMarketCap):", Object.keys(d).length, "days");
      } else log("usdt caps: CoinMarketCap gave", Object.keys(d).length, "days");
    } catch (e) {
      log("usdt caps:", e.message);
    }
  }
  try {
    altPage(hist, btc, alts, extras, mineSym, today, glob, all, (caps.tether || {}).d || {}, official, !!(order && order.length));
  } catch (e) {
    log("alt page:", e.message);
  }
  const ch = (id) => chg(hist, id, today, PERIOD);
  const b90 = ch("bitcoin");
  const have = alts.map((c) => ch(c.id)).filter((v) => v != null);
  if (b90 == null || have.length < 50) {
    log("alt season: warming up", have.length, "/", alts.length);
    return { ready: false, have: have.length, n: alts.length, period: "90d" };
  }
  const beat = have.filter((v) => v > b90).length, value = Math.round(beat / have.length * 100);
  log("alt season 90d:", value, `(${beat}/${have.length})`);
  return { value, beat, n: have.length, btc90: +b90.toFixed(2), period: "90d", ready: have.length >= alts.length * 0.9, have: have.length, label: seasonLabel(value) };
}
const seasonLabel = (v) => v >= 75 ? "Altcoin Season" : v <= 25 ? "Bitcoin Season" : v >= 50 ? "Leaning Altcoins" : "Leaning Bitcoin";
function chg(hist, id, day, per) {
  const d = hist[id] && hist[id].d;
  if (!d || !d[day]) return null;
  const t = day - per, then = d[t] || d[t - 1] || d[t + 1];
  return then ? (d[day] / then - 1) * 100 : null;
}
const TG_FILE = path.join(OUT, "tgsig.json");
const TGPX_FILE = path.join(OUT, "tgpx.json");
const GATE_SPOT = process.env.GATE_SPOT || "https://api.gateio.ws/api/v4/spot";
async function tgPrices() {
  const get2 = async (u) => {
    const r = await fetch(u);
    if (!r.ok) throw new Error(u.split("?")[0].split("/").pop() + " " + r.status);
    return r.json();
  };
  const day = await get2(BN + "/ticker/24hr?type=MINI"), bn = {}, now = Date.now(), r6 = (x) => +(+x).toPrecision(6);
  let trading = null, out = 0;
  try {
    const ex = await get2(BN + "/exchangeInfo"), sy = ex && Array.isArray(ex.symbols) ? ex.symbols : [];
    if (sy.length > 100) trading = new Set(sy.filter((x) => x.status === "TRADING").map((x) => x.symbol));
    else log("tg prices: exchangeInfo gave", sy.length, "symbols");
  } catch (e) {
    log("tg prices: exchangeInfo", e.message);
  }
  let ethbtc = null;
  for (const t of Array.isArray(day) ? day : []) {
    if (t.symbol === "ETHBTC" && +t.lastPrice > 0) ethbtc = r6(t.lastPrice);
    if (!/USDT$/.test(t.symbol) || !(+t.lastPrice > 0) || !(+t.volume > 0)) continue;
    if (trading ? !trading.has(t.symbol) : +t.closeTime > 0 && now - t.closeTime > 6 * 36e5) {
      out++;
      continue;
    }
    bn[t.symbol.slice(0, -4)] = [r6(t.lastPrice), +t.openPrice > 0 ? +((t.lastPrice / t.openPrice - 1) * 100).toFixed(2) : null, null];
  }
  const syms = Object.keys(bn), utc = new Date(now).toISOString().slice(0, 10);
  for (let i = 0; i < syms.length; i += 100) {
    try {
      const j = await get2(`${BN}/ticker/tradingDay?type=MINI&symbols=${encodeURIComponent(JSON.stringify(syms.slice(i, i + 100).map((x) => x + "USDT")))}`);
      for (const t of Array.isArray(j) ? j : []) {
        const S = String(t.symbol).slice(0, -4);
        if (bn[S] && +t.openPrice > 0) bn[S][2] = r6(t.openPrice);
      }
    } catch (e) {
      log("tg prices: tradingDay", e.message);
    }
    await sleep(150);
  }
  for (let i = 0; i < syms.length; i += 100) {
    try {
      const j = await get2(`${BN}/ticker?windowSize=7d&type=MINI&symbols=${encodeURIComponent(JSON.stringify(syms.slice(i, i + 100).map((x) => x + "USDT")))}`);
      for (const t of Array.isArray(j) ? j : []) {
        const S = String(t.symbol).slice(0, -4);
        if (bn[S] && +t.openPrice > 0 && +t.lastPrice > 0) bn[S][3] = +((t.lastPrice / t.openPrice - 1) * 100).toFixed(2);
      }
    } catch (e) {
      log("tg prices: 7d", e.message);
    }
    await sleep(150);
  }
  const gt = {};
  try {
    for (const t of await get2(GATE_SPOT + "/tickers")) {
      const m = /^([A-Z0-9]+)_USDT$/.exec(t.currency_pair || "");
      if (!m || bn[m[1]] || !(+t.last > 0) || !(+t.quote_volume > 0)) continue;
      gt[m[1]] = [r6(t.last), t.change_percentage != null && t.change_percentage !== "" ? +(+t.change_percentage).toFixed(2) : null];
    }
  } catch (e) {
    log("tg prices: Gate", e.message);
  }
  const mid = Math.floor(now / DAY) * DAY / 1e3, gOnly = [...new Set(Object.values(appCoins()))].filter((S) => gt[S]).slice(0, 60);
  let gc = 0;
  for (const S of gOnly) {
    try {
      const k = await get2(`${GATE_SPOT}/candlesticks?currency_pair=${S}_USDT&interval=1d&limit=1`), c = Array.isArray(k) && k[k.length - 1];
      if (c && +c[0] === mid && +c[5] > 0) {
        gt[S][2] = r6(c[5]);
        gc++;
      }
    } catch (_) {
    }
    await sleep(120);
  }
  if (gOnly.length) log("tg prices: Gate 00:00 close for", gc, "of", gOnly.length, "app coins");
  if (syms.length < 100) {
    log("tg prices: Binance gave", syms.length, "pairs — the last file stays");
    return;
  }
  fs.writeFileSync(TGPX_FILE, JSON.stringify({ v: 1, at: new Date(now).toISOString(), day: utc, bn, gt, ethbtc }));
  log("tg prices:", syms.length, "Binance (7 d for " + syms.filter((S) => bn[S][3] != null).length + "; " + out + " not trading left out" + (trading ? "" : ", by their last update — no exchangeInfo") + ") ·", Object.keys(gt).length, "Gate · ETH/BTC", ethbtc);
}
async function tgStrength(all, order) {
  const today = Math.floor(Date.now() / DAY);
  let old = null;
  try {
    old = JSON.parse(fs.readFileSync(TG_FILE, "utf8"));
  } catch (_) {
  }
  if (old && old.v === 1 && old.day === today - 1) {
    log("tg strength: up to date");
    return;
  }
  const M = appMarket(), mine = appCoins(), byId = Object.fromEntries(all.map((c) => [c.id, c]));
  const top = (order && order.length ? order : all.filter((c) => !M.isExcluded(c))).slice(0, 100).map((c) => c.id);
  const ids = [...new Set(["bitcoin", ...top, ...Object.keys(mine)])];
  const three = (d) => {
    const c = d[today - 1];
    if (!(c > 0)) return null;
    const at = (k) => d[today - 1 - k] || d[today - 2 - k] || d[today - k];
    return [7, 30, PERIOD].map((k) => {
      const t = at(k);
      return t > 0 ? +((c / t - 1) * 100).toFixed(2) : null;
    });
  };
  const p = {};
  let btc = null, asked = 0;
  for (const id of ids) {
    const sym = String(byId[id] && byId[id].sym || mine[id] || "").toUpperCase().replace(/[^A-Z0-9]/g, ""), now = byId[id] && byId[id].price;
    if (!sym || /^(USDT|USDC|FDUSD|DAI|USD1)$/.test(sym)) continue;
    try {
      asked++;
      const r = await fetch(`${BN}/klines?symbol=${sym}USDT&interval=1d&limit=${PERIOD + 4}`);
      if (!r.ok) continue;
      const k = await r.json();
      if (!Array.isArray(k) || k.length < PERIOD + 1) continue;
      const lastClose = +k[k.length - 1][4];
      if (now > 0 && !(Math.abs(lastClose / now - 1) <= 0.05)) continue;
      const d = {};
      for (const row2 of k) {
        const day = Math.floor(row2[0] / DAY);
        if (day < today) d[day] = +row2[1];
      }
      const v = three(d);
      if (!v || v[1] == null || v[2] == null) continue;
      if (id === "bitcoin") btc = v;
      else p[id] = v;
    } catch (_) {
    }
    await sleep(120);
  }
  if (!btc) {
    log("tg strength: no Bitcoin candles — the last file stays");
    return;
  }
  fs.writeFileSync(TG_FILE, JSON.stringify({ v: 1, day: today - 1, src: "binance", btc, p }));
  log("tg strength:", Object.keys(p).length, "coins from Binance (of", asked - 1, "asked)");
}
const ALT_FILE = path.join(OUT, "alt.json");
function altPage(hist, btc, alts, extras, mineSym, today, glob, all, usdtCap, official, cmcList) {
  let old = {};
  try {
    old = JSON.parse(fs.readFileSync(ALT_FILE, "utf8"));
  } catch (_) {
  }
  const r2 = (v) => v == null ? null : Math.round(v * 100) / 100;
  const at = (day, per) => {
    const b = chg(hist, "bitcoin", day, per);
    if (b == null) return null;
    const v = alts.map((c) => chg(hist, c.id, day, per)).filter((x) => x != null);
    if (v.length < 50) return null;
    const s = v.slice().sort((x, y) => x - y), med = s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
    return { beat: v.filter((x) => x > b).length, n: v.length, btc: r2(b), med: r2(med) };
  };
  const idx = [];
  for (let day = today - 365; day <= today; day++) {
    const a = at(day, PERIOD);
    if (a) idx.push([day, Math.round(a.beat / a.n * 100), a.n, a.btc]);
  }
  const live = old.live || {}, now = at(today, PERIOD);
  if (now) live[today] = [official != null ? official : Math.round(now.beat / now.n * 100), now.n, now.btc];
  else if (official != null) live[today] = [official, 100, null];
  for (const k of Object.keys(live)) if (+k < today - 400) delete live[k];
  const ethbtc = [];
  for (let day = today - 365; day <= today; day++) {
    const e = hist.ethereum && hist.ethereum.d[day], b = hist.bitcoin && hist.bitcoin.d[day];
    if (e > 0 && b > 0) ethbtc.push([day, +(e / b).toPrecision(5)]);
  }
  const domEst = [], usdtEst = [];
  if (glob && glob.mcap > 0 && btc && btc.mcap > 0) {
    const caps = all.filter((c) => c.mcap > 0 && c.price > 0 && hist[c.id]);
    const usdtNow = (all.find((c) => c.id === "tether") || {}).mcap || 0;
    const rest = glob.mcap - caps.reduce((s, c) => s + c.mcap, 0) - usdtNow;
    const p = (c, day) => {
      const d = hist[c.id].d;
      return d[day] || d[day - 1] || d[day + 1] || null;
    };
    const uc = (day) => usdtCap[day] || usdtCap[day - 1] || usdtCap[day + 1] || null;
    for (let day = today - 365; day <= today; day++) {
      const pb = p(btc, day);
      if (!pb) continue;
      const b = btc.mcap * pb / btc.price, u = day === today ? usdtNow : uc(day);
      const tot = rest + (u || usdtNow) + caps.reduce((s, c) => {
        const v = p(c, day);
        return s + (v ? c.mcap * v / c.price : c.mcap);
      }, 0);
      if (!(tot > 0)) continue;
      domEst.push([day, b / tot * 100]);
      if (u && usdtNow) usdtEst.push([day, u / tot * 100]);
    }
    const pin = (arr, real) => {
      const last = arr[arr.length - 1], k = last && real > 0 ? real / last[1] : 1;
      arr.forEach((r) => {
        r[1] = r2(r[1] * k);
      });
    };
    pin(domEst, glob.dom && glob.dom.btc);
    pin(usdtEst, glob.dom && glob.dom.usdt);
  }
  const dom = old.dom || {}, domUsdt = old.domUsdt || {};
  if (glob && glob.dom && glob.dom.btc > 0) dom[today] = r2(glob.dom.btc);
  if (glob && glob.dom && glob.dom.usdt > 0) domUsdt[today] = r2(glob.dom.usdt);
  for (const o of [dom, domUsdt]) for (const k of Object.keys(o)) if (+k < today - 400) delete o[k];
  const three = (id) => [7, 30, PERIOD].map((p) => r2(chg(hist, id, today, p)));
  const closed3 = (id) => [7, 30, PERIOD].map((p) => r2(chg(hist, id, today - 1, p)));
  const closedP = {};
  for (const id of [...alts.map((c) => c.id), ...extras]) {
    const p3 = closed3(id);
    if (p3[1] != null && p3[2] != null) closedP[id] = p3;
  }
  const closedBtc = closed3("bitcoin");
  const page = { updated: (new Date()).toISOString(), today, idx, live, ethbtc, dom, domEst, domUsdt, usdtEst, official: official != null ? official : null, own: now ? Math.round(now.beat / now.n * 100) : null, list: cmcList ? "cmc" : "coingecko", breadth: { 7: at(today, 7), 30: at(today, 30), 90: now }, btc: three("bitcoin"), coins: alts.map((c) => ({ id: c.id, sym: c.sym, name: c.name, img: c.img, rank: c.rank, p: three(c.id) })), mine: Object.fromEntries(extras.map((id) => [id, three(id)]).filter(([, p]) => p.some((v) => v != null))), closed: closedBtc[1] != null && closedBtc[2] != null ? { day: today - 1, btc: closedBtc, p: closedP } : null };
  fs.writeFileSync(ALT_FILE, JSON.stringify(page));
  log("alt page:", idx.length, "days of the index,", Object.keys(page.mine).length, "of your coins outside the top 100");
}
const CMC_GLOBAL_KEEP_MS = 6 * 36e5;
function keepCmcGlobal(snap, old) {
  const og = old && old.global, at = Date.parse(old && old.parts && old.parts.dom || 0) || 0, age = Date.now() - at;
  if (!og || og.src !== "cmc" || !(og.mcap > 0) || !(age >= 0 && age < CMC_GLOBAL_KEEP_MS)) return false;
  const cg = snap.global;
  if (cg && cg !== og && cg.src !== "cmc" && cg.mcap > 0) {
    const c0 = og.cg || {}, k = c0.mcap > 0 ? cg.mcap / c0.mcap : 1;
    snap.global = { ...og, mcap: og.mcap * k, vol: c0.vol > 0 && cg.vol > 0 ? og.vol * (cg.vol / c0.vol) : og.vol, mcapCh24: og.mcapCh24 != null ? ((1 + og.mcapCh24 / 100) * k - 1) * 100 : cg.mcapCh24, coins: cg.coins || og.coins || null, cg: { mcap: cg.mcap, vol: cg.vol, ch: cg.mcapCh24 }, kept: true };
  } else snap.global = { ...og, kept: true };
  snap.parts.dom = old.parts.dom;
  log("total market cap and dominance: CoinMarketCap no answer — its last numbers kept (" + Math.round(age / 6e4) + " min old), moved with CoinGecko's total:", Math.round(snap.global.mcap / 1e9) + "B", "ch24", +(+snap.global.mcapCh24).toFixed(2), "BTC", snap.global.dom && snap.global.dom.btc);
  return true;
}
main().catch((e) => {
  console.error(e);
  process.exit(0);
});
