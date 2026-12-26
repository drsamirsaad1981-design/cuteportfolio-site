const OWN_RE = /^own-(20[2-9]\d)\.json$/;
const ownYear = (f) => {
  const m = OWN_RE.exec(String(f || ""));
  return m ? +m[1] : null;
};
function ownOk(name, j) {
  const y = ownYear(name);
  if (y == null || !j || typeof j !== "object" || j.v !== 1 || j.year !== y || !j.ids || typeof j.ids !== "object" || Array.isArray(j.ids)) return false;
  const n = (Date.UTC(y + 1, 0, 1) - Date.UTC(y, 0, 1)) / 864e5, L = Object.entries(j.ids);
  return L.length > 0 && L.every(([id, a]) => /^[a-z0-9][a-z0-9._-]{0,99}$/.test(id) && Array.isArray(a) && a.length > 0 && a.length <= n && a.every((v) => v === null || typeof v === "number" && v > 0 && isFinite(v)));
}
function ownKeeps(name, j, kept) {
  if (!ownOk(name, j)) return false;
  if (!ownOk(name, kept)) return true;
  return Object.entries(kept.ids).every(([id, a]) => j.ids[id] && a.every((v, i) => v == null || j.ids[id][i] === v));
}
const ownAhead = (j, now = Date.now()) => {
  const n = Math.floor(now / 864e5) - Date.UTC(j.year, 0, 1) / 864e5;
  return Object.values(j.ids).some((a) => a.length > n);
};
export {
  OWN_RE,
  ownAhead,
  ownKeeps,
  ownOk,
  ownYear
};
