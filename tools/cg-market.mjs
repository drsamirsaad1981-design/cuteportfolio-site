import { CG_TOP_N } from "./cg-size.mjs";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { STOCK_NAME, edge } from "./cmc-market.mjs";
const CG_BASE = process.env.CG_PRO || "https://pro-api.coingecko.com/api/v3";
const TOKEN_STOCK_CATS = ["tokenized-stock", "xstocks-ecosystem", "bstocks-ecosystem", "robinhood-chain-stocks-ecosystem", "tokenized-pre-ipo-stocks"];
const BSTOCKS_CAT = "bstocks-ecosystem";
const PEG_CATS = ["stablecoins"];
const FUND_CATS = ["tokenized-treasury", "tokenized-treasury-bills", "tokenized-private-credit"];
const FUND_CAT_RX = /tokeni[sz]ed[- ](us[- ])?(treasur|funds?\b|bonds?\b|credit|private|money)|\bt-?bills?\b|\bt-?bonds?\b|money[- ]?market[- ]funds?\b/i;
const FUND_CAT_NOT = /stable|backed|compan|reserve|dao|lending|protocol|ecosystem|governance|launchpad|portfolio|\bgold\b|stocks?\b/i;
const FUND_CAT_MAX = 6;
function fundCats(cats, max = FUND_CAT_MAX) {
  if (!Array.isArray(cats) || !cats.length) return { ids: FUND_CATS.slice(), explicit: FUND_CATS.slice(), rule: [], matched: [], missing: [], listed: false };
  const listed = new Set(), out = [];
  for (const c of cats) if (c && c.id) listed.add(String(c.id));
  const matched = [];
  for (const c of cats) {
    if (!c || !c.id) continue;
    const id = String(c.id), name = String(c.name || "");
    if (FUND_CATS.includes(id)) continue;
    const hay = id + " " + name;
    if (FUND_CAT_RX.test(hay) && !FUND_CAT_NOT.test(hay) && !matched.includes(id)) matched.push(id);
  }
  for (const id of FUND_CATS) if (listed.has(id)) out.push(id);
  for (const id of matched) if (!out.includes(id)) out.push(id);
  const ids = out.slice(0, max);
  return { ids, explicit: ids.filter((id) => FUND_CATS.includes(id)), rule: ids.filter((id) => !FUND_CATS.includes(id)), matched, missing: FUND_CATS.filter((id) => !listed.has(id)), listed: true };
}
const FUND_ALWAYS = /^(FIGR_HELOC)$/;
const FUND_SYM = /^(BUIDL|USYC|USTB|USTBL|OUSG|JTRSY|JAAA|EUTBL|BENJI|FOBXX|TBILL|STBT|WTGXX|VBILL|ACRED|XEVT|FIGR_HELOC)$/;
const FUND_NAME = /treasur(y|ies)|\bt-?bills?\b|money market|government securities|liquidity fund|\bclo\b|private credit|home equity|\bheloc\b|institutional digital/i;
const PAGES = Math.max(4, Math.ceil(CG_TOP_N * 1.25 / 250)), PER = 250, CAT_PAGES = 3, MIN_VISIBLE = CG_TOP_N, MAX_PAGES = PAGES + 1, TOP_N = 150, TOP_VISIBLE = 100;
const BUDGET = PAGES + 3 + CAT_PAGES + (TOKEN_STOCK_CATS.length - 2) + CAT_PAGES * PEG_CATS.length + FUND_CAT_MAX + (MAX_PAGES - PAGES) + 1;
const H = 36e5;
const DAY = 864e5;
const p6 = (v) => +(+v).toPrecision(6);
const r2 = (v) => Math.round(v * 1e3) / 1e3;
const num = (v) => v === null || v === void 0 || v === "" || !isFinite(+v) ? null : +v;
const https = (u) => /^https:\/\/[^\s"'<>]+$/.test(String(u || "")) ? String(u) : "";
const MARKETS = (q) => `/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=${PER}&sparkline=true&price_change_percentage=24h,7d,30d${q}`;
const MAX_WAIT = 6e4, DEADLINE = 9e4, REQ_TIMEOUT = 15e3;
import { fngNow } from "./cg-fng.mjs";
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
      const wait = Math.min(ra > 0 ? ra * 1e3 : [2e3, 8e3, 2e4, 2e4][i], maxWait - c.waited, deadline - (now() - t0));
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
function flatCg(c, band) {
  const sp = (c && c.sparkline_in_7d && c.sparkline_in_7d.price || []).filter((v) => v > 0);
  if (sp.length < 20) return false;
  let lo = Infinity, hi = 0;
  for (const v of sp) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return hi / lo - 1 < band;
}
function isFundCg(c, ids, rule = null, isPeg = null) {
  if (!c) return "";
  if (ids && ids.has(String(c.id))) return "category";
  if (rule && rule.has(String(c.id)) && flatCg(c, 0.03) && !(isPeg && isPeg(c))) return "rule";
  const sym = String(c.symbol || "").toUpperCase(), nm = String(c.name || "");
  const line = (c.sparkline_in_7d && c.sparkline_in_7d.price || []).filter((v) => v > 0);
  if (FUND_SYM.test(sym)) {
    if (FUND_ALWAYS.test(sym) || flatCg(c, 0.03)) return "ticker";
    if (line.length < 20) {
      const ch24 = num(c.price_change_percentage_24h_in_currency ?? c.price_change_percentage_24h), ch7 = num(c.price_change_percentage_7d_in_currency);
      if (ch24 != null && Math.abs(ch24) < 1 && (ch7 == null || Math.abs(ch7) < 2)) return "ticker";
    }
  }
  if (FUND_NAME.test(nm) && flatCg(c, 0.03)) return "name";
  return "";
}
function pegNear(c, eur) {
  const p = num(c && c.current_price), ch24 = num(c && (c.price_change_percentage_24h_in_currency ?? c.price_change_percentage_24h)), ch7 = num(c && c.price_change_percentage_7d_in_currency);
  if (!(p > 0)) return false;
  const near = Math.abs(p - 1) <= 0.02 || eur > 0 && Math.abs(p / eur - 1) <= 0.02;
  return near && (ch24 == null || Math.abs(ch24) < 1) && (ch7 == null || Math.abs(ch7) < 2) && flatCg(c, 0.015);
}
function eurRate(raw, pegIds) {
  const a = (raw || []).filter((c) => c && pegIds && pegIds.has(String(c.id)) && /^EUR/i.test(String(c.symbol || "")) && c.current_price >= 1 && c.current_price <= 1.4).map((c) => +c.current_price).sort((x, y) => x - y);
  return a.length ? a[Math.floor(a.length / 2)] : null;
}
function visibleRow(r, M) {
  return !!r && !r.peg && !(M && M.isStable && M.isStable(r)) && !(M && M.isTokenStock && M.isTokenStock(r));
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
  return cats.filter((c) => c && c.id && +c.market_cap >= 5e8 && isFinite(+c.market_cap_change_24h)).sort((a, b) => b.market_cap - a.market_cap).slice(0, 120).map((c) => ({ id: String(c.id), name: String(c.name || c.id).slice(0, 60), mcap: Math.round(+c.market_cap), ch24: +(+c.market_cap_change_24h).toFixed(2), syms: (c.top_3_coins_id || []).map((i) => sym.get(i)).filter(Boolean).slice(0, 3), src: "cg" }));
}
async function daySet(api, st0, cats0, nowMs, extra, known, log = () => {
}, { pages = CAT_PAGES, max = Infinity, name = "set" } = {}) {
  let cats = known ? cats0.filter((c) => known.has(c)) : cats0;
  const skipped = known ? cats0.filter((c) => !known.has(c)) : [];
  const st = st0 && Array.isArray(st0.ids) ? st0 : { at: 0, tried: 0, ids: [] };
  let ids = new Set(st.ids), out, okN = 0;
  if (!(nowMs - (st.at || 0) < DAY) && !(nowMs - (st.tried || 0) < H)) {
    if (cats.length > max) {
      if (max < 1) {
        log("cg:", name, "— no budget left: not asked, the old set kept");
        return { st: { at: st.at || 0, tried: nowMs, ids: [], asked: 0, ok: 0 }, ids };
      }
      log("cg:", name, "— the budget holds", max, "of", cats.length, "categories; left out today:", cats.slice(max).join(", "));
      cats = cats.slice(0, max);
    }
    const fresh = new Set();
    let all = true;
    for (const cat of cats) {
      let ok = true;
      for (let pg = 1; pg <= pages; pg++) {
        const a = await api.get(`/coins/markets?vs_currency=usd&category=${encodeURIComponent(cat)}&per_page=${PER}&page=${pg}`);
        if (!Array.isArray(a)) {
          ok = false;
          break;
        }
        for (const c of a) if (c && c.id) fresh.add(String(c.id));
        if (a.length < PER) break;
        if (pg === pages && pages < CAT_PAGES) log("cg:", name, "— a full first page:", cat, "may hold more (one page kept)");
      }
      if (ok) okN++;
      else all = false;
    }
    if (extra) {
      if (Array.isArray(extra)) {
        for (const c of extra) if (c && c.id) fresh.add(String(c.id));
      } else all = false;
    }
    if (all) {
      ids = fresh;
      out = { at: nowMs, tried: nowMs, ids: [] };
    } else {
      for (const x of fresh) ids.add(x);
      out = { at: st.at || 0, tried: nowMs, ids: [] };
    }
    out.asked = cats.length;
    out.ok = okN;
    if (skipped.length) log("cg: category ids not in CoinGecko's list — skipped:", skipped.join(", "));
  } else out = { at: st.at || 0, tried: st.tried || 0, ids: [] };
  if (Array.isArray(extra)) {
    for (const c of extra) if (c && c.id) ids.add(String(c.id));
  }
  return { st: out, ids };
}
async function marketStep({ api, M = null, state = {}, known = new Map(), oldStocks = [], nowMs = Date.now(), log = () => {
} }) {
  state = { ...state || {} };
  const out = { rows: [], top: [], big: [], stocks: [], funds: [], global: null, sectors: null, fngNow: null, state, n: {} };
  const raw = [];
  let pages = 0, full = true;
  for (let p = 1; p <= PAGES; p++) {
    const a = await api.get(MARKETS(`&page=${p}`));
    if (!Array.isArray(a)) {
      log("cg: page", p, "no answer");
      full = false;
      break;
    }
    raw.push(...a);
    pages = p;
    if (a.length < PER) {
      full = false;
      break;
    }
  }
  const g = await api.get("/global");
  const cats = await api.get("/coins/categories?order=market_cap_desc");
  const bs = await api.get(MARKETS(`&category=${BSTOCKS_CAT}&page=1`));
  const knownCats = Array.isArray(cats) && cats.length ? new Set(cats.map((c) => c && String(c.id)).filter(Boolean)) : null;
  const S = await daySet(api, state.stocks, TOKEN_STOCK_CATS.filter((c) => c !== BSTOCKS_CAT), nowMs, bs, knownCats, log);
  const P = await daySet(api, state.pegs, PEG_CATS, nowMs, null, knownCats, log);
  const fc = fundCats(cats);
  if (fc.listed) log("cg: fund categories chosen from CoinGecko's list:", fc.ids.length, "·", fc.ids.join(", ") || "(none)", "· by the rule", fc.matched.length);
  if (fc.missing.length) log("cg: category ids not in CoinGecko's list — skipped:", fc.missing.join(", "));
  const room = () => api.budget - api.calls - 1;
  const F = await daySet(api, state.funds, fc.explicit, nowMs, null, knownCats, log, { pages: 1, max: room(), name: "funds" });
  const R = await daySet(api, state.fundsRule, fc.rule, nowMs, null, knownCats, log, { pages: 1, max: room(), name: "fund rule" });
  for (const [k, x] of [["stocks", S], ["pegs", P], ["funds", F], ["fundsRule", R]]) {
    if (x.st.asked != null) log("cg:", k, "categories", x.st.ok, "of", x.st.asked, "answered");
    delete x.st.asked;
    delete x.st.ok;
    x.st.ids = [...x.ids].sort();
    state[k] = x.st;
  }
  const byName = M && M.isTokenStock ? M.isTokenStock : null;
  const build = () => {
    const seen = new Set(), eur = eurRate(raw, P.ids), rows = [], funds = [], by = { category: 0, rule: 0, ticker: 0, name: 0 };
    let stocksOut = 0, fundsOut = 0, pegs = 0;
    const isPeg = (c) => P.ids.has(String(c.id)) || pegNear(c, eur);
    for (const c of raw) {
      if (!c || !c.id || seen.has(c.id)) continue;
      seen.add(c.id);
      if (isTokenStockCg(c, S.ids, byName)) {
        stocksOut++;
        continue;
      }
      const why = isFundCg(c, F.ids, R.ids, isPeg);
      if (why) {
        fundsOut++;
        by[why]++;
        if (funds.length < 100) funds.push({ id: String(c.id), sym: String(c.symbol || "").toUpperCase(), name: String(c.name || "").slice(0, 80), rank: num(c.market_cap_rank), why });
        continue;
      }
      const r = cgRow(c, known.get(String(c.id)));
      if (!(M && M.PEG_NOT && M.PEG_NOT.indexOf(r.id) > -1) && (P.ids.has(String(c.id)) || M && M.isStable && M.isStable(r) || pegNear(c, eur))) {
        r.peg = true;
        pegs++;
      }
      rows.push(r);
    }
    return { rows, funds, by, stocksOut, fundsOut, pegs, visible: rows.filter((r) => visibleRow(r, M)).length };
  };
  let b = build();
  if (b.visible < MIN_VISIBLE && full && pages === PAGES) {
    for (let p = PAGES + 1; p <= MAX_PAGES; p++) {
      const a = await api.get(MARKETS(`&page=${p}`));
      if (!Array.isArray(a)) {
        log("cg: page", p, "no answer");
        break;
      }
      raw.push(...a);
      pages = p;
      if (a.length < PER) break;
    }
    b = build();
  }
  out.rows = b.rows;
  out.funds = b.funds;
  let cut = Math.min(TOP_N, out.rows.length), seenV = 0;
  for (let i = 0; i < out.rows.length; i++) {
    if (visibleRow(out.rows[i], M)) seenV++;
    if (seenV >= TOP_VISIBLE) {
      cut = Math.max(cut, i + 1);
      break;
    }
  }
  out.top = out.rows.slice(0, cut);
  out.big = out.rows.slice(100);
  if (Array.isArray(bs)) {
    const was = new Map((oldStocks || []).map((r) => [r.sym, r.id]));
    out.stocks = bs.filter((c) => c && num(c.current_price) > 0).map((c) => cgStock(c, was.get(String(c.symbol || "").toUpperCase()))).sort((a, b2) => (b2.mcap || 0) - (a.mcap || 0)).slice(0, 300);
  }
  out.global = g ? cgGlobal(g, out.rows, M && M.isExcluded ? (r) => r.peg || M.isExcluded(r) : (r) => r.peg) : null;
  out.sectors = cgSectors(cats, out.rows);
  out.fngNow = fngNow(g);
  const ages = raw.slice(0, 100).map((c) => nowMs - Date.parse(c && c.last_updated)).filter((v) => v >= 0).sort((a, b2) => a - b2);
  const ageMin = ages.length ? Math.round(ages[Math.floor(ages.length / 2)] / 6e4) : null;
  out.n = { raw: raw.length, pages, rows: out.rows.length, visible: b.visible, top: out.top.length, stocksOut: b.stocksOut, fundsOut: b.fundsOut, pegs: b.pegs, stocks: out.stocks.length, sectors: out.sectors ? out.sectors.length : 0, global: !!out.global, stockIds: S.ids.size, pegIds: P.ids.size, fundIds: F.ids.size, fundRuleIds: R.ids.size, fundsBy: b.by, ageMin };
  log("cg: rows", out.rows.length, "· shown by the app", b.visible, "· tokenized stocks left out", b.stocksOut, "· fund shares left out", b.fundsOut, "· pegs tagged", b.pegs, "· pages", pages, "· bStocks", out.stocks.length, "· sectors", out.n.sectors, "· totals", out.global ? "yes" : "no", "· last update of the top 100, median", ageMin, "min ago");
  log("cg: fund shares left out by reason — category", b.by.category, "· rule", b.by.rule, "· ticker", b.by.ticker, "· name", b.by.name);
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
  const snap = { updated: now, src: "cg", global: r.global, top: r.top, stocks: r.stocks, sectors: r.sectors, funds: r.funds, parts: { top: now, ...r.stocks.length ? { stocks: now } : {}, ...r.global ? { dom: now } : {}, ...r.sectors ? { sectors: now } : {} }, calls: api.calls, n: r.n };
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
  FUND_ALWAYS,
  FUND_CATS,
  FUND_CAT_MAX,
  FUND_CAT_NOT,
  FUND_CAT_RX,
  FUND_NAME,
  FUND_SYM,
  MAX_PAGES,
  MAX_WAIT,
  MIN_VISIBLE,
  PAGES,
  PEG_CATS,
  PER,
  REQ_TIMEOUT,
  TOKEN_STOCK_CATS,
  TOP_N,
  TOP_VISIBLE,
  appMarket,
  cgGlobal,
  cgRow,
  cgSectors,
  cgSpark,
  cgStock,
  client,
  eurRate,
  flatCg,
  fundCats,
  isFundCg,
  isTokenStockCg,
  knownFrom,
  marketStep,
  pegNear,
  shadow,
  visibleRow
};
