const CG_KEEP_MS = 864e5 - 15 * 6e4;
const CG_PARTS = { top: "top", stocks: "stocks", global: "dom", sectors: "sectors", stocksTot: null, fng: "fng" };
const empty = (v) => v == null || Array.isArray(v) && !v.length;
const srcOf = (v) => {
  if (Array.isArray(v)) return v.some((r) => r && r.src === "cg") ? "cg" : v.some((r) => r && r.src === "cmc") ? "cmc" : "";
  if (!v || typeof v !== "object") return "";
  return v.src === "cg" || v.src === "CoinGecko" ? "cg" : v.src === "cmc" ? "cmc" : "";
};
const cgContent = (k, v) => srcOf(v) === "cg";
function cgSettle(snap, old, nowMs, fresh, other, opts = {}) {
  const at0 = old && old.cgAt && typeof old.cgAt === "object" ? old.cgAt : {}, P = old && old.parts || {}, cgAt = {}, dropped = [];
  for (const k of Object.keys(CG_PARTS)) {
    const v = snap[k];
    if (empty(v)) continue;
    let t = 0;
    const s = srcOf(v), was = s === "cg" ? +at0[k] > 0 ? +at0[k] : Date.parse(k === "stocksTot" ? v.at : P[CG_PARTS[k]] || 0) || 0 : 0;
    if (k === "fng" && s === "cg" && +v.fetchedAt > 0) t = +v.fetchedAt;
    else if (fresh && fresh.has(k)) t = nowMs;
    else if (opts.cgPath) {
      if (s === "cg") t = was;
      else if (s !== "cmc" && +at0[k] > 0) t = +at0[k];
      else {
        if (k === "top") snap.top = [];
        else delete snap[k];
        if (CG_PARTS[k]) delete snap.parts[CG_PARTS[k]];
        dropped.push(k + " (not CoinGecko's)");
        continue;
      }
    } else if (other && other.has(k)) continue;
    else if (s === "cg") t = was;
    else continue;
    if (!(t > 0) || !(nowMs - t < CG_KEEP_MS)) {
      if (k === "top") snap.top = [];
      else delete snap[k];
      if (CG_PARTS[k]) delete snap.parts[CG_PARTS[k]];
      dropped.push(k);
      continue;
    }
    cgAt[k] = t;
  }
  const ts = Object.values(cgAt);
  if (ts.length) {
    snap.cgAt = cgAt;
    snap.fetchedAt = Math.min(...ts);
  } else {
    delete snap.cgAt;
    delete snap.fetchedAt;
  }
  return { cgAt, dropped };
}
function top500Alive(file, nowMs) {
  if (!file || !Array.isArray(file.top) || !file.top.length) return false;
  if (!cgContent("top", file.top)) return true;
  return +file.fetchedAt > 0 && nowMs - file.fetchedAt < CG_KEEP_MS;
}
export {
  CG_KEEP_MS,
  CG_PARTS,
  cgSettle,
  top500Alive
};
