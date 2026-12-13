import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { STOCK_NAME, edge } from "./cmc-market.mjs";
const CG_BASE = process.env.CG_PRO || "https://pro-api.coingecko.com/api/v3";
const TOKEN_STOCK_CATS = ["tokenized-stock", "xstocks-ecosystem", "bstocks-ecosystem", "robinhood-chain-stocks-ecosystem", "tokenized-pre-ipo-stocks"];
const BSTOCKS_CAT = "bstocks-ecosystem";
const PAGES = 4, PER = 250, BUDGET = 16, CAT_PAGES = 3;
const H = 36e5;
const DAY = 864e5;
const p6 = (v) => +(+v).toPrecision(6);
const r2 = (v) => Math.round(v * 1e3) / 1e3;
const num = (v) => v === null || v === void 0 || v === "" || !isFinite(+v) ? null : +v;
const https = (u) => /^https:\/\/[^\s"'<>]+$/.test(String(u || "")) ? String(u) : "";
const MARKETS = (q) => `/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=${PER}&sparkline=true&price_change_percentage=24h,7d,30d${q}`;
const MAX_WAIT = 6e4, DEADLINE = 9e4, REQ_TIMEOUT = 15e3;
function client({ key = "", base = CG_BASE, fetchFn = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = () => {
}, budget = BUDGET, maxWait = MAX_WAIT, deadline = DEADLINE, timeout = REQ_TIMEOUT, now = () => Date.now() } = {}) {
  const t0 = now(), c = { calls: 0, refused: 0, waited: 0, budget };
  c.get = async (p, tries = 4) => {
    for (let i = 0; i < tries; i++) {
      if (c.calls >= c.budget) {
        log("cg: the run's budget is spent — skipped", p.split("?")[0]);
        return null;
      }
      if (now() - t0 > deadline) {
        log("cg: the run's time is up — skipped", p.split("?")[0]);
        return null;
      }
      c.calls++;
      let r = null;
      try {
        r = await fetchFn(base + p, { headers: { accept: "application/json", ...key ? { "x-cg-pro-api-key": key } : {} }, signal: AbortSignal.timeout(timeout) });
      } catch (_) {
        log("cg: network or timeout", p.split("?")[0]);
      }
      if (r && r.ok) {
        try {
          return await r.json();
        } catch (_) {
          log("cg: not JSON", p.split("?")[0]);
          return null;
        }
      }
      if (r && [400, 401, 403, 404, 422].includes(r.status)) {
        c.refused++;
        log("cg:", r.status, p.split("?")[0]);
        return null;
      }
      const ra = r && r.headers && typeof r.headers.get === "function" ? +r.headers.get("retry-after") : 0;
      const wait = Math.min(ra > 0 ? ra * 1e3 : [2e3, 8e3, 2e4, 2e4][i], maxWait - c.waited);
      if (r) log("cg: retry", r.status, p.split("?")[0]);
      if (i === tries - 1 || wait <= 0) {
        if (wait <= 0) log("cg: no waiting left this run —", p.split("?")[0]);
        return null;
      }
      c.waited += wait;
      await sleep(wait);
    }
    return null;
  };
  return c;
}
function cgSpark(sp, price) {
  sp = (Array.isArray(sp) ? sp : []).filter((v) => v > 0);
  if (!sp.length) return { spark: [], spark24: [] };
  const step = Math.max(1, Math.floor(sp.length / 42)), s = [];
  for (let i = (sp.length - 1) % step; i < sp.length; i += step) s.push(p6(sp[i]));
  const h = sp.slice(-25).map(p6);
  if (price > 0) {
    s[s.length - 1] = p6(price);
    h[h.length - 1] = p6(price);
  }
  return { spark: edge(s), spark24: edge(h) };
}
function cgRow(c, known) {
  const k = known || {}, price = num(c.current_price) || 0;
  const ch24 = num(c.price_change_percentage_24h_in_currency) ?? num(c.price_change_percentage_24h);
  return { id: String(c.id), cmc: k.cmc != null ? k.cmc : null, slug: k.slug || void 0, sym: String(c.symbol || "").toUpperCase(), name: c.name || "", img: https(c.image), rank: num(c.market_cap_rank) || null, price, mcap: num(c.market_cap) || 0, vol: num(c.total_volume) || 0, ch24, ch7: num(c.price_change_percentage_7d_in_currency), ch30: num(c.price_change_percentage_30d_in_currency), ...cgSpark(c.sparkline_in_7d && c.sparkline_in_7d.price, price), src: "cg" };
}
function isTokenStockCg(c, ids, byName) {
  const nm = c && c.name || "";
  return !!(c && ids && ids.has(String(c.id))) || STOCK_NAME.test(nm) || !!(byName && byName({ sym: c && c.symbol, name: nm }));
}
const sane = (v, max) => v != null && Math.abs(v) <= max ? v : null;
function cgStock(c, oldId) {
  const r = cgRow(c);
  return { id: oldId || r.id, cmc: null, slug: void 0, sym: r.sym, name: r.name, img: r.img, price: r.price, ch24: sane(r.ch24, 60), ch7: sane(r.ch7, 85), ch30: sane(r.ch30, 300), mcap: r.mcap || null, vol: r.vol || null, spark: r.spark, spark24: r.spark24, src: "cg" };
}
function cgGlobal(g, rows, isExcluded) {
  const d = g && g.data || g || {}, tot = num(d.total_market_cap && d.total_market_cap.usd);
  if (!(tot > 0)) return null;
  const pc = d.market_cap_percentage || {}, top = [];
  for (const r of rows || []) {
    if (/^(BTC|ETH|USDT)$/.test(r.sym) || isExcluded && isExcluded(r)) continue;
    const v = r.mcap / tot * 100;
    if (v > 0) top.push([r.sym, r2(v)]);
    if (top.length === 5) break;
  }
  const usdtRow = (rows || []).find((r) => r.id === "tether");
  return { mcap: tot, vol: num(d.total_volume && d.total_volume.usd), mcapCh24: num(d.market_cap_change_percentage_24h_usd), coins: num(d.active_cryptocurrencies), dom: { btc: r2(+pc.btc || 0), eth: r2(+pc.eth || 0), usdt: pc.usdt != null ? r2(+pc.usdt) : usdtRow ? r2(usdtRow.mcap / tot * 100) : 0 }, domTop: top, domSrc: "cg", src: "cg" };
}
function cgSectors(cats, rows) {
  if (!Array.isArray(cats)) return null;
  const sym = new Map((rows || []).map((r) => [r.id, r.sym]));
  return cats.filter((c) => c && c.id && +c.market_cap >= 5e8 && isFinite(+c.market_cap_change_24h)).sort((a, b) => b.market_cap - a.market_cap).slice(0, 120).map((c) => ({ id: String(c.id), name: String(c.name || c.id).slice(0, 60), mcap: Math.round(+c.market_cap), ch24: +(+c.market_cap_change_24h).toFixed(2), syms: (c.top_3_coins_id || []).map((i) => sym.get(i)).filter(Boolean).slice(0, 3) }));
}
async function marketStep({ api, M = null, state = {}, known = new Map(), oldStocks = [], nowMs = Date.now(), log = () => {
} }) {
  state = { ...state || {} };
  const out = { rows: [], top: [], big: [], stocks: [], global: null, sectors: null, state, n: {} };
  const raw = [];
  for (let p = 1; p <= PAGES; p++) {
    const a = await api.get(MARKETS(`&page=${p}`));
    if (!Array.isArray(a)) {
      log("cg: page", p, "no answer");
      break;
    }
    raw.push(...a);
    if (a.length < PER) break;
  }
  const g = await api.get("/global");
  const cats = await api.get("/coins/categories?order=market_cap_desc");
  const bs = await api.get(MARKETS(`&category=${BSTOCKS_CAT}&page=1`));
  const st = state.stocks && Array.isArray(state.stocks.ids) ? state.stocks : { at: 0, tried: 0, ids: [] };
  let ids = new Set(st.ids), fresh = null, okN = 0, asked = 0;
  if (!(nowMs - (st.at || 0) < DAY) && !(nowMs - (st.tried || 0) < H)) {
    fresh = new Set();
    let all = true;
    for (const cat of TOKEN_STOCK_CATS.filter((c) => c !== BSTOCKS_CAT)) {
      asked++;
      let ok = true;
      for (let pg = 1; pg <= CAT_PAGES; pg++) {
        const a = await api.get(`/coins/markets?vs_currency=usd&category=${encodeURIComponent(cat)}&per_page=${PER}&page=${pg}`);
        if (!Array.isArray(a)) {
          ok = false;
          break;
        }
        for (const c of a) if (c && c.id) fresh.add(String(c.id));
        if (a.length < PER) break;
      }
      if (ok) okN++;
      else all = false;
    }
    if (Array.isArray(bs)) {
      for (const c of bs) if (c && c.id) fresh.add(String(c.id));
    } else all = false;
    if (all) {
      ids = fresh;
      state.stocks = { at: nowMs, tried: nowMs, ids: [] };
    } else {
      for (const x of fresh) ids.add(x);
      state.stocks = { at: st.at || 0, tried: nowMs, ids: [] };
    }
    log("cg: token-stock categories", okN, "of", asked, "answered");
  } else state.stocks = { at: st.at || 0, tried: st.tried || 0, ids: [] };
  if (Array.isArray(bs)) {
    for (const c of bs) if (c && c.id) ids.add(String(c.id));
  }
  state.stocks.ids = [...ids].sort();
  const seen = new Set(), byName = M && M.isTokenStock ? M.isTokenStock : null;
  let stocksOut = 0;
  for (const c of raw) {
    if (!c || !c.id || seen.has(c.id)) continue;
    seen.add(c.id);
    if (isTokenStockCg(c, ids, byName)) {
      stocksOut++;
      continue;
    }
    out.rows.push(cgRow(c, known.get(String(c.id))));
  }
  out.top = out.rows.slice(0, 150);
  out.big = out.rows.slice(100);
  if (Array.isArray(bs)) {
    const was = new Map((oldStocks || []).map((r) => [r.sym, r.id]));
    out.stocks = bs.filter((c) => c && num(c.current_price) > 0).map((c) => cgStock(c, was.get(String(c.symbol || "").toUpperCase()))).sort((a, b) => (b.mcap || 0) - (a.mcap || 0)).slice(0, 300);
  }
  out.global = g ? cgGlobal(g, out.rows, M && M.isExcluded ? M.isExcluded : null) : null;
  out.sectors = cgSectors(cats, out.rows);
  const ages = raw.slice(0, 100).map((c) => nowMs - Date.parse(c && c.last_updated)).filter((v) => v >= 0).sort((a, b) => a - b);
  const ageMin = ages.length ? Math.round(ages[Math.floor(ages.length / 2)] / 6e4) : null;
  out.n = { raw: raw.length, rows: out.rows.length, stocksOut, stocks: out.stocks.length, sectors: out.sectors ? out.sectors.length : 0, global: !!out.global, stockIds: ids.size, ageMin };
  log("cg: rows", out.rows.length, "· tokenized stocks left out", stocksOut, "· bStocks", out.stocks.length, "· sectors", out.n.sectors, "· totals", out.global ? "yes" : "no", "· last update of the top 100, median", ageMin, "min ago");
  return out;
}
function appMarket(root) {
  const ctx = { window: {}, location: { hostname: "", pathname: "/" }, localStorage: { getItem() {
    return null;
  }, setItem() {
  } }, navigator: {}, fetch() {
  } };
  vm.runInNewContext(fs.readFileSync(path.join(root, "samsam-market.js"), "utf8"), ctx);
  return ctx.window.SamsamMarket;
}
const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch (_) {
    return null;
  }
};
function knownFrom(market, top500, idmap) {
  const k = new Map(), back = new Map(Object.entries(idmap && idmap.map || {}).map(([cmc, id]) => [String(id), +cmc]));
  for (const r of [...market && market.top || [], ...top500 && top500.top || []]) {
    if (!r || !r.id || /^cmc-/.test(r.id)) continue;
    if (!k.has(r.id)) k.set(r.id, { cmc: r.cmc != null ? r.cmc : back.get(r.id) ?? null, slug: r.slug });
  }
  for (const [id, cmc] of back) if (!k.has(id)) k.set(id, { cmc, slug: void 0 });
  return k;
}
async function shadow({ liveDir, shadowDir, key = process.env.CG_API_KEY || "", root, fetchFn = fetch, sleep, log = console.log, nowMs = Date.now(), budget = +process.env.CG_BUDGET || BUDGET } = {}) {
  if (!shadowDir) throw new Error("no shadow folder");
  const live = path.resolve(liveDir || "out", "m"), out = path.resolve(shadowDir);
  if (out === live || out.startsWith(path.resolve(liveDir || "out") + path.sep) || out === path.resolve(liveDir || "out")) throw new Error("the shadow folder must be outside the live snapshot");
  fs.mkdirSync(out, { recursive: true });
  const market = readJson(path.join(live, "market.json")), top500 = readJson(path.join(live, "top500.json")), idmap = readJson(path.join(live, "idmap.json"));
  const state = readJson(path.join(out, "cg-state.json")) || {};
  let M = null;
  try {
    M = appMarket(root || path.resolve(path.dirname(new URL(import.meta.url).pathname), ".."));
  } catch (e) {
    log("cg: the app's market rules could not be read —", String(e && e.message).slice(0, 80));
  }
  const api = client({ key, fetchFn, sleep, log, budget });
  const r = await marketStep({ api, M, state, known: knownFrom(market, top500, idmap), oldStocks: market && market.stocks || [], nowMs, log });
  const now = new Date(nowMs).toISOString();
  if (r.rows.length < 100) {
    log("cg: too few rows — nothing written (the kept state too)");
    return { ok: false, calls: api.calls, n: r.n };
  }
  fs.writeFileSync(path.join(out, "cg-state.json"), JSON.stringify(r.state));
  const snap = { updated: now, src: "cg", global: r.global, top: r.top, stocks: r.stocks, sectors: r.sectors, parts: { top: now, ...r.stocks.length ? { stocks: now } : {}, ...r.global ? { dom: now } : {}, ...r.sectors ? { sectors: now } : {} }, calls: api.calls, n: r.n };
  fs.writeFileSync(path.join(out, "cg-market.json"), JSON.stringify(snap));
  fs.writeFileSync(path.join(out, "cg-top1000.json"), JSON.stringify({ updated: now, from: 101, src: "cg", top: r.big }));
  log("cg: calls this run", api.calls, "· refused", api.refused);
  return { ok: true, calls: api.calls, n: r.n };
}
if (import.meta.url === "file://" + process.argv[1]) {
  const [mode, liveDir = "out", shadowDir = "out-shadow"] = process.argv.slice(2);
  if (mode !== "shadow" || process.env.CG_SHADOW !== "1") {
    console.log("usage: CG_SHADOW=1 node tools/cg-market.mjs shadow <liveDir> <shadowDir>");
    process.exit(mode === "shadow" ? 0 : 2);
  }
  try {
    await shadow({ liveDir, shadowDir });
  } catch (e) {
    console.log("cg shadow:", String(e && e.message).slice(0, 120));
  }
  process.exit(0);
}
export {
  BSTOCKS_CAT,
  BUDGET,
  CAT_PAGES,
  CG_BASE,
  DEADLINE,
  MAX_WAIT,
  PAGES,
  PER,
  REQ_TIMEOUT,
  TOKEN_STOCK_CATS,
  appMarket,
  cgGlobal,
  cgRow,
  cgSectors,
  cgSpark,
  cgStock,
  client,
  isTokenStockCg,
  knownFrom,
  marketStep,
  shadow
};
