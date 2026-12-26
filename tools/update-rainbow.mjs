import fs from "node:fs";
import path from "node:path";
import * as C from "../samsam-core.js";
import { bvFinal, bvUrl, bvLastFinal, recordRevisions, extendCloses, releasedCount } from "./bv-closes.mjs";
const DAY = 864e5, FROM = C.rainbowDay(C.RAINBOW_FROM), CUT = C.rainbowDay("2017-08-17");
const REF = { a: -16.2511, b: 5.6129, n: 5930, to: "2026-11-11" };
const TOP_YEARS = [2011, 2013, 2017, 2021, 2025];
const HALVINGS = C.BTC_HALVINGS.map(C.rainbowDay);
const GEN = 4;
const HIST_FROM = C.rainbowDay("2012-01-01");
const r6 = (v) => +(+v).toPrecision(6), log = (...a) => console.log((new Date()).toISOString().slice(11, 19), "[rainbow]", ...a);
const BV = process.env.BV_API || "https://bitview.space";
const SRC = "Bitview daily price (bitview.space, CC BY 4.0)";
const SRC_MIXED = "Bitview daily price until 2017-08-16, Binance BTCUSDT daily close (UTC) until the switch to Bitview, Bitview after";
const EARLY = "bitview", LATE = "bitview";
const SWITCH_FAR = 0.02, SWITCH_FAR_SHARE = 0.04, SWITCH_RECENT_SHARE = 0.01, SWITCH_MEDIAN = 5e-3;
const fitDay = (d) => d - (d + 4) % 7;
function build(series, old, nowMs = Date.now(), cl = null) {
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
  const px = (x) => x && [C.rainbowIso(x[0]), r6(x[1]), ...x.slice(2)], cycles = C.btcCycles(rows, HALVINGS).map((c) => ({ n: c.n, h: px(c.h), hi: px(c.hi), lo: px(c.lo), ...c.mx ? { mx: px(c.mx) } : {} }));
  const weekly = rows.filter(([d]) => (d + 4) % 7 === 0 || d === last).map(([d, p]) => [d, r6(p)]);
  return { v: 1, gen: GEN, updated: new Date(nowMs).toISOString(), src: cl && cl.src !== "bitview" ? SRC_MIXED : SRC, fit, closes: rows.slice(-14).map(([d, p]) => [C.rainbowIso(d), r6(p)]), held: { band: held.band, since: C.rainbowIso(days[held.i]) }, moves: { y1: moves.filter((m) => C.rainbowDay(m[0]) > last - 365).length, last: moves.slice(-6) }, years: [...years.values()], peaks, w200, pi, cycles, tops: TOP_YEARS.filter((y) => top.has(y)).map((y) => {
    const t = top.get(y);
    return [t[0], t[1], r6(t[2]), t[3]];
  }), weekly, ...cl ? { cl } : {} };
}
const REF_BV = { a: 0.01, b: 3e-3 };
function matchesPublished(series, bvLate = false) {
  const f = C.rainbowFit([...series], FROM, C.rainbowDay(REF.to));
  const ta = bvLate ? REF_BV.a : 2e-3, tb = bvLate ? REF_BV.b : 5e-4;
  return { ok: !!f && Math.abs(f.b - REF.b) < tb && Math.abs(f.a - REF.a) < ta && f.n === REF.n, f };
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
async function bvDays(from, nowMs) {
  const out = bvFinal(await get(bvUrl(BV, from)), nowMs);
  if (!out) throw new Error("Bitview: no data");
  for (const d of [...out.keys()]) if (d < from || !(out.get(d) > 0) && d < CUT) out.delete(d);
  return out;
}
function switchCheck(kept, got, have) {
  const gaps = [];
  for (let d = CUT; d <= have; d++) {
    const a = got.get(d), b = kept.get(d);
    if (!(a > 0)) return { ok: false, why: "Bitview lacks " + C.rainbowIso(d) };
    if (b > 0) gaps.push(Math.abs(a / b - 1));
  }
  if (!gaps.length) return { ok: false, why: "nothing to compare" };
  const far = gaps.filter((g) => g > SWITCH_FAR).length, med = gaps.slice().sort((x, y) => x - y)[gaps.length >> 1];
  const last = gaps.slice(-365), farY = last.filter((g) => g > SWITCH_FAR).length;
  return { ok: far <= gaps.length * SWITCH_FAR_SHARE && farY <= last.length * SWITCH_RECENT_SHARE && med <= SWITCH_MEDIAN, why: `${far} of ${gaps.length} days over ${SWITCH_FAR * 100}% apart (${farY} of the last ${last.length}), median gap ${(med * 100).toFixed(3)}%`, far, farY, n: gaps.length, med };
}
const clOf = (f, last) => {
  const rel = Array.isArray(f.released) ? f.released : [];
  return { src: f.late === LATE ? "bitview" : null, day: C.rainbowIso(last), held: f.held ? f.held.day : null, released: releasedCount(f), releasedDay: rel.length ? rel[rel.length - 1][0] : null };
};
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
  const kept = readJson(F_DAY), old = readJson(F_RB), series = new Map(), want = bvLastFinal(nowMs);
  const keptOk = kept && kept.v === 1 && kept.start === C.RAINBOW_FROM && Array.isArray(kept.p);
  if (keptOk) kept.p.forEach((p, i) => {
    if (p > 0) series.set(FROM + i, +p);
  });
  let have = series.size ? Math.max(...series.keys()) : null, firstRun = false, refill = false, earlyNew = false, switched = false;
  const fresh = old && old.v === 1 && old.closes && old.closes.length && C.rainbowDay(old.closes[old.closes.length - 1][0]) === have;
  const early0 = !kept || kept.early === EARLY, late0 = !!kept && kept.late === LATE;
  const clNow = keptOk && have != null ? clOf(kept, have) : null, clSame = old && JSON.stringify(old.cl || null) === JSON.stringify(clNow);
  if (have != null && have >= want && fresh && old.gen === GEN && early0 && late0 && clSame && !kept.held) {
    log("up to date,", C.rainbowIso(have));
    return "same";
  }
  if (have != null && have >= CUT && fresh && (old.gen !== GEN || !clSame) && late0) {
    const R0 = build(series, old, nowMs, clNow);
    if (R0) {
      fs.writeFileSync(F_RB, JSON.stringify(R0));
      log("rewritten for make-up", GEN, "from the kept days (no request)");
      if (have >= want && !kept.held) return "written";
    }
  }
  const whole = have == null || have < CUT - 1 || !early0 || !late0;
  let got;
  try {
    got = await bvDays(whole ? FROM : Math.max(FROM, have - 29), nowMs);
    log("Bitview days:", got.size);
  } catch (e) {
    if (have == null) throw e;
    log("Bitview:", String(e && e.message).slice(0, 120), "— no new day this run (no other source stands in)");
    return "same";
  }
  if (have == null || have < CUT - 1) {
    const e = [...got].filter(([d]) => d >= FROM && d < CUT);
    if (e.length < 2400) throw new Error("Bitview: only " + e.length + " days before " + C.rainbowIso(CUT));
    series.clear();
    for (const [d, p] of e) series.set(d, p);
    have = CUT - 1;
    firstRun = true;
    log("early days (Bitview):", e.length);
  } else {
    if (!early0) {
      try {
        const e = [...got].filter(([d]) => d >= FROM && d < CUT);
        if (e.length < 2400) throw new Error("only " + e.length + " days");
        const t = new Map([...series].filter(([d]) => d >= CUT));
        for (const [d, p] of e) t.set(d, p);
        const m = matchesPublished(t, late0);
        if (!m.ok) throw new Error(`they do not give the line (b ${m.f && m.f.b.toFixed(4)} vs ${REF.b}, a ${m.f && m.f.a.toFixed(4)} vs ${REF.a}, days ${m.f && m.f.n} vs ${REF.n})`);
        series.clear();
        for (const [d, p] of [...t].sort((x2, y) => x2[0] - y[0])) series.set(d, p);
        refill = true;
        earlyNew = true;
        log("early days refilled from Bitview:", e.length, "· the line: b", m.f.b.toFixed(4), "a", m.f.a.toFixed(4), "days", m.f.n);
      } catch (err) {
        log("early days from Bitview: not this run —", String(err && err.message).slice(0, 160), "(the file stays as it was)");
      }
    }
    if (!late0) {
      const ck = switchCheck(series, got, have);
      if (ck.ok) {
        for (let d = CUT; d <= have; d++) series.set(d, got.get(d));
        switched = true;
        refill = true;
        log("late days now Bitview's:", have - CUT + 1, "·", ck.why);
      } else log("late days from Bitview: not this run —", ck.why, "(the kept days stay; tried again next run)");
    }
  }
  const last0 = Math.max(...series.keys()), p0 = [];
  for (let d = FROM; d <= last0; d++) p0.push(series.has(d) ? series.get(d) : null);
  const base = keptOk && !firstRun ? kept : {}, fileOld = { ...base, v: 1, start: C.RAINBOW_FROM, p: p0 };
  const file = { ...fileOld, p: p0.slice(), src: switched || firstRun || late0 ? SRC : SRC_MIXED, early: earlyNew || firstRun || early0 ? EARLY : kept.early, ...switched || firstRun || late0 ? { late: LATE } : {} };
  if (!(switched || firstRun || late0)) delete file.late;
  const revised = switched || firstRun || refill || !late0 ? [] : recordRevisions(fileOld, file, got, Math.floor(nowMs / DAY));
  const x = extendCloses(file, new Map([...got].filter(([d]) => d <= want)), { guard: !firstRun, nowMs, seenDay: Math.floor(nowMs / DAY), nReleased: releasedCount(kept) });
  if (revised.length) log("kept closes revised by Bitview since:", revised.length, "(recorded in the file; the kept values stay)");
  if (x.held) log("a new close is held back (over 25% in a day, or not above 0) — no new day until Bitview corrects it, or it is released after 24 h unchanged with a plausible next day");
  if (x.released) log("a held close was released: unchanged for 24 h and the next day plausible (listed in the file)");
  for (let i = 0; i < file.p.length; i++) if (file.p[i] > 0) series.set(FROM + i, file.p[i]);
  const last = FROM + file.p.length - 1;
  for (let d = Math.max(CUT, (have == null ? CUT : have) + 1); d <= last; d++) if (!series.has(d)) throw new Error("a day is missing: " + C.rainbowIso(d));
  const fileChanged = !keptOk || JSON.stringify(file) !== JSON.stringify(kept);
  if (!x.added && !firstRun && !refill && old && old.v === 1 && !fileChanged) {
    log("no new close yet (last", C.rainbowIso(have) + ")");
    return old.gen === GEN ? "same" : "written";
  }
  if (firstRun && last >= C.rainbowDay(REF.to)) {
    const m = matchesPublished(series, true);
    if (!m.ok) throw new Error(`these prices do not give the published line (b ${m.f && m.f.b.toFixed(4)} vs ${REF.b}, a ${m.f && m.f.a.toFixed(4)} vs ${REF.a}, days ${m.f && m.f.n} vs ${REF.n}) — nothing written`);
    log("checked against the published fit: b", m.f.b.toFixed(4), "a", m.f.a.toFixed(4), "days", m.f.n);
  }
  const R = build(series, refill ? null : old, nowMs, clOf(file, last));
  if (!R) throw new Error("not enough days: " + series.size);
  fs.writeFileSync(F_DAY, JSON.stringify(file));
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
  LATE,
  REF,
  REF_BV,
  SRC,
  SRC_MIXED,
  SWITCH_FAR,
  SWITCH_FAR_SHARE,
  SWITCH_MEDIAN,
  SWITCH_RECENT_SHARE,
  build,
  fitDay,
  main,
  matchesPublished,
  switchCheck
};
