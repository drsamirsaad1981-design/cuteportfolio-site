import * as C from "../samsam-core.js";
const WINDOW = 365, MIN_N = 180, MIN_SHORT = 120, CHANGE = 30;
const iso = C.rainbowIso, dn = C.rainbowDay;
function placeAt(m, d, minN = MIN_N) {
  if (!(m instanceof Map) || !m.has(d)) return null;
  const v = m.get(d);
  let n = 0, below = 0;
  for (const [k, x] of m) if (k < d && k > d - WINDOW) {
    n++;
    if (x < v) below++;
  }
  return n >= minN ? below / n * 100 : null;
}
function placeNow(m, minN = MIN_N) {
  if (!(m instanceof Map) || !m.size) return null;
  let d = -Infinity;
  for (const k of m.keys()) if (k > d) d = k;
  const p = placeAt(m, d, minN);
  return p == null ? null : { v: C.pillarRound(p), day: iso(d) };
}
function daysOf(file, ok = (v) => +v > 0) {
  const m = new Map();
  if (!file || !file.start || !Array.isArray(file.p)) return m;
  const d0 = dn(file.start);
  if (!isFinite(d0)) return m;
  file.p.forEach((v, i) => {
    if (v != null && isFinite(+v) && ok(+v, i)) m.set(d0 + i, +v);
  });
  return m;
}
function rainbowSeries(closes, back = WINDOW + 40) {
  const rows = [...closes].filter((r) => r[1] > 0).sort((a, b) => a[0] - b[0]), out = new Map();
  if (!rows.length) return out;
  const FROM = dn(C.RAINBOW_FROM), last = rows[rows.length - 1][0];
  let fit = null, fitAt = null;
  for (const [d, p] of rows) {
    if (d < last - back) continue;
    const fd = d - (d + 4) % 7;
    if (fd !== fitAt) {
      fit = C.rainbowFit(rows, FROM, fd);
      fitAt = fd;
    }
    if (fit && fit.hi > fit.lo) out.set(d, (C.rainbowDev(fit, d, p) - fit.lo) / (fit.hi - fit.lo));
  }
  return out;
}
function change30(m) {
  const out = new Map();
  for (const [d, v] of m) {
    const b = m.get(d - CHANGE);
    if (b > 0 && v > 0) out.set(d, (v / b - 1) * 100);
  }
  return out;
}
function dxySeries(rows) {
  const ks = [], dx = new Map();
  for (const r of [...rows].sort((a, b) => a[0] - b[0])) if (r && r[1] > 0 && !dx.has(r[0])) {
    ks.push(r[0]);
    dx.set(r[0], +r[1]);
  }
  const m = new Map();
  let j = 0;
  for (let d = ks[0]; ks.length && d <= ks[ks.length - 1]; d++) {
    while (j + 1 < ks.length && ks[j + 1] <= d) j++;
    let k = j;
    while (k > 0 && ks[k] > d - CHANGE) k--;
    if (ks[k] <= d - CHANGE) m.set(d, -(dx.get(ks[j]) / dx.get(ks[k]) - 1) * 100);
  }
  return m;
}
const STABLE_IDS = ["tether", "usd-coin"];
function stablesSeries(charts, ids = STABLE_IDS) {
  const sup = ids.map((id) => {
    const ch = charts && charts[id], m = new Map();
    if (ch && ch.p && ch.c) for (const k of Object.keys(ch.c)) {
      const c = +ch.c[k], p = +ch.p[k];
      if (c > 0 && p > 0) m.set(+k - 1, c / p);
    }
    return m;
  });
  const tot = new Map();
  if (sup.length && sup.every((m) => m.size)) {
    for (const [d, v] of sup[0]) if (sup.every((m) => m.has(d))) tot.set(d, sup.reduce((a, m) => a + m.get(d), 0));
  }
  return change30(tot);
}
function altSeries(idx) {
  const m = new Map();
  for (const r of Array.isArray(idx) ? idx : []) if (r && r[1] != null && isFinite(+r[1]) && isFinite(+r[0])) m.set(+r[0], +r[1]);
  return m;
}
const dxyPlace = (rows) => placeNow(dxySeries(rows || []));
const stablesPlace = (charts) => placeNow(stablesSeries(charts));
const altPlace = (idx) => placeNow(altSeries(idx), MIN_SHORT);
const OWN_INPUTS = ["rainbow", "mvrv", "funding", "dxy"];
const okIn = (x) => !!(x && Number.isInteger(x.v) && x.v >= 0 && x.v <= 100 && /^\d{4}-\d{2}-\d{2}$/.test(x.day || ""));
function ownPillars(old) {
  const was = old && old.v === 1 && old.in && typeof old.in === "object" ? old.in : null, out = {};
  if (!was) return null;
  for (const k of OWN_INPUTS) if (okIn(was[k])) out[k] = { v: was[k].v, day: was[k].day };
  return Object.keys(out).length ? { v: 1, in: out, ...typeof old.at === "string" ? { at: old.at } : {} } : null;
}
function pillarsPart({ btcday = null, mvrv = null, fhist = null, dxy = null, old = null, nowMs = Date.now() } = {}) {
  const made = { rainbow: placeNow(rainbowSeries(daysOf(btcday))), mvrv: placeNow(daysOf(mvrv, (v) => v > 0 && v < 1e3)), funding: placeNow(daysOf(fhist, (v, i) => !fhist.k || fhist.k[i] !== "")), dxy: okIn(dxy) ? { v: dxy.v, day: dxy.day } : null };
  const was = old && old.v === 1 && old.in ? old.in : {}, out = {};
  for (const k of OWN_INPUTS) {
    const x = okIn(made[k]) ? made[k] : okIn(was[k]) ? { v: was[k].v, day: was[k].day } : null;
    if (x) out[k] = x;
  }
  return Object.keys(out).length ? { v: 1, in: out, at: new Date(nowMs).toISOString() } : null;
}
export {
  CHANGE,
  MIN_N,
  MIN_SHORT,
  OWN_INPUTS,
  STABLE_IDS,
  WINDOW,
  altPlace,
  altSeries,
  change30,
  daysOf,
  dxyPlace,
  dxySeries,
  ownPillars,
  pillarsPart,
  placeAt,
  placeNow,
  rainbowSeries,
  stablesPlace,
  stablesSeries
};
