const CMC_LOGO = (id) => `https://s2.coinmarketcap.com/static/img/coins/64x64/${id}.png`;
const H = 36e5, H4 = 4 * H, D7 = 7 * 24 * H;
const p6 = (v) => +(+v).toPrecision(6);
function cmcRow(c, appId) {
  const q = c.quote && c.quote.USD || {};
  return { id: appId || "cmc-" + c.id, cmc: c.id, slug: /^[a-z0-9][a-z0-9-]{0,99}$/.test(String(c.slug || "")) ? c.slug : void 0, sym: String(c.symbol || "").toUpperCase(), name: c.name || "", img: CMC_LOGO(c.id), rank: c.cmc_rank || null, price: +q.price || 0, mcap: +q.market_cap || 0, vol: +q.volume_24h || 0, ch24: q.percent_change_24h != null ? +q.percent_change_24h : null, ch7: q.percent_change_7d != null ? +q.percent_change_7d : null, ch30: q.percent_change_30d != null ? +q.percent_change_30d : null, spark: [], spark24: [] };
}
const STOCK_TAG = /^(tokenized-stock|tokenized-etfs|bstocks|xstocks-ecosystem|ondo-stocks-ecosystem|rtokens|robinhood-stock)$/;
const STOCK_NAME = /\btokenized\s+(b?stocks?|etfs?)\b|\btokenized\s+assets\s*\(ondo\)|\(ondo\s+tokenized\)|^ondo\s.*\b(portfolio|powered\s+by\s+blackrock)\b|\bpre-ipo\s+stock\b|\(xstock\)/i;
function isTokenStock(c, byName) {
  const tags = (c && c.tags || []).map((t) => String(t && (t.slug || t) || "").toLowerCase());
  const nm = c && c.name || "";
  return tags.some((t) => STOCK_TAG.test(t)) || STOCK_NAME.test(nm) || !!(byName && byName({ sym: c && c.symbol, name: nm }));
}
function matchIds(map, list, known) {
  map = { ...map || {} };
  const used = new Set(Object.values(map)), bySym = new Map();
  for (const r of known || []) {
    if (!r || !r.id || /^cmc-/.test(r.id)) continue;
    const k = String(r.sym || "").toUpperCase();
    (bySym.get(k) || bySym.set(k, []).get(k)).push(r);
  }
  for (const c of list || []) {
    if (!c || c.id == null || map[c.id]) continue;
    const mc = +(c.quote && c.quote.USD && c.quote.USD.market_cap || 0), sym = String(c.symbol || "").toUpperCase();
    const cand = (bySym.get(sym) || []).filter((r) => !used.has(r.id) && (!(mc > 0) || !(r.mcap > 0) || r.mcap / mc < 2 && mc / r.mcap < 2)).sort((a, b) => Math.abs(Math.log((a.mcap || 1) / (mc || 1))) - Math.abs(Math.log((b.mcap || 1) / (mc || 1))));
    if (cand[0]) {
      map[c.id] = cand[0].id;
      used.add(cand[0].id);
    }
  }
  return map;
}
function sparkAdd(store, id, price, nowMs) {
  if (!(price > 0)) return;
  const e = store.s[id] || (store.s[id] = { f: [], h: [] });
  const put = (arr, step, keep) => {
    const t = Math.floor(nowMs / step) * step, last = arr[arr.length - 1];
    if (last && last[0] === t) last[1] = p6(price);
    else arr.push([t, p6(price)]);
    while (arr.length && arr[0][0] < nowMs - keep) arr.shift();
  };
  put(e.f, H4, D7 + H4);
  put(e.h, H, 25 * H);
  e.at = nowMs;
}
function edge(a) {
  if (!a || a.length < 6 || !(a[0] > 0) || !(a[1] > 0)) return a;
  const j0 = Math.abs(a[0] / a[1] - 1);
  let mx = 0;
  for (let i = 2; i < Math.min(a.length, 12); i++) if (a[i - 1] > 0) mx = Math.max(mx, Math.abs(a[i] / a[i - 1] - 1));
  if (j0 > 0.05 && j0 > 3 * mx) {
    a = a.slice();
    a[0] = a[1];
  }
  return a;
}
function sparkOf(store, id, price) {
  const e = store.s[id];
  if (!e) return { spark: [], spark24: [] };
  const f = e.f.map((x) => x[1]), h = e.h.map((x) => x[1]);
  if (price > 0) {
    if (f.length) f[f.length - 1] = p6(price);
    if (h.length) h[h.length - 1] = p6(price);
  }
  return { spark: edge(f), spark24: edge(h) };
}
const sparkShort = (store, ids, nowMs) => ids.filter((id) => {
  const e = store.s[id];
  return !e || !e.f.length || e.f[0][0] > nowMs - 5 * 24 * H || e.filled !== 1;
});
function sparkFill(store, data, kind, nowMs) {
  const per = Array.isArray(data) ? data : data && Array.isArray(data.quotes) ? [data] : Object.values(data || {}).flat();
  let n = 0;
  for (const c of per) {
    if (!c || c.id == null || !Array.isArray(c.quotes)) continue;
    const e = store.s[c.id] || (store.s[c.id] = { f: [], h: [] }), step = kind === "h" ? H : H4, keep = kind === "h" ? 25 * H : D7 + H4;
    const m = new Map(e[kind].map((x) => [x[0], x[1]]));
    for (const q of c.quotes) {
      const t = Date.parse(q.timestamp), v = q.quote && q.quote.USD && +q.quote.USD.price;
      if (t > 0 && v > 0) m.set(Math.floor(t / step) * step, p6(v));
    }
    e[kind] = [...m].filter((x) => x[0] >= nowMs - keep).sort((a, b) => a[0] - b[0]);
    if (kind === "f") e.filled = 1;
    n++;
  }
  return n;
}
function sparkPrune(store, keepIds, nowMs) {
  const k = new Set(keepIds.map(String));
  for (const id of Object.keys(store.s)) if (!k.has(String(id)) && !(store.s[id].at > nowMs - D7)) delete store.s[id];
}
export {
  CMC_LOGO,
  STOCK_NAME,
  STOCK_TAG,
  cmcRow,
  edge,
  isTokenStock,
  matchIds,
  sparkAdd,
  sparkFill,
  sparkOf,
  sparkPrune,
  sparkShort
};
