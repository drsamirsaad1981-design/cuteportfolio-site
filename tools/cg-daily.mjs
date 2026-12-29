import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { pathToFileURL } from "node:url";
import { client } from "./cg-market.mjs";
import { CG_TOP_N } from "./cg-size.mjs";
import { VOL_FILE, VOL_START, volStep } from "./btc-vol.mjs";
import { stablesPlace, altPlace } from "./pillars.mjs";
import { seasonLabel } from "../samsam-core.js";
const DAILY_TTL = 86400, DUE_MIN = 30, LATE_H = 3;
const FAST_TRIES = 4, RETRY_GAP = 55 * 6e4, END_H = 23, DAY_CALLS = 3e3 + 4 * Math.max(0, CG_TOP_N - 500);
const ROUNDS_MIN = [30, 750], ROUND_CALLS = DAY_CALLS / ROUNDS_MIN.length;
const CLOSE_MIN = 0.95, CLOSE_ASKED = 0.9, CLOSE_MAIN = 500, CLOSE_TAIL = 0.75;
const PROBE_N = 12, PROBE_MISS = CG_TOP_N > 500 ? 1 : 0;
const ALT_DONE = 0.95;
const altDone = (have, answered, asked) => asked > 0 && answered >= asked * CLOSE_ASKED && have >= answered * ALT_DONE;
const PERIOD = 90, DEEP = 460, USDT_DAYS = 365, STABLE_DAYS = 403, STOCK_DAYS = 31, CLOSE_DAYS = 2;
const WIDE_DAYS = PERIOD + 2;
const CLOSE_TOP = CG_TOP_N, STOCKS_N = 120, STABLE_MAX = 80, STABLE_MIN_CAP = 1e6, ALT_N = 100;
const ALT_SPARE = 30, ALT_MIN_VOL = 5e5, ALT_VOL_DAYS = 30;
const PER_MIN = 400, CONC = 6, DAILY_BUDGET = CG_TOP_N + 500, DAILY_DEADLINE = 7 * 6e4;
const PARTS = ["alt", "stables", "stocks", "close", "vol"];
const FILES = { alt: ["cg-alt.json", "cg-season.json"], stables: ["cg-stables.json"], stocks: ["cg-stocks.json"], close: ["cg-close.json"], vol: [VOL_FILE] };
const PEG_MIN = 0.9, PEG_MAX = 1.1;
const DAY = 864e5;
const iso = (d) => new Date(d * DAY).toISOString().slice(0, 10);
const r2 = (v) => v == null ? null : Math.round(v * 100) / 100;
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const roundOf = (min) => {
  let r = 0;
  for (let i = 0; i < ROUNDS_MIN.length; i++) if (min >= ROUNDS_MIN[i]) r = i;
  return r;
};
function plan(mark, nowMs) {
  const d = Math.floor(nowMs / DAY), day = iso(d), min = (nowMs - d * DAY) / 6e4, round = roundOf(min);
  const same = mark && mark.v === 2 && mark.day === day && mark.round === round && mark.parts && typeof mark.parts === "object";
  const m = same ? { v: 2, day, round, parts: { ...mark.parts }, last: { ...mark.last || {} }, calls: +mark.calls || 0 } : { v: 2, day, round, parts: {}, last: {}, calls: 0 };
  if (min < DUE_MIN) return { due: false, day, round, todo: [], mark: m, why: "before 00:30 UTC" };
  const left = PARTS.filter((p) => m.parts[p] !== "ok");
  if (!left.length) return { due: false, day, round, todo: [], mark: m, why: round ? "done for today" : "done until 12:30 UTC" };
  if (min >= END_H * 60) return { due: false, day, round, todo: [], mark: m, why: "after " + END_H + ":00 UTC" };
  if (m.calls >= ROUND_CALLS) return { due: false, day, round, todo: [], mark: m, why: "this round's credits are spent" };
  const todo = left.filter((p) => (+m.parts[p] || 0) < FAST_TRIES || !(nowMs - (+m.last[p] || 0) < RETRY_GAP));
  return { due: todo.length > 0, day, round, todo, mark: m, why: todo.length ? "" : "waiting for the next hourly try" };
}
function marked(mark, part, ok, nowMs = Date.now()) {
  const m = { ...mark, parts: { ...mark.parts }, last: { ...mark.last || {} } };
  if (ok) m.parts[part] = "ok";
  else {
    m.parts[part] = (+m.parts[part] || 0) + 1;
    m.last[part] = nowMs;
  }
  return m;
}
function daily(arr, tol = 5 * 6e4) {
  const out = {}, gap = {};
  for (const x of Array.isArray(arr) ? arr : []) {
    const t = +(x && x[0]), v = +(x && x[1]);
    if (!(t > 0) || !(v > 0) || !isFinite(v)) continue;
    const d = Math.round(t / DAY), g = Math.abs(t - d * DAY);
    if (g > tol) continue;
    if (!(d in gap) || g < gap[d]) {
      gap[d] = g;
      out[d] = v;
    }
  }
  return out;
}
function chartOf(j) {
  if (!j || !Array.isArray(j.prices)) return null;
  return { p: daily(j.prices), c: daily(j.market_caps), v: daily(j.total_volumes), hasVol: Array.isArray(j.total_volumes) && j.total_volumes.length > 0 };
}
function totalOf(j) {
  const a = j && (j.market_cap_chart && j.market_cap_chart.market_cap || j.market_caps || j.market_cap);
  return Array.isArray(a) ? daily(a, 2 * 36e5) : null;
}
function chg(d, day, per) {
  if (!d || !d[day]) return null;
  const t = day - per, then = d[t] || d[t - 1] || d[t + 1];
  return then ? (d[day] / then - 1) * 100 : null;
}
const closeDay = (pointDay) => pointDay - 1;
function altFrom({ charts, alts, extras = [], wide = [], today, total = null, usdt = null, nowMs }) {
  const P = (id) => charts[id] && charts[id].p;
  const at = (day, per) => {
    const b = chg(P("bitcoin"), day, per);
    if (b == null) return null;
    const v = alts.map((c) => chg(P(c.id), day, per)).filter((x) => x != null);
    if (v.length < 50) return null;
    const s = v.slice().sort((x, y) => x - y), med = s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
    return { beat: v.filter((x) => x > b).length, n: v.length, btc: r2(b), med: r2(med) };
  };
  const idx = [];
  for (let day = today - 365; day <= today; day++) {
    const a = at(day, PERIOD);
    if (a) idx.push([closeDay(day), Math.round(a.beat / a.n * 100), a.n, a.btc]);
  }
  const now = at(today, PERIOD);
  const ethbtc = [];
  for (let day = today - 365; day <= today; day++) {
    const e = P("ethereum") && P("ethereum")[day], b = P("bitcoin") && P("bitcoin")[day];
    if (e > 0 && b > 0) ethbtc.push([closeDay(day), +(e / b).toPrecision(5)]);
  }
  const dom = {}, domUsdt = {}, bc = charts.bitcoin && charts.bitcoin.c;
  if (total) for (let day = today - 365; day <= today; day++) {
    const t = total[day];
    if (!(t > 0)) continue;
    if (bc && bc[day] > 0) dom[closeDay(day)] = r2(bc[day] / t * 100);
    if (usdt && usdt[day] > 0) domUsdt[closeDay(day)] = r2(usdt[day] / t * 100);
  }
  const three = (id) => [7, 30, PERIOD].map((p) => r2(chg(P(id), today, p)));
  const threeOr = (id) => {
    const p = P(id);
    if (!p || p[today] > 0 || !(p[today - 1] > 0)) return three(id);
    return [7, 30, PERIOD].map((per) => {
      const c = chg(p, today - 1, per);
      if (per === 7) return c == null ? null : r2(c);
      const b0 = chg(P("bitcoin"), today - 1, per), b1 = chg(P("bitcoin"), today, per);
      return c == null || b0 == null || b1 == null ? null : r2(c - b0 + b1);
    });
  };
  const closedP = {};
  for (const id of new Set([...alts.map((c) => c.id), ...extras, ...wide])) {
    if (id === "bitcoin") continue;
    const p3 = threeOr(id);
    if (p3[1] != null && p3[2] != null) closedP[id] = p3;
  }
  const btc = three("bitcoin");
  const value = now ? Math.round(now.beat / now.n * 100) : null;
  return { updated: new Date(nowMs).toISOString(), today: closeDay(today), idx, live: {}, ethbtc, dom, domEst: [], domUsdt, usdtEst: [], official: null, own: value, list: "cg", breadth: { 7: at(today, 7), 30: at(today, 30), 90: now }, btc, coins: alts.map((c) => ({ id: c.id, sym: c.sym, name: c.name, img: c.img, rank: c.rank, p: three(c.id) })), mine: Object.fromEntries(extras.map((id) => [id, three(id)]).filter(([, p]) => p.some((v) => v != null))), closed: btc[1] != null && btc[2] != null ? { day: closeDay(today), btc, p: closedP } : null, minVol: ALT_MIN_VOL, src: "cg", fetchedAt: nowMs };
}
function seasonFrom(page, nAlts, ready = null) {
  const b = page && page.breadth && page.breadth[90];
  if (!b || b.n < 50) return null;
  const value = Math.round(b.beat / b.n * 100);
  return { value, beat: b.beat, n: b.n, btc90: b.btc, period: "90d", ready: ready != null ? !!ready : b.n >= nAlts * 0.9, have: b.n, label: seasonLabel(value), src: "cg", at: page.updated, fetchedAt: page.fetchedAt };
}
function altList(rows, M, n = ALT_N) {
  const seen = new Set(), out = [];
  for (const r of rows || []) {
    if (!r || !r.id || seen.has(r.id) || r.id === "bitcoin") continue;
    seen.add(r.id);
    if (r.peg || M && M.isExcluded && M.isExcluded(r) || M && M.isTokenStock && M.isTokenStock(r)) continue;
    out.push(r);
    if (out.length === n) break;
  }
  return out;
}
function usualVol(chart, today, days = ALT_VOL_DAYS) {
  if (!chart || !chart.p || !chart.hasVol) return null;
  const v = [];
  for (let d = today; d > today - days; d--) if (chart.p[d] > 0) v.push(chart.v && chart.v[d] || 0);
  if (!v.length) return null;
  v.sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}
function altPick(cands, charts, today, n = ALT_N) {
  const out = [];
  for (const c of cands) {
    const h = charts[c.id];
    if (!h || chg(h.p, today, PERIOD) == null) continue;
    const v = usualVol(h, today);
    if (v != null && v < ALT_MIN_VOL) continue;
    out.push(c);
    if (out.length === n) break;
  }
  return out;
}
function altWanted(cands, charts, today, n = ALT_N) {
  const out = [];
  for (const c of cands) {
    const h = charts[c.id];
    if (h) {
      const v = usualVol(h, today);
      if (v != null && v < ALT_MIN_VOL) continue;
      if (h.p[today] > 0 && chg(h.p, today, PERIOD) == null) continue;
    }
    out.push(c);
    if (out.length === n) break;
  }
  return out;
}
const NOT_USD = /\b(eur|euro|gbp|pound|chf|franc|jpy|yen|aud|cad|sgd|try|lira|brl|real|mxn|peso|idr|rupiah|krw|won|cny|cnh|yuan|hkd|php|thb|zar|ngn|naira|inr|rupee|som|kgs|tenge|kzt|rub|ruble|kes|shilling|ghs|cedi|aed|dirham|myr|ringgit|vnd|dong|xau|xag|gold|silver)\b|^(eur|gbp|chf|jpy|sgd|aud|cad|try|brl|mxn|idr|krw|cnh|cngn|xsgd|xchf|xidr|xau|xag)/i;
function usdPegs(list) {
  return (Array.isArray(list) ? list : []).filter((c) => c && c.id && !NOT_USD.test(String(c.symbol || "")) && !NOT_USD.test(String(c.name || "")) && +c.circulating_supply > 0).map((c) => ({ id: String(c.id), sym: String(c.symbol || "").toUpperCase().slice(0, 12), name: String(c.name || c.symbol || "").slice(0, 40), circ: Math.round(+c.circulating_supply), price: +c.current_price > 0 ? +(+c.current_price).toFixed(4) : null, mcap: +c.market_cap || 0 })).sort((a, b) => b.circ - a.circ);
}
function stablesFromCg({ list, charts, today, nowMs, own = null, chain = null }) {
  if (!Array.isArray(list) || !list.length) return null;
  const day0 = iso(today), endP = (x, d) => {
    const ch = charts[x.id];
    return ch && ch.p ? ch.p[d + 1] : void 0;
  };
  const supply = (x, d) => {
    const o = own && own[x.id];
    if (o && +o[d] > 0) return +o[d];
    const ch = charts[x.id];
    if (!ch) return void 0;
    const c = ch.c && ch.c[d + 1], p = ch.p && ch.p[d + 1];
    return c > 0 && p > 0 ? c / p : 0;
  };
  const outside = (v) => v != null && (v < PEG_MIN || v > PEG_MAX);
  const low = {};
  for (const x of list) {
    if (!outside(x.price)) continue;
    let first = today;
    for (let d = today - 1; d >= today - 40; d--) {
      const v = endP(x, d);
      if (v == null) continue;
      if (!outside(v)) break;
      first = d;
    }
    low[x.id] = iso(first);
  }
  const gone = list.filter((x) => low[x.id] && low[x.id] < day0), kept = list.filter((x) => !(low[x.id] && low[x.id] < day0));
  const sumNow = kept.reduce((a, x) => a + x.circ, 0);
  const sane = (v, x) => +v > 0 && +v <= Math.max(10 * x.circ, 1e9) ? +v : 0;
  const had = (x, d) => {
    const c = charts[x.id] && charts[x.id].c;
    if (!c) return false;
    for (let k = d; k >= today - 45; k--) if (c[k] > 0) return true;
    return false;
  };
  const dayTotal = (d) => {
    if (d === today) return sumNow > 0 ? Math.round(sumNow) : null;
    let s = 0, unknown = 0;
    for (const x of kept) {
      const v = supply(x, d);
      if (v === void 0) {
        unknown += x.circ;
        continue;
      }
      const ok = sane(v, x);
      if (ok > 0) s += ok;
      else if (v > 0 || had(x, d)) unknown += x.circ;
    }
    return s > 0 && unknown < sumNow * 0.01 ? Math.round(s) : null;
  };
  const tot = [];
  for (let k = 30; k >= 0; k--) tot.push(dayTotal(today - k));
  const y1 = own && Object.values(own).some((o) => !(+o[today - 365] > 0)) ? null : dayTotal(today - 365);
  const m30 = (x) => {
    const v = sane(supply(x, today - 30), x);
    return v > 0 ? Math.round(v) : null;
  };
  const top = kept.slice(0, 8).map((x) => ({ sym: x.sym, name: x.name, circ: x.circ, m30: m30(x), price: x.price }));
  return { v: 1, day: day0, total: tot[30], tot, y1, top, n: kept.length, out: { n: gone.length, sum: gone.reduce((a, x) => a + x.circ, 0), min: PEG_MIN, max: PEG_MAX }, low, ...chain ? { chain } : {}, src: "CoinGecko", at: new Date(nowMs).toISOString(), fetchedAt: nowMs };
}
const HOLD_H = 6;
const H = 36e5;
function hourly(arr) {
  const v = {};
  for (const x of Array.isArray(arr) ? arr : []) {
    const t = +(x && x[0]), y = +(x && x[1]);
    if (t > 0 && y >= 0 && isFinite(y)) v[Math.round(t / H)] = y;
  }
  return { hours: Object.keys(v).map(Number).sort((a, b) => a - b), v };
}
function hourlyOf(j) {
  return j && Array.isArray(j.market_caps) ? { c: hourly(j.market_caps), v: hourly(j.total_volumes) } : null;
}
function atHour(s, h) {
  const a = s.hours;
  let lo = 0, hi = a.length - 1, k = -1;
  while (lo <= hi) {
    const m = lo + hi >> 1;
    if (a[m] <= h) {
      k = m;
      lo = m + 1;
    } else hi = m - 1;
  }
  return k >= 0 && h - a[k] <= HOLD_H ? s.v[a[k]] : 0;
}
function stocksFrom({ stocks, charts, today, nowMs }) {
  const S = (stocks || []).filter((r) => r && r.id && r.mcap > 0);
  if (!S.length) return null;
  const all = S.reduce((a, r) => a + r.mcap, 0), lost = S.filter((r) => !charts[r.id]).reduce((a, r) => a + r.mcap, 0);
  if (lost >= all * 0.05) return null;
  const C = S.map((r) => charts[r.id]).filter(Boolean);
  let E = 0;
  for (const ch of C) {
    const hs = ch.c.hours;
    if (hs.length && hs[hs.length - 1] > E) E = hs[hs.length - 1];
  }
  E = Math.min(E, Math.floor(nowMs / H));
  if (!E) return null;
  const cap = (h) => C.reduce((a, ch) => a + atHour(ch.c, h), 0), vol = (h) => C.reduce((a, ch) => a + atHour(ch.v, h), 0);
  const d24 = [], d7 = [], vh = [], d30 = [];
  for (let h = E - 24; h <= E; h++) d24.push(Math.round(cap(h)));
  for (let k = 42; k >= 0; k--) d7.push(Math.round(cap(E - 4 * k)));
  for (let h = E - 168; h <= E; h++) {
    const v = vol(h);
    if (v > 0) vh.push([h * H, Math.round(v)]);
  }
  for (let d = today - 30; d <= today; d++) {
    const h = d * 24;
    if (h > E) break;
    const c = cap(h);
    if (c > 0) d30.push([d, Math.round(c), Math.round(vol(h))]);
  }
  const mcap = d24[24], v0 = Math.round(vol(E)), v24 = vol(E - 24);
  if (!(mcap > 0) || d30.length < 2) return null;
  const both = C.filter((ch) => atHour(ch.c, E - 24) > 0), b0 = both.reduce((a, ch) => a + atHour(ch.c, E - 24), 0), b1 = both.reduce((a, ch) => a + atHour(ch.c, E), 0);
  return { mcap, vol: v0, n: C.length, ch24: b0 > 0 ? +((b1 / b0 - 1) * 100).toFixed(2) : null, volCh24: v24 > 0 ? +((v0 / v24 - 1) * 100).toFixed(2) : null, d24, d7, d30, vh, at: new Date(E * H).toISOString(), src: "cg", fetchedAt: nowMs };
}
function closeFrom({ charts, today, nowMs }) {
  const p = {};
  for (const [id, ch] of Object.entries(charts || {})) {
    const v = ch && ch.p && ch.p[today];
    if (v > 0) p[id] = +(+v).toPrecision(8);
  }
  const ids = Object.keys(p).sort();
  return { day: iso(today), t: today * DAY, updated: new Date(nowMs).toISOString(), p, cg: ids, src: "cg", fetchedAt: nowMs };
}
function spread(ids, n = PROBE_N) {
  const a = [...new Set(ids)];
  if (a.length <= n) return a;
  const out = [];
  for (let k = 0; k < n; k++) out.push(a[Math.round(k * (a.length - 1) / (n - 1))]);
  return [...new Set(out)];
}
function probeOk(charts, ids, today) {
  const ans = ids.filter((id) => charts[id]), have = ans.filter((id) => charts[id].p && charts[id].p[today] > 0).length;
  return { answered: ans.length, have, ready: ans.length > 0 && have >= ans.length - PROBE_MISS && have >= Math.min(ans.length, PROBE_N - PROBE_MISS) };
}
const closeDone = (n, answered, asked) => asked > 0 && answered >= asked * CLOSE_ASKED && n >= answered * CLOSE_MIN;
function closeReady(ids, main, have, charts) {
  const cnt = (l) => [l.filter(have).length, l.filter(charts).length, l.length], a = cnt(main), b = cnt(ids);
  return closeDone(...a) && b[1] >= b[2] * CLOSE_ASKED && b[0] >= b[1] * CLOSE_TAIL;
}
function appCoins(root = ROOT) {
  const out = {};
  try {
    const j = JSON.parse(fs.readFileSync(path.join(root, "tools", "cg-ids.json"), "utf8"));
    for (const k in j) if (/^[a-z0-9-]+$/.test(j[k])) out[j[k]] = k.toUpperCase();
  } catch (_) {
    try {
      const src = fs.readFileSync(path.join(root, "samsam-coins.js"), "utf8"), m = src.match(/var CG_IDS = \{([\s\S]*?)\};/);
      if (m) for (const x of m[1].matchAll(/"([^"]+)"\s*:\s*"([a-z0-9-]+)"/g)) out[x[2]] = x[1].toUpperCase();
    } catch (_2) {
    }
  }
  try {
    for (const id of JSON.parse(fs.readFileSync(path.join(root, "tools", "extra-price-ids.json"), "utf8"))) if (/^[a-z0-9-]+$/.test(id) && !out[id]) out[id] = "";
  } catch (_) {
  }
  return out;
}
function appMarket(root = ROOT) {
  const ctx = { window: {}, location: { hostname: "", pathname: "/" }, localStorage: { getItem() {
    return null;
  }, setItem() {
  } }, navigator: {}, fetch() {
  } };
  vm.runInNewContext(fs.readFileSync(path.join(root, "samsam-market.js"), "utf8"), ctx);
  return ctx.window.SamsamMarket;
}
function paced(api, { perMin = PER_MIN, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now() } = {}) {
  let next = 0;
  return async (p) => {
    const t = now(), wait = Math.max(0, next - t);
    next = Math.max(t, next) + 6e4 / perMin;
    if (wait > 0) await sleep(wait);
    return api.get(p);
  };
}
async function each(items, n, fn) {
  let i = 0;
  const out = new Array(items.length);
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const k = i++;
      out[k] = await fn(items[k], k);
    }
  }));
  return out;
}
const CHART = (id, days) => `/coins/${encodeURIComponent(id)}/market_chart?vs_currency=usd&days=${days}&interval=daily`;
const HOURLY = (id, days) => `/coins/${encodeURIComponent(id)}/market_chart?vs_currency=usd&days=${days}`;
async function dailyStep({ get, market, top500, todo = PARTS, M = null, coins = {}, nowMs = Date.now(), log = () => {
}, left = () => Infinity, chain = null, fetchFn = fetch, sleep }) {
  const out = { files: {}, ok: {}, today: null, waited: false, noLists: false, short: [] };
  const want = new Set(todo), d0 = Math.floor(nowMs / DAY);
  const fresh = market && Array.isArray(market.top) && market.top.length >= 100 && market.top[0] && market.top[0].src === "cg" && nowMs - (Date.parse(market.parts && market.parts.top || market.updated) || 0) < 90 * 6e4;
  const seen = new Set(), rows = fresh ? [...market.top, ...top500 && Array.isArray(top500.top) ? top500.top : []].filter((r) => !r || !r.id ? true : seen.has(r.id) ? false : (seen.add(r.id), true)) : [];
  if (!fresh && (want.has("alt") || want.has("stocks") || want.has("close"))) out.noLists = true;
  if (out.noLists) log("cg daily: this run's CoinGecko lists are missing or old — the Altcoin Season, the bStocks and the close wait for the next run");
  const charts = {}, chart = async (id, days) => {
    if (charts[id] && charts[id].days >= days) return charts[id];
    const c = chartOf(await get(CHART(id, days)));
    if (c) {
      c.days = days;
      charts[id] = c;
    }
    return c;
  };
  const alts = fresh ? altList(rows, M, ALT_N + ALT_SPARE) : [], extras = Object.keys(coins).filter((id) => id !== "bitcoin" && !alts.some((c) => c.id === id));
  const rankedIds = fresh ? rows.slice(0, CLOSE_TOP).filter((r) => r && r.id && !r.peg && !(M && M.isTokenStock && M.isTokenStock(r))).map((r) => r.id) : [];
  const closeIds = fresh ? [...new Set([...rankedIds, ...Object.keys(coins), "bitcoin"])] : [];
  const stockRows = fresh ? (Array.isArray(market.stocks) ? market.stocks : []).filter((r) => r && r.id && r.mcap > 0).sort((a, b) => b.mcap - a.mcap).slice(0, STOCKS_N) : [];
  const need = { alt: () => 2 + [...alts.map((c) => c.id), ...extras].filter((id) => !(charts[id] && charts[id].days >= DEEP)).length + (charts.bitcoin ? 0 : 1), close: () => closeIds.filter((id) => !charts[id]).length, stocks: () => stockRows.length, stables: () => 2 + STABLE_MAX, vol: () => 1 };
  const fits = (part) => {
    const n = need[part](), l = left();
    if (n <= l) return true;
    out.short.push(part);
    log("cg daily:", part, "needs ~" + n, "calls, the round has", l, "left — not started (next run / round)");
    return false;
  };
  if (want.has("alt") && fresh && !(need.alt() + PROBE_N <= left())) {
    want.delete("alt");
    out.short.push("alt");
    log("cg daily: alt — not enough of the round's credits left (" + left() + ")");
  }
  if (want.has("close") && fresh && !(need.close() + PROBE_N + 1 <= left())) {
    want.delete("close");
    out.short.push("close");
    log("cg daily: close — not enough of the round's credits left (" + left() + ")");
  }
  let today = null;
  if (fresh && (want.has("alt") || want.has("close"))) {
    const b = await chart("bitcoin", DEEP);
    if (b && b.p[d0]) today = d0;
    else if (b && nowMs - d0 * DAY >= LATE_H * 36e5) {
      const ks = Object.keys(b.p).map(Number);
      today = ks.length ? Math.max(...ks) : null;
      log("cg daily: today's 00:00 point is still missing after", LATE_H + ":00 UTC — the last one is used");
    } else {
      out.waited = true;
      log("cg daily: today's 00:00 point is not published yet — tried again next run");
    }
    if (today === d0) {
      const pool = want.has("close") ? rankedIds : alts.map((c) => c.id), inAlt = new Set(alts.map((c) => c.id));
      const sample = spread(pool.filter((id) => id !== "bitcoin" && id !== "tether"));
      await each(sample, CONC, (id) => chart(id, want.has("alt") ? inAlt.has(id) ? DEEP : WIDE_DAYS : CLOSE_DAYS));
      const pr = probeOk(charts, sample, d0);
      if (!pr.ready && nowMs - d0 * DAY < LATE_H * 36e5) {
        today = null;
        out.waited = true;
        log("cg daily: the sample —", pr.have, "of", pr.answered, "coins carry today's 00:00 point: not published for most yet — tried again next run");
      } else log("cg daily: the sample —", pr.have, "of", pr.answered, "coins carry today's 00:00 point");
    }
  }
  out.today = today;
  if (want.has("alt") && today != null && fits("alt")) {
    try {
      await each([...alts.map((c) => c.id), ...extras], CONC, (id) => chart(id, DEEP));
      const must = altWanted(alts, charts, today), answered = must.filter((c) => charts[c.id]).length, carry = must.filter((c) => charts[c.id] && charts[c.id].p && charts[c.id].p[today] > 0).length;
      const done = altDone(carry, answered, must.length);
      if (done) {
        if (left() >= need.close() + 2) await each(closeIds.filter((id) => !(charts[id] && charts[id].days >= WIDE_DAYS)), CONC, (id) => chart(id, WIDE_DAYS));
        else log("cg daily: the wide strength is left out — the round has", left(), "calls left");
      }
      const tq = await get(CHART("tether", USDT_DAYS)), tc = chartOf(tq), total = totalOf(await get("/global/market_cap_chart?vs_currency=usd&days=365"));
      if (!total) log("cg daily: the market's total by day did not answer — no dominance lines today");
      const idx = altPick(alts, charts, today), inIdx = new Set(idx.map((c) => c.id));
      const page = altFrom({ charts, alts: idx, extras: [...extras, ...alts.map((c) => c.id).filter((id) => !inIdx.has(id))], wide: closeIds, today, total, usdt: tc && tc.c, nowMs });
      const season = seasonFrom(page, idx.length, done);
      if (season) {
        const pl = altPlace(page.idx);
        if (pl) season.pl = pl;
      }
      if (idx.length >= 50 && season && done) {
        out.files["cg-alt.json"] = page;
        out.files["cg-season.json"] = season;
        out.ok.alt = true;
        log("cg daily: Altcoin Season", page.idx.length, "days of the index ·", carry, "of", answered, "answered carry the day ·", season.have, "of", idx.length, "counted, from", alts.length, "asked ·", Object.keys(page.mine).length, "of the app's own");
      } else {
        out.ok.alt = false;
        log("cg daily: Altcoin Season — the day is not out for enough coins (" + carry + " of " + answered + " answered carry it, " + answered + " of " + must.length + " answered; needs " + Math.round(ALT_DONE * 100) + "% and " + Math.round(CLOSE_ASKED * 100) + "%)" + (season ? "" : " or under 50 coins have a 90-day change") + ": tried again next run");
      }
    } catch (e) {
      out.ok.alt = false;
      log("cg daily: Altcoin Season", String(e && e.message).slice(0, 80));
    }
  } else if (want.has("alt") && !out.short.includes("alt")) out.ok.alt = false;
  if (want.has("close") && today != null && fits("close")) {
    try {
      const ids = closeIds;
      await each(ids.filter((id) => !charts[id]), CONC, (id) => chart(id, CLOSE_DAYS));
      const c = closeFrom({ charts, today, nowMs }), answered = ids.filter((id) => charts[id]).length;
      out.ok.close = closeReady(ids, ids.slice(0, CLOSE_MAIN), (id) => c.p[id] > 0, (id) => !!charts[id]) && !!c.p.bitcoin;
      if (out.ok.close) out.files["cg-close.json"] = c;
      log("cg daily: the 00:00 close for", Object.keys(c.p).length, "of", ids.length, "coins (" + answered + " charts answered)" + (out.ok.close ? "" : " — not enough: tried again next run"));
    } catch (e) {
      out.ok.close = false;
      log("cg daily: close", String(e && e.message).slice(0, 80));
    }
  } else if (want.has("close") && !out.short.includes("close")) out.ok.close = false;
  if (want.has("stocks") && fresh && fits("stocks")) {
    try {
      const S = stockRows, sc = {};
      await each(S, CONC, async (r) => {
        const c = hourlyOf(await get(HOURLY(r.id, STOCK_DAYS)));
        if (c) sc[r.id] = c;
      });
      const t = stocksFrom({ stocks: S, charts: sc, today: d0, nowMs });
      out.ok.stocks = !!t;
      if (t) out.files["cg-stocks.json"] = t;
      log("cg daily: bStocks", t ? t.d30.length + " days, " + t.vh.length + " hours of volume, " + t.n + " shares" : "too few answered (" + Object.keys(sc).length + " of " + S.length + ")");
    } catch (e) {
      out.ok.stocks = false;
      log("cg daily: bStocks", String(e && e.message).slice(0, 80));
    }
  } else if (want.has("stocks") && !out.short.includes("stocks")) out.ok.stocks = false;
  if (want.has("stables") && fits("stables")) {
    try {
      const a = [];
      for (let pg = 1; pg <= 2; pg++) {
        const x = await get(`/coins/markets?vs_currency=usd&category=stablecoins&order=market_cap_desc&per_page=250&page=${pg}`);
        if (!Array.isArray(x)) {
          if (pg === 1) throw new Error("the list did not answer");
          break;
        }
        a.push(...x);
        if (x.length < 250) break;
      }
      const list = usdPegs(a).filter((x) => x.mcap >= STABLE_MIN_CAP).slice(0, STABLE_MAX), sc = {};
      await each(list, CONC, async (x) => {
        sc[x.id] = chartOf(await get(CHART(x.id, STABLE_DAYS)));
      });
      let cx = null;
      if (chain) try {
        cx = await chain(list, nowMs);
        if (cx && cx.file) out.files["stables-chain.json"] = cx.file;
      } catch (e) {
        log("cg daily: the on-chain reading", String(e && e.message).slice(0, 80));
      }
      const s = cx && cx.mixed ? stablesFromCg({ list: cx.mixed.list, charts: sc, today: d0, nowMs, own: cx.mixed.own, chain: cx.mixed.chain }) : stablesFromCg({ list, charts: sc, today: d0, nowMs });
      if (s) {
        const pl = stablesPlace(sc);
        if (pl) s.pl = pl;
      }
      out.ok.stables = !!(s && s.total && s.n >= 10);
      if (out.ok.stables) out.files["cg-stables.json"] = s;
      log("cg daily: stablecoins", s ? s.n + " coins · " + s.tot.filter((v) => v != null).length + " of 31 days · a year ago " + (s.y1 ? "yes" : "—") + " · left out " + s.out.n : "none");
    } catch (e) {
      out.ok.stables = false;
      log("cg daily: stablecoins", String(e && e.message).slice(0, 80));
    }
  }
  if (want.has("vol") && fits("vol")) {
    try {
      const b = chartOf(await get(CHART("bitcoin", d0 - Date.parse(VOL_START + "T00:00:00Z") / DAY + 2)));
      const r = await volStep({ cgVol: b ? b.v : {}, nowMs, fetchFn, sleep, log });
      out.ok.vol = r.done;
      out.volWait = r.waiting;
      if (r.file) out.files[VOL_FILE] = r.file;
    } catch (e) {
      out.ok.vol = false;
      log("cg daily: btc volume", String(e && e.message).slice(0, 80));
    }
  }
  return out;
}
const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch (_) {
    return null;
  }
};
async function run({ liveDir = "out", outDir = "out-cgd", markFile = process.env.CG_DAILY_MARK || "cg-daily-mark.json", key = process.env.CG_API_KEY || "", nowMs = Date.now(), fetchFn = fetch, sleep, push = null, log = console.log, root = ROOT, budget = DAILY_BUDGET, deadline = DAILY_DEADLINE, chain = null } = {}) {
  const live = path.resolve(liveDir), out = path.resolve(outDir);
  if (out === live || out.startsWith(live + path.sep)) throw new Error("the daily folder must be outside the live snapshot");
  const P = plan(readJson(markFile), nowMs);
  if (chain && typeof chain.pre === "function") {
    const all = !!(P.due && key && P.todo.includes("stables")), need = typeof chain.need === "function" ? chain.need(nowMs) : [];
    if (all || need.length) {
      const mk = readJson(path.join(live, "m", "market.json")), rows = mk && Array.isArray(mk.top) && mk.top[0] && mk.top[0].src === "cg" && nowMs - (Date.parse(mk.parts && mk.parts.top || mk.updated) || 0) < 90 * 6e4 ? mk.top : null;
      try {
        await chain.pre(nowMs, { rows, all });
      } catch (e) {
        log("cg daily: the on-chain reading", String(e && e.message).slice(0, 80));
      }
    }
  }
  if (!P.due) {
    log("cg daily:", P.why || "nothing to do");
    return { ran: false, plan: P };
  }
  if (!key) {
    log("cg daily: no CG_API_KEY — nothing asked");
    return { ran: false, plan: P };
  }
  const api = client({ key, fetchFn, sleep, log, budget: Math.max(1, Math.min(budget, ROUND_CALLS - (P.mark.calls || 0))), deadline, maxWait: 6e4 });
  const get = paced(api, { sleep });
  let M = null;
  try {
    M = appMarket(root);
  } catch (e) {
    log("cg daily: the app's market rules could not be read —", String(e && e.message).slice(0, 80));
  }
  log("cg daily: round", P.round, "— parts to do —", P.todo.join(", "));
  const r = await dailyStep({ get, market: readJson(path.join(live, "m", "market.json")), top500: readJson(path.join(live, "m", "top500.json")), todo: P.todo, M, coins: appCoins(root), nowMs, log, fetchFn, sleep, left: () => Math.max(0, api.budget - api.calls), chain: chain && typeof chain.step === "function" ? chain.step : chain });
  fs.writeFileSync(markFile, JSON.stringify({ ...P.mark, calls: (+P.mark.calls || 0) + (api.calls || 0) }));
  fs.mkdirSync(out, { recursive: true });
  for (const [f, j] of Object.entries(r.files)) fs.writeFileSync(path.join(out, f), JSON.stringify(j));
  const sent = push ? await push(out, Object.keys(r.files)) : {};
  let mark = P.mark;
  for (const part of P.todo) {
    if (r.short && r.short.includes(part)) continue;
    if (part === "vol" && r.volWait) continue;
    if (r.waited && (part === "alt" || part === "close") && !r.ok[part]) continue;
    if (r.noLists && part !== "stables" && part !== "vol") continue;
    mark = marked(mark, part, !!r.ok[part] && FILES[part].every((f) => sent[f] === true), nowMs);
  }
  mark = { ...mark, calls: (+mark.calls || 0) + (api.calls || 0) };
  fs.writeFileSync(markFile, JSON.stringify(mark));
  log("cg daily: calls", api.calls, "· refused", api.refused, "· marker", Object.entries(mark.parts).map(([k, v]) => k + " " + v).join(", "));
  return { ran: true, plan: P, mark, calls: api.calls, ok: r.ok, sent };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [liveDir = "out", outDir = "out-cgd"] = process.argv.slice(2);
  if (process.env.MARKET_SRC !== "cg") {
    console.log('cg daily: MARKET_SRC is not "cg" — the CoinMarketCap path keeps its own files');
    process.exit(0);
  }
  try {
    const S = await import("./snap-sync.mjs");
    const token = await S.oidc().catch((e) => {
      console.log("cg daily:", String(e && e.message).slice(0, 80));
      return null;
    });
    const C = await import("./stables-chain.mjs");
    const chain = C.chainJob({ stateFile: process.env.CHAIN_STATE || "stables-chain-state.json", log: console.log });
    await run({ liveDir, outDir, push: token ? (dir, files) => S.pushDaily(dir, files, { token }) : null, chain });
  } catch (e) {
    console.log("cg daily:", String(e && e.message).slice(0, 120));
  }
  process.exit(0);
}
export {
  ALT_DONE,
  ALT_MIN_VOL,
  ALT_N,
  ALT_SPARE,
  ALT_VOL_DAYS,
  CLOSE_ASKED,
  CLOSE_DAYS,
  CLOSE_MAIN,
  CLOSE_MIN,
  CLOSE_TAIL,
  CLOSE_TOP,
  CONC,
  DAILY_BUDGET,
  DAILY_DEADLINE,
  DAILY_TTL,
  DAY_CALLS,
  DEEP,
  DUE_MIN,
  END_H,
  FAST_TRIES,
  FILES,
  HOLD_H,
  LATE_H,
  NOT_USD,
  PARTS,
  PEG_MAX,
  PEG_MIN,
  PERIOD,
  PER_MIN,
  PROBE_MISS,
  PROBE_N,
  RETRY_GAP,
  ROUNDS_MIN,
  ROUND_CALLS,
  STABLE_DAYS,
  STABLE_MAX,
  STABLE_MIN_CAP,
  STOCKS_N,
  STOCK_DAYS,
  USDT_DAYS,
  WIDE_DAYS,
  altDone,
  altFrom,
  altList,
  altPick,
  altWanted,
  appCoins,
  appMarket,
  chartOf,
  chg,
  closeDay,
  closeDone,
  closeFrom,
  closeReady,
  daily,
  dailyStep,
  each,
  hourly,
  hourlyOf,
  marked,
  paced,
  plan,
  probeOk,
  roundOf,
  run,
  seasonFrom,
  seasonLabel,
  spread,
  stablesFromCg,
  stocksFrom,
  totalOf,
  usdPegs,
  usualVol
};
