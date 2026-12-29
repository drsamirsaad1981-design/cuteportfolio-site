const SOSO = "https://openapi.sosovalue.com/openapi/v1";
const norm = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const core = (s) => norm(String(s || "").replace(/\s+(coin|token|network|protocol)$/i, ""));
function match(row, list) {
  const l = list.filter((x) => norm(x.symbol) === norm(row.sym));
  if (!l.length) return null;
  const n = core(row.name), hit = l.filter((x) => {
    const y = core(x.full_name || x.name);
    return y && n && (y === n || y.length > 3 && n.length > 3 && (y.includes(n) || n.includes(y)) || y === norm(row.id));
  });
  return hit.length === 1 ? String(hit[0].currency_id || hit[0].id) : null;
}
function sosoClient(key, { fetchFn = fetch, base = SOSO } = {}) {
  return async (p) => {
    try {
      const x = await fetchFn(base + p, { headers: { "x-soso-api-key": key, accept: "application/json" }, signal: AbortSignal.timeout(12e3) }), j = await x.json().catch(() => null), h = x.headers.get("x-ratelimit-remaining-month");
      return { d: x.ok && j ? j.data : null, left: h == null || h === "" ? null : +h, status: x.status };
    } catch (_) {
      return null;
    }
  };
}
export {
  SOSO,
  match,
  sosoClient
};
