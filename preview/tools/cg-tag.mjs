const CG_FROM = null;
const CG = "cg";
const LEGACY_CG_UNTIL = Date.parse("2026-12-01T00:00:00Z");
const isCg = (src) => {
  if (typeof src !== "string") return false;
  const v = src.trim().toLowerCase();
  return v === "cg" || /^cg[\s._:/-]/.test(v) || v.includes("coingecko");
};
const isAll = (v) => typeof v === "string" && v.trim().toLowerCase() === "all";
const H = 36e5, DAY = 864e5;
function strictTime(s) {
  if (s == null) return null;
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(s.trim())) throw new Error("not a time with Z or an offset: " + s);
  const t = Date.parse(s);
  if (!Number.isFinite(t)) throw new Error("not a time: " + s);
  return t;
}
function toRanges(set, step = H) {
  const ks = [...set].filter((k) => Number.isFinite(k)).sort((a, b) => a - b), out = [];
  for (const k of ks) {
    const last = out[out.length - 1];
    if (last && k - last[1] <= step) last[1] = Math.max(last[1], k);
    else out.push([k, k]);
  }
  return out;
}
function fromRanges(ranges, step = H) {
  const s = new Set();
  for (const r of Array.isArray(ranges) ? ranges : []) {
    const a = +(r && r[0]), b = +(r && r[1]);
    if (!(a > 0) || !(b >= a) || (b - a) / step > 2e5) continue;
    for (let t = a; t <= b; t += step) s.add(t);
  }
  return s;
}
const inRanges = (ranges, t) => (Array.isArray(ranges) ? ranges : []).some((r) => r && t >= r[0] && t <= r[1]);
function purgePFile(f, { legacy = false } = {}) {
  if (!f || !Array.isArray(f.p) || !(f.t0 > 0)) return { file: f, cg: 0, legacy: 0, changed: false };
  const step = +f.step || H, tagFrom = f.tagFrom != null && Number.isFinite(+f.tagFrom) ? +f.tagFrom : Infinity, p = f.p.slice();
  let cg = 0, old = 0;
  for (let i = 0; i < p.length; i++) {
    if (!(p[i] > 0)) continue;
    const t = f.t0 + i * step;
    if (inRanges(f.cgh, t)) {
      p[i] = 0;
      cg++;
    } else if (t < tagFrom) {
      old++;
      if (legacy) p[i] = 0;
    }
  }
  const legacyCut = legacy ? old : 0;
  if (!cg && !legacyCut) return { file: f, cg: 0, legacy: old, changed: false };
  let a = 0, b = p.length - 1;
  while (a <= b && !(p[a] > 0)) a++;
  while (b >= a && !(p[b] > 0)) b--;
  if (a > b) return { file: null, cg, legacy: old, changed: true };
  const out = { ...f, t0: f.t0 + a * step, p: p.slice(a, b + 1) };
  delete out.cgh;
  out.full = false;
  return { file: out, cg, legacy: old, changed: true };
}
function purgeClose(c, { legacy = false } = {}) {
  if (!c || !c.p || typeof c.p !== "object") return { file: c, n: 0, changed: false };
  const ids = new Set(Array.isArray(c.cg) ? c.cg : []), untagged = !Array.isArray(c.cg);
  const p = {};
  let n = 0;
  for (const [id, v] of Object.entries(c.p)) {
    if (ids.has(id) || legacy && untagged) {
      n++;
      continue;
    }
    p[id] = v;
  }
  if (!n) return { file: c, n: 0, changed: false };
  const out = { ...c, p };
  delete out.cg;
  return { file: out, n, changed: true };
}
function reindex(index, files) {
  const coins = {};
  for (const [name, f] of Object.entries(files)) {
    if (!/\.json$/.test(name) || name === "index.json" || name === "close.json" || !f || !Array.isArray(f.p)) continue;
    coins[name.replace(/\.json$/, "")] = [f.t0, f.t0 + (f.p.length - 1) * (+f.step || H)];
  }
  return { ...index || {}, coins };
}
function purgeJson(obj) {
  const removed = [];
  if (!obj || typeof obj !== "object") return { value: obj, removed };
  if (!Array.isArray(obj) && isCg(obj.src)) return { value: void 0, removed: ["(whole file: src)"] };
  if (obj.prov && isAll(obj.prov.cg)) return { value: void 0, removed: ["(whole file)"] };
  const walk = (node, at) => {
    if (Array.isArray(node)) {
      const out2 = [];
      node.forEach((x, i) => {
        if (x && typeof x === "object" && !Array.isArray(x) && isCg(x.src)) removed.push(`${at}[${i}]`);
        else out2.push(walk(x, `${at}[${i}]`));
      });
      return out2;
    }
    if (!node || typeof node !== "object") return node;
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      const p = at ? at + "." + k : k;
      if (v && typeof v === "object" && !Array.isArray(v) && isCg(v.src)) {
        removed.push(p);
        continue;
      }
      out[k] = walk(v, p);
    }
    return out;
  };
  let value = obj;
  const keys = obj.prov && Array.isArray(obj.prov.cg) ? obj.prov.cg : [];
  if (keys.length) {
    value = { ...obj };
    for (const k of keys) if (k in value && k !== "prov") {
      delete value[k];
      removed.push(k);
    }
    value.prov = { ...obj.prov, cg: [] };
  }
  value = walk(value, "");
  return { value, removed };
}
const cgFromOf = (v) => {
  const t = typeof v === "number" ? v : Date.parse(v || "");
  return Number.isFinite(t) ? t : null;
};
const inEra = (t, cgFrom, cgUntil) => {
  const f = cgFromOf(cgFrom), u = cgFromOf(cgUntil);
  return f != null && t != null && t >= f && (u == null || t < u);
};
function pointIsCg(pt, cgFrom, cgUntil = null) {
  if (!pt || typeof pt !== "object") return false;
  if (pt.s != null) return isCg(pt.s);
  return inEra(Number.isFinite(+pt.t) ? +pt.t : null, cgFrom, cgUntil);
}
function purgeSnapDay(doc, cgFrom, cgUntil = null) {
  const out = { ...doc || {} };
  let removed = 0, kept = 0;
  for (const field of ["p", "h"]) {
    const m = doc && doc[field];
    if (!m || typeof m !== "object") continue;
    const next = {};
    for (const [k, pt] of Object.entries(m)) {
      if (pointIsCg(pt, cgFrom, cgUntil)) removed++;
      else {
        next[k] = pt;
        kept++;
      }
    }
    out[field] = next;
  }
  if (!removed) return { doc, removed: 0, kept, changed: false };
  const empty = !Object.keys(out.p || {}).length && !Object.keys(out.h || {}).length && Object.keys(out).every((k) => k === "p" || k === "h");
  return { doc: empty ? null : out, removed, kept, changed: true };
}
function zakatIsCg(z, cgFrom, cgUntil = null) {
  if (!z || typeof z !== "object") return false;
  if (z.src != null) return isCg(z.src);
  return inEra(cgFromOf(z.at), cgFrom, cgUntil);
}
const copyIsCg = (at, cgFrom, cgUntil = null) => inEra(cgFromOf(at), cgFrom, cgUntil);
const COPY_MARKET_KEYS = ["currentPrice", "change24h"];
function stripCopy(obj) {
  let n = 0;
  const strip = (list) => Array.isArray(list) ? list.map((c) => {
    if (!c || typeof c !== "object") return c;
    const o = { ...c };
    for (const k of COPY_MARKET_KEYS) if (k in o) {
      delete o[k];
      n++;
    }
    return o;
  }) : list;
  if (!obj || typeof obj !== "object") return { obj, n };
  const legacy = obj.legacy ? { ...obj.legacy, coins: strip(obj.legacy.coins), archivedCoins: strip(obj.legacy.archivedCoins) } : obj.legacy;
  return { obj: { ...obj, legacy }, n };
}
function purgeLegacy(name, obj, until = LEGACY_CG_UNTIL) {
  const removed = [], cut = Math.floor(until / DAY);
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return { value: obj, removed };
  if (name === "hist.json") {
    const out = {};
    for (const [id, h] of Object.entries(obj)) {
      if (!h || typeof h !== "object") {
        out[id] = h;
        continue;
      }
      if (h.src == null) {
        removed.push(id);
        continue;
      }
      const d = {};
      let n = 0;
      for (const [k, v] of Object.entries(h.d || {})) {
        if (+k < cut) n++;
        else d[k] = v;
      }
      if (n) {
        out[id] = { ...h, d, deep: false, full: false };
        removed.push(`${id}.d (${n} days)`);
      } else out[id] = h;
    }
    return { value: out, removed };
  }
  if (name === "alt.json") {
    const out = { ...obj };
    for (const k of ["live", "dom", "domUsdt"]) if (out[k] && typeof out[k] === "object" && !Array.isArray(out[k])) {
      const o = {};
      let n = 0;
      for (const [d, v] of Object.entries(out[k])) {
        if (+d < cut) n++;
        else o[d] = v;
      }
      if (n) {
        out[k] = o;
        removed.push(`${k} (${n} days)`);
      }
    }
    for (const k of ["idx", "ethbtc", "domEst", "usdtEst"]) if (Array.isArray(out[k])) {
      const a = out[k].filter((r) => !(Array.isArray(r) && +r[0] < cut)), n = out[k].length - a.length;
      if (n) {
        out[k] = a;
        removed.push(`${k} (${n} days)`);
      }
    }
    return { value: out, removed };
  }
  if (name === "market.json" && obj.global && typeof obj.global === "object" && "cg" in obj.global) {
    const g = { ...obj.global };
    delete g.cg;
    return { value: { ...obj, global: g }, removed: ["global.cg"] };
  }
  return { value: obj, removed };
}
export {
  CG,
  CG_FROM,
  COPY_MARKET_KEYS,
  LEGACY_CG_UNTIL,
  copyIsCg,
  fromRanges,
  inRanges,
  isCg,
  pointIsCg,
  purgeClose,
  purgeJson,
  purgeLegacy,
  purgePFile,
  purgeSnapDay,
  reindex,
  strictTime,
  stripCopy,
  toRanges,
  zakatIsCg
};
