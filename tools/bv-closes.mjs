const DAY = 864e5;
const dayNum = (s) => Math.floor(Date.parse(String(s).slice(0, 10) + "T00:00:00Z") / DAY);
const iso = (d) => new Date(d * DAY).toISOString().slice(0, 10);
const BV0 = dayNum("2009-01-01");
const BV_SETTLE_MS = 30 * 6e4;
const MAX_DAY_MOVE = 0.25;
const REVISIONS_DAYS = 30;
const KEEP = 200;
const bvLastFinal = (nowMs) => Math.floor((nowMs - BV_SETTLE_MS) / DAY) - 1;
function bvFinal(j, nowMs) {
  if (!j || !Array.isArray(j.data)) return null;
  const d0 = BV0 + (+j.start || 0), all = new Map();
  j.data.forEach((v, i) => {
    const c = +(typeof v === "number" ? v : Array.isArray(v) ? v[3] : v && (v.close ?? v.c));
    if (v != null && isFinite(c)) all.set(d0 + i, c);
  });
  const newest = all.size ? Math.max(...all.keys()) : null, out = new Map();
  for (const [d, c] of all) if (d < newest && d <= bvLastFinal(nowMs)) out.set(d, c);
  return out;
}
const bvUrl = (base, fromDay) => `${base}/api/series/price/day1?start=${Math.max(0, fromDay - BV0)}`;
const plausible = (v, prev) => v > 0 && isFinite(v) && (!(prev > 0) || Math.abs(v / prev - 1) <= MAX_DAY_MOVE);
const same = (a, b) => a === b || Math.abs(a / b - 1) <= 1e-9;
const releasedCount = (x) => x && Number.isInteger(x.nReleased) ? x.nReleased : x && Array.isArray(x.released) ? x.released.length : 0;
function recordRevisions(old, out, got, seenDay = null) {
  const d0 = dayNum(old.start), seen = new Set((old.revisions || []).map((r) => r[0] + "|" + r[2])), rev = (old.revisions || []).slice(), revised = [];
  for (const [d, v] of got) {
    const i = d - d0;
    if (i < 0 || i >= old.p.length || i < old.p.length - REVISIONS_DAYS || !(old.p[i] > 0) || Math.abs(v / old.p[i] - 1) <= 1e-9) continue;
    const r = [iso(d), old.p[i], v, seenDay ? iso(seenDay) : null];
    if (seen.has(r[0] + "|" + r[2])) continue;
    seen.add(r[0] + "|" + r[2]);
    rev.push(r);
    revised.push(r);
  }
  if (revised.length) out.revisions = rev.slice(-KEEP);
  return revised;
}
function extendCloses(out, got, { guard = false, nowMs = Date.now(), seenDay = null, nReleased = 0 } = {}) {
  const res = { added: 0, held: null, released: null }, d0 = dayNum(out.start);
  for (let d = d0 + out.p.length; got.has(d); d++) {
    const v = got.get(d), prev = out.p.length ? out.p[out.p.length - 1] : null;
    if (!guard || plausible(v, prev)) {
      out.p.push(v);
      res.added++;
      continue;
    }
    const h = out.held;
    if (h && h.day === iso(d) && v > 0 && same(h.value, v) && nowMs - h.since >= DAY && got.has(d + 1) && plausible(got.get(d + 1), v)) {
      out.p.push(v);
      res.added++;
      res.released = [iso(d), v];
      out.released = (out.released || []).concat([[iso(d), v, seenDay != null ? iso(seenDay) : null]]).slice(-KEEP);
      out.nReleased = nReleased + 1;
      delete out.held;
      continue;
    }
    if (!h || h.day !== iso(d) || !same(h.value, v)) out.held = { day: iso(d), value: v, since: nowMs };
    res.held = [iso(d), v];
    break;
  }
  if (out.held && dayNum(out.held.day) < d0 + out.p.length) delete out.held;
  return res;
}
export {
  BV0,
  BV_SETTLE_MS,
  DAY,
  KEEP,
  MAX_DAY_MOVE,
  REVISIONS_DAYS,
  bvFinal,
  bvLastFinal,
  bvUrl,
  dayNum,
  extendCloses,
  iso,
  plausible,
  recordRevisions,
  releasedCount
};
