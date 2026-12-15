import fs from "node:fs";
import path from "node:path";
import * as C from "../samsam-core.js";
const DAY = 864e5, FROM = C.rainbowDay(C.RAINBOW_FROM), CUT = C.rainbowDay("2017-08-17");
const REF = { a: -16.2511, b: 5.6129, n: 5930, to: "2026-11-11" };
const TOP_YEARS = [2011, 2013, 2017, 2021, 2025];
const HALVINGS = ["2012-11-28", "2016-07-09", "2020-05-11", "2024-04-20"].map(C.rainbowDay);
const GEN = 3;
const HIST_FROM = C.rainbowDay("2012-01-01");
const r6 = (v) => +(+v).toPrecision(6), log = (...a) => console.log((new Date()).toISOString().slice(11, 19), "[rainbow]", ...a);
const BN = process.env.BN_API || "https://data-api.binance.vision/api/v3";
const BV = process.env.BV_API || "https://bitview.space", BV0 = C.rainbowDay("2009-01-01");
const SRC = "Bitview daily price until 2017-08-16, Binance BTCUSDT daily close (UTC) after";
const EARLY = "bitview";
const fitDay = (d) => d - (d + 4) % 7;
function build(series, old, nowMs = Date.now()) {
  const days = [...series.keys()].filter((d) => d >= FROM && series.get(d) > 0).sort((x, y) => x - y);
  if (days.length < 2e3) return null;
  const last = days[days.length - 1], to = fitDay(last), rows = days.map((d) => [d, series.get(d)]);
  const kept = old && old.v === 1 && old.fit && old.fit.to === C.rainbowIso(to) && old.fit.b > 0 && old.fit.hi > old.fit.lo ? old.fit : null;
  const fit = kept || (() => {
    const f = C.rainbowFit(rows, FROM, to);
    return f && { ...f, from: C.RAINBOW_FROM, to: C.rainbowIso(to), loDay: C.rainbowIso(f.loDay), hiDay: C.rainbowIso(f.hiDay), share: f.share.map((x) => +x.toFixed(2)) };
  })();
  if (!fit) return null;
  const bands = rows.map(([d, p]) => C.rainbowBand(fit, C.rainbowDev(fit, d, p))), heldAll = C.rainbowHeldAll(bands), held = C.rainbowHeld(bands);
  const moves = [];
  for (let k = 1; k < heldAll.length; k++) if (heldAll[k] !== heldAll[k - 1]) moves.push([C.rainbowIso(days[k - 1]), heldAll[k - 1], heldAll[k]]);
  const yearOf = (d) => +C.rainbowIso(d).slice(0, 4), years = new Map(), top = new Map();
  days.forEach((d, k) => {
    const y = yearOf(d), r = years.get(y) || [y, 9, 1];
    r[1] = Math.min(r[1], heldAll[k]);
    r[2] = Math.max(r[2], heldAll[k]);
    years.set(y, r);
    const t = top.get(y);
    if (!t || rows[k][1] > t[2]) top.set(y, [y, C.rainbowIso(d), rows[k][1], bands[k]]);
  });
  const peaks = [];
  for (let c = 0; c <= HALVINGS.length; c++) {
    const a = c ? HALVINGS[c - 1] : FROM, b = c < HALVINGS.length ? HALVINGS[c] : Infinity;
    let best = 0, at = null;
    days.forEach((d, k) => {
      if (d >= a && d < b && heldAll[k] > best) {
        best = heldAll[k];
        at = d;
      }
    });
    if (at != null) peaks.push([yearOf(at), best, C.rainbowIso(at)]);
  }
  const w200s = C.btcW200(rows), w200 = (() => {
    if (!w200s.length) return null;
    let k = 0, n = 0, under = 0, lastU = null, span = null;
    const spans = [];
    for (const [d, p] of rows) {
      while (k + 1 < w200s.length && w200s[k + 1][0] <= d) k++;
      if (w200s[k][0] > d) continue;
      n++;
      const u = p < w200s[k][1];
      if (u) {
        under++;
        lastU = d;
        if (span && span[1] === d - 1) span[1] = d;
        else {
          span = [d, d];
          spans.push(span);
        }
      }
    }
    const end = w200s[w200s.length - 1];
    return { ma: r6(end[1]), day: C.rainbowIso(end[0]), weeks: 200, since: C.rainbowIso(w200s[0][0]), under: { days: under, of: n, pct: +(under / n * 100).toFixed(1), last: lastU == null ? null : C.rainbowIso(lastU), spans: spans.filter((x) => x[1] - x[0] >= 6).slice(-4).map((x) => [C.rainbowIso(x[0]), C.rainbowIso(x[1]), x[1] - x[0] + 1]) } };
  })();
  const pis = C.btcPi(rows), pi = (() => {
    if (!pis.length) return null;
    const end = pis[pis.length - 1], pk = [], crosses = [];
    for (let c = 0; c <= HALVINGS.length; c++) {
      const a = c ? HALVINGS[c - 1] : FROM, b = c < HALVINGS.length ? HALVINGS[c] : Infinity;
      let best = null;
      for (const x of pis) if (x[0] >= a && x[0] < b && (!best || x[1] > best[1])) best = x;
      if (best) pk.push([yearOf(best[0]), +best[1].toFixed(1), C.rainbowIso(best[0])]);
    }
    for (let i = 1; i < pis.length; i++) if (pis[i][1] >= 100 && pis[i - 1][1] < 100) crosses.push(C.rainbowIso(pis[i][0]));
    const H = pis.filter((x) => x[0] >= HIST_FROM), lo = H.reduce((a, b) => b[1] < a[1] ? b : a), hi = H.reduce((a, b) => b[1] > a[1] ? b : a);
    const hist = { from: "2012-01-01", days: H.length, under: +(H.filter((x) => x[1] < end[1]).length / H.length * 100).toFixed(1), lo: [+lo[1].toFixed(1), C.rainbowIso(lo[0])], hi: [+hi[1].toFixed(1), C.rainbowIso(hi[0])] };
    return { day: C.rainbowIso(end[0]), ratio: +end[1].toFixed(2), d111: r6(end[2]), d350x2: r6(end[3]), peaks: pk, crosses, hist };
  })();
  const weekly = rows.filter(([d]) => (d + 4) % 7 === 0 || d === last).map(([d, p]) => [d, r6(p)]);
  return { v: 1, gen: GEN, updated: new Date(nowMs).toISOString(), src: SRC, fit, closes: rows.slice(-14).map(([d, p]) => [C.rainbowIso(d), r6(p)]), held: { band: held.band, since: C.rainbowIso(days[held.i]) }, moves: { y1: moves.filter((m) => C.rainbowDay(m[0]) > last - 365).length, last: moves.slice(-6) }, years: [...years.values()], peaks, w200, pi, tops: TOP_YEARS.filter((y) => top.has(y)).map((y) => {
    const t = top.get(y);
    return [t[0], t[1], r6(t[2]), t[3]];
  }), weekly };
}
function matchesPublished(series) {
  const f = C.rainbowFit([...series], FROM, C.rainbowDay(REF.to));
  return { ok: !!f && Math.abs(f.b - REF.b) < 5e-4 && Math.abs(f.a - REF.a) < 2e-3 && f.n === REF.n, f };
}
async function get(url, extra) {
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (cute-portfolio rainbow)", accept: "application/json", ...extra || {} }, signal: AbortSignal.timeout(45e3) });
      if (r.ok) return await r.json();
      if (r.status !== 429 && r.status < 500) throw new Error("HTTP " + r.status);
    } catch (e) {
      if (i === 2 || /HTTP 4/.test(String(e.message))) throw e;
    }
    await new Promise((z) => setTimeout(z, process.env.RB_FAST ? 10 : 2500 * (i + 1)));
  }
  throw new Error("no answer");
}
async function bvDays(from, to, nowMs) {
  const out = new Map(), j = await get(`${BV}/api/series/price/day1?start=${Math.max(0, from - BV0)}`);
  if (!j || !Array.isArray(j.data)) throw new Error("Bitview: no data");
  const d0 = BV0 + (+j.start || 0), open = Math.floor(nowMs / DAY);
  j.data.forEach((v, i) => {
    const d = d0 + i, c = +(typeof v === "number" ? v : Array.isArray(v) ? v[3] : v && (v.close ?? v.c));
    if (c > 0 && d >= from && d <= to && d < open) out.set(d, c);
  });
  return out;
}
const early = (nowMs) => bvDays(FROM, CUT - 1, nowMs);
async function binance(from, nowMs) {
  const out = new Map();
  let t = from * DAY;
  for (let i = 0; i < 8; i++) {
    const k = await get(`${BN}/klines?symbol=BTCUSDT&interval=1d&startTime=${t}&limit=1000`);
    if (!Array.isArray(k) || !k.length) break;
    k.forEach((c) => {
      if (c[6] < nowMs && +c[4] > 0) out.set(Math.floor(c[0] / DAY), +c[4]);
    });
    if (k.length < 1e3) break;
    t = k[k.length - 1][0] + DAY;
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
async function main(dir, nowMs = Date.now()) {
  const OUT = path.resolve(dir, "m"), F_DAY = path.join(OUT, "btcday.json"), F_RB = path.join(OUT, "rainbow.json");
  fs.mkdirSync(OUT, { recursive: true });
  const kept = readJson(F_DAY), old = readJson(F_RB), series = new Map(), want = Math.floor(nowMs / DAY) - 1;
  if (kept && kept.v === 1 && kept.start === C.RAINBOW_FROM && Array.isArray(kept.p)) kept.p.forEach((p2, i) => {
    if (p2 > 0) series.set(FROM + i, +p2);
  });
  let have = series.size ? Math.max(...series.keys()) : null, firstRun = false, refill = false;
  const fresh = old && old.v === 1 && old.closes && old.closes.length && C.rainbowDay(old.closes[old.closes.length - 1][0]) === have;
  const early0 = !kept || kept.early === EARLY;
  if (have != null && have >= want && fresh && old.gen === GEN && early0) {
    log("up to date,", C.rainbowIso(have));
    return "same";
  }
  if (have != null && have >= CUT && fresh && old.gen !== GEN) {
    const R0 = build(series, old, nowMs);
    if (R0) {
      fs.writeFileSync(F_RB, JSON.stringify(R0));
      log("rewritten for make-up", GEN, "from the kept days (no request)");
      if (have >= want) return "written";
    }
  }
  if (have == null || have < CUT - 1) {
    const e = await early(nowMs);
    if (e.size < 2400) throw new Error("Bitview: only " + e.size + " days before " + C.rainbowIso(CUT));
    series.clear();
    for (const [d, p2] of e) series.set(d, p2);
    have = CUT - 1;
    firstRun = true;
    log("early days (Bitview):", e.size);
  } else if (kept && kept.early !== EARLY) {
    try {
      const e = await early(nowMs);
      if (e.size < 2400) throw new Error("only " + e.size + " days");
      const t = new Map([...series].filter(([d]) => d >= CUT));
      for (const [d, p2] of e) t.set(d, p2);
      const m = matchesPublished(t);
      if (!m.ok) throw new Error(`they do not give the line (b ${m.f && m.f.b.toFixed(4)} vs ${REF.b}, a ${m.f && m.f.a.toFixed(4)} vs ${REF.a}, days ${m.f && m.f.n} vs ${REF.n})`);
      series.clear();
      for (const [d, p2] of [...t].sort((x, y) => x[0] - y[0])) series.set(d, p2);
      refill = true;
      log("early days refilled from Bitview:", e.size, "· the line: b", m.f.b.toFixed(4), "a", m.f.a.toFixed(4), "days", m.f.n);
    } catch (err) {
      log("early days from Bitview: not this run —", String(err && err.message).slice(0, 160), "(the file stays as it was)");
    }
  }
  let late;
  try {
    late = await binance(have + 1, nowMs);
    log("Binance closes:", late.size);
  } catch (e) {
    log("Binance:", e.message, "→ Bitview");
    late = await bvDays(have + 1, Math.floor(nowMs / DAY) - 1, nowMs);
    log("Bitview prices:", late.size);
  }
  let added = 0;
  for (const [d, p2] of late) if (d > have && d <= want) {
    series.set(d, p2);
    added++;
  }
  if (!added && !firstRun && !refill && old && old.v === 1) {
    log("no new close yet (last", C.rainbowIso(have) + ")");
    return old.gen === GEN ? "same" : "written";
  }
  const last = Math.max(...series.keys());
  for (let d = Math.max(CUT, have + 1); d <= last; d++) if (!series.has(d)) throw new Error("a day is missing: " + C.rainbowIso(d));
  if (firstRun && last >= C.rainbowDay(REF.to)) {
    const m = matchesPublished(series);
    if (!m.ok) throw new Error(`these prices do not give the published line (b ${m.f && m.f.b.toFixed(4)} vs ${REF.b}, a ${m.f && m.f.a.toFixed(4)} vs ${REF.a}, days ${m.f && m.f.n} vs ${REF.n}) — nothing written`);
    log("checked against the published fit: b", m.f.b.toFixed(4), "a", m.f.a.toFixed(4), "days", m.f.n);
  }
  const R = build(series, refill ? null : old, nowMs);
  if (!R) throw new Error("not enough days: " + series.size);
  const p = [];
  for (let d = FROM; d <= last; d++) p.push(series.has(d) ? series.get(d) : null);
  fs.writeFileSync(F_DAY, JSON.stringify({ v: 1, start: C.RAINBOW_FROM, src: R.src, early: EARLY, p }));
  fs.writeFileSync(F_RB, JSON.stringify(R));
  const now = C.rainbowRead(R, nowMs);
  log("fit to", R.fit.to, "b", R.fit.b.toFixed(4), "a", R.fit.a.toFixed(4), "days", R.fit.n, "· close", R.closes[R.closes.length - 1].join(" "), "· band", R.held.band, "since", R.held.since, now && now.pending ? "(last close in " + now.pending + ")" : "", "· moves in a year", R.moves.y1, "· 200-week average", R.w200 && R.w200.ma, R.w200 && "(under it on " + R.w200.under.days + " days)", "· Pi Cycle", R.pi && R.pi.ratio + "%");
  return "written";
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main(process.argv[2] || "out").catch((e) => {
    log("FAILED:", e.message);
    process.exit(1);
  });
}
export {
  EARLY,
  REF,
  SRC,
  build,
  fitDay,
  main,
  matchesPublished
};
