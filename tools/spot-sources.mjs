const DAY = 864e5;
const MC = process.env.MC_API || "https://api.metalcharts.org/v1";
const XA_HOSTS = (process.env.XA_API || "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@{d}/v1/currencies/usd.min.json,https://{d}.currency-api.pages.dev/v1/currencies/usd.min.json").split(",");
const ECB = process.env.ECB_API || "https://data-api.ecb.europa.eu/service/data/EXR";
const MC_CREDIT = "https://metalcharts.org/?via=7c77b34e1c";
const MC_EVERY = 4.5 * 36e5 - 10 * 6e4;
const MC_MONTH = 195, MC_GAP_MAX = 10 * 36e5, MC_STOP = 199;
function mcUsed(use, now) {
  const d = new Date(now), m = d.toISOString().slice(0, 7), t0 = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  if (use && use.m === m && use.n >= 0) return { m, n: +use.n };
  return { m, n: m === "2026-12" ? 170 + Math.max(0, Math.round((now - Date.UTC(2026, 11, 24, 2)) / DAY * 5.4)) : Math.round((now - t0) / DAY * 5.4) };
}
function mcGap(use, now) {
  const d = new Date(now), end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1), left = MC_MONTH - mcUsed(use, now).n;
  return Math.min(MC_GAP_MAX, Math.max(MC_EVERY, left > 0 ? (end - now) / left : MC_GAP_MAX));
}
const isoDay = (t) => new Date(t).toISOString().slice(0, 10);
async function getJson(url, { headers = {}, tries = 2, text = false, ms = 3e4 } = {}) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (cute-portfolio market snapshot)", accept: text ? "text/csv" : "application/json", ...headers }, signal: AbortSignal.timeout(ms) });
      if (r.ok) return { ok: true, status: r.status, j: text ? await r.text() : await r.json() };
      if (r.status !== 429 && r.status < 500) return { ok: false, status: r.status };
      if (i + 1 === tries) return { ok: false, status: r.status };
    } catch (e) {
      if (i + 1 === tries) return { ok: false, status: 0, err: String(e && e.message).slice(0, 80) };
    }
    await new Promise((z) => setTimeout(z, process.env.CG_FAST || process.env.MACRO_FAST ? 5 : 1500 * (i + 1)));
  }
  return { ok: false, status: 0 };
}
const MC_SYM = { gold: "XAU", silver: "XAG", platinum: "XPT", palladium: "XPD", copper: "HG", aluminum: "ALI", nickel: "NI", zinc: "ZN", lead: "PB", steel: "JBP", cobalt: "CO", lithium: "LC", uranium: "UXA" };
const METALS_FIX = "jbp-usd-2026-12-14";
const STEEL_MAX = 1500;
function metalOk(k, price) {
  const v = +price;
  return v > 0 && isFinite(v) && !(k === "steel" && v > STEEL_MAX);
}
function keptMetals(oldMetals, oldFix) {
  const reset = oldFix !== METALS_FIX;
  return { reset, list: (Array.isArray(oldMetals) ? oldMetals : []).filter((x) => x && MC_SYM[x.k] && !(reset && x.k === "steel")) };
}
async function metalCharts(key) {
  if (!key) return { none: "no key" };
  const r = await getJson(`${MC}/prices`, { headers: { authorization: "Bearer " + key }, tries: 1 });
  if (!r.ok) return { none: "HTTP " + r.status };
  const d = r.j && r.j.data, out = {}, refused = [];
  if (d) for (const [k, s] of Object.entries(MC_SYM)) {
    const x = d[s];
    if (x && +x.price > 0 && !metalOk(k, x.price)) refused.push(k);
    if (x && metalOk(k, x.price)) out[k] = { price: +x.price, ch24: isFinite(+x.changePercent24h) ? +x.changePercent24h : null, at: x.timestamp && isFinite(Date.parse(x.timestamp)) ? new Date(x.timestamp).toISOString() : null };
  }
  return Object.keys(out).length ? { by: out, ...refused.length ? { refused } : {} } : { none: "no metal in the answer" + (refused.length ? " (refused: " + refused.join(", ") + ")" : ""), ...refused.length ? { refused } : {} };
}
async function xaDay(d, ms = 3e4) {
  for (const h of XA_HOSTS) {
    const r = await getJson(h.replace(/\{d\}/g, d), { tries: 1, ms });
    if (r.ok && r.j && r.j.usd && r.j.date) return r.j;
  }
  return null;
}
async function xaLatest(now = Date.now()) {
  for (let i = 0; i < 3; i++) {
    const f = await xaDay(isoDay(now - i * DAY));
    if (f) return f;
  }
  return null;
}
function xaValues(f) {
  const u = f && f.usd;
  if (!u) return null;
  const oz = (k) => +u[k] > 0 ? 1 / +u[k] : null;
  return { day: f.date, gold: oz("xau"), silver: oz("xag"), platinum: oz("xpt"), palladium: oz("xpd"), EGP: +u.egp > 0 ? +u.egp : null, SAR: +u.sar > 0 ? +u.sar : null, EUR: +u.eur > 0 ? +u.eur : null, JPY: +u.jpy > 0 ? +u.jpy : null, GBP: +u.gbp > 0 ? +u.gbp : null, CAD: +u.cad > 0 ? +u.cad : null, SEK: +u.sek > 0 ? +u.sek : null, CHF: +u.chf > 0 ? +u.chf : null };
}
const FRANK = process.env.FRANK_API || "https://api.frankfurter.dev/v2";
async function frankRates(from) {
  const r = await getJson(`${FRANK}/rates?base=USD&quotes=EGP,SAR&from=${from}`, { tries: 1, ms: 15e3 });
  if (!r.ok || !Array.isArray(r.j)) return null;
  const out = { EGP: new Map(), SAR: new Map() };
  for (const x of r.j) if (x && x.base === "USD" && out[x.quote] && /^\d{4}-\d\d-\d\d$/.test(x.date) && typeof x.rate === "number" && x.rate > 0 && isFinite(x.rate)) out[x.quote].set(x.date, x.rate);
  return out.EGP.size ? out : null;
}
const SAR_PEG = 3.75, FX_ASK = 6 * 36e5, FX_OLD = 48 * 36e5, FX_JUMP = 0.05;
const near = (a, b, k) => Math.abs(a / b - 1) <= k;
function fxOne(c, { f = null, xa = null, was = null, nowMs = Date.now() } = {}) {
  const today = isoDay(nowMs), last = f && f.size ? [...f].filter((x) => x[0] <= today).sort((a, b) => a[0] < b[0] ? -1 : 1).pop() : null;
  const heard = !!(was && was.rate > 0) && nowMs - Date.parse(was.seen || was.at || 0) < FX_OLD;
  if (c === "SAR") {
    const off = (v) => !near(v, SAR_PEG, 0.01);
    if (last) return off(last[1]) ? { rate: last[1], day: last[0], days: f, src: "Frankfurter" } : { rate: SAR_PEG, day: today, days: new Map([...f].map(([d, v]) => [d, off(v) ? v : SAR_PEG])), src: "peg" };
    if (xa && !heard && off(xa.rate)) return { rate: xa.rate, day: xa.day, days: new Map(), src: "exchange-api" };
    if (was && was.rate > 0 && off(was.rate) && (heard || !xa)) return null;
    return { rate: SAR_PEG, day: today, days: new Map(), src: "peg" };
  }
  if (last && !(nowMs - Date.parse(last[0] + "T00:00:00Z") > 7 * DAY)) {
    if (heard && !near(last[1], was.rate, FX_JUMP) && !(xa && near(xa.rate, last[1], FX_JUMP))) return null;
    return { rate: last[1], day: last[0], days: f, src: "Frankfurter" };
  }
  return xa && !heard ? { rate: xa.rate, day: xa.day, days: new Map(), src: "exchange-api" } : null;
}
async function ecbRates(from) {
  const r = await getJson(`${ECB}/D.USD+JPY+GBP+CAD+SEK+CHF.EUR.SP00.A?startPeriod=${from}&format=csvdata`, { text: true });
  if (!r.ok || typeof r.j !== "string") return null;
  const lines = r.j.trim().split(/\r?\n/), head = lines.shift().split(","), ci = head.indexOf("CURRENCY"), ti = head.indexOf("TIME_PERIOD"), vi = head.indexOf("OBS_VALUE");
  if (ci < 0 || ti < 0 || vi < 0) return null;
  const perEur = new Map();
  for (const l of lines) {
    const c = l.split(","), d = Math.floor(Date.parse(c[ti] + "T00:00:00Z") / DAY), v = +c[vi];
    if (!isFinite(d) || !(v > 0)) continue;
    if (!perEur.has(d)) perEur.set(d, {});
    perEur.get(d)[c[ci]] = v;
  }
  const out = new Map();
  for (const [d, e] of [...perEur].sort((a, b) => a[0] - b[0])) {
    if (!(e.USD > 0) || !["JPY", "GBP", "CAD", "SEK", "CHF"].every((k) => e[k] > 0)) continue;
    out.set(d, { EUR: 1 / e.USD, JPY: e.JPY / e.USD, GBP: e.GBP / e.USD, CAD: e.CAD / e.USD, SEK: e.SEK / e.USD, CHF: e.CHF / e.USD });
  }
  return out.size ? out : null;
}
async function metalHistory(key, sym, range = "1M") {
  if (!key) return { none: "no key" };
  const r = await getJson(`${MC}/history/${encodeURIComponent(sym)}?range=${range}&interval=1d`, { headers: { authorization: "Bearer " + key }, tries: 1 });
  if (!r.ok) return { none: "HTTP " + r.status };
  const find = (o) => Array.isArray(o) ? o : o && typeof o === "object" ? Object.values(o).map(find).find((a) => a && a.length) || null : null;
  const bars = find(r.j) || [], out = new Map();
  for (const b of bars) {
    if (!b || typeof b !== "object") continue;
    const t0 = b.date ?? b.time ?? b.timestamp ?? b.t ?? b.datetime, c = +(b.close ?? b.c ?? b.price);
    const ms = typeof t0 === "number" ? t0 < 1e12 ? t0 * 1e3 : t0 : Date.parse(t0);
    if (isFinite(ms) && c > 0) out.set(isoDay(ms), c);
  }
  return out.size ? out : { none: "no bars (" + JSON.stringify(r.j).slice(0, 160) + ")" };
}
export {
  ECB,
  FRANK,
  FX_ASK,
  FX_JUMP,
  FX_OLD,
  MC,
  MC_CREDIT,
  MC_EVERY,
  MC_GAP_MAX,
  MC_MONTH,
  MC_STOP,
  MC_SYM,
  METALS_FIX,
  SAR_PEG,
  STEEL_MAX,
  XA_HOSTS,
  ecbRates,
  frankRates,
  fxOne,
  isoDay,
  keptMetals,
  mcGap,
  mcUsed,
  metalCharts,
  metalHistory,
  metalOk,
  xaDay,
  xaLatest,
  xaValues
};
