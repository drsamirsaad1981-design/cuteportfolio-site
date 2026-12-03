const PEG_MIN = 0.9, PEG_MAX = 1.1, CAT = /^usd stablecoins?$/i, EVERY = 3 * 36e5, KEEP_DAYS = 40;
const DAY = 864e5, iso = (d) => new Date(d * DAY).toISOString().slice(0, 10), dn = (s) => Math.floor(Date.parse(s + "T00:00:00Z") / DAY);
const rowOf = (x) => {
  const q = x && x.quote && x.quote.USD || {}, price = +q.price;
  return { id: String(x.id), sym: String(x.symbol || "").slice(0, 12), name: String(x.name || x.symbol || "").slice(0, 40), circ: Math.round(+x.circulating_supply || 0), price: price >= 0 && isFinite(price) ? +price.toFixed(4) : null };
};
function storeNow(store, coins, nowMs) {
  const today = iso(Math.floor(nowMs / DAY)), list = [];
  for (const x of Array.isArray(coins) ? coins : []) {
    const r = rowOf(x);
    if (!r.sym || !(r.circ > 0)) continue;
    const e = store.coins[r.id] || (store.coins[r.id] = { d: {} });
    e.s = r.sym;
    e.n = r.name;
    e.d[today] = r.circ;
    e.seen = today;
    list.push(r);
  }
  if (list.length) {
    store.list = list.sort((a, b) => b.circ - a.circ);
    store.at = new Date(nowMs).toISOString();
  }
  return list.length;
}
function storeFill(store, data, only = null) {
  const per = Array.isArray(data) ? data : Object.values(data || {}).flat();
  let n = 0;
  for (const c of per) {
    if (!c || c.id == null || !Array.isArray(c.quotes)) continue;
    const id = String(c.id), e = store.coins[id] || (store.coins[id] = { d: {} });
    for (const q of c.quotes) {
      const u = q && q.quote && q.quote.USD || {}, t = Date.parse(q.timestamp || u.timestamp);
      if (!(t > 0)) continue;
      const day = iso(Math.floor(t / DAY) - 1), v = +u.circulating_supply > 0 ? +u.circulating_supply : +u.market_cap > 0 && +u.price > 0 ? u.market_cap / u.price : 0;
      if (only) {
        if (day === only && v > 0) {
          (store.y1.v || (store.y1.v = {}))[id] = Math.round(v);
          n++;
        }
        continue;
      }
      if (v > 0 && !(day in e.d)) e.d[day] = Math.round(v);
    }
    if (!only) {
      e.f = 1;
      n++;
    }
  }
  return n;
}
function storePrune(store, nowMs) {
  const old = iso(Math.floor(nowMs / DAY) - KEEP_DAYS);
  for (const [id, e] of Object.entries(store.coins)) {
    for (const k of Object.keys(e.d)) if (k < old) delete e.d[k];
    if (!e.seen || e.seen < old) delete store.coins[id];
  }
}
function stablesFrom(store, nowMs, oldLow = null) {
  const list = Array.isArray(store.list) ? store.list : [];
  if (!list.length) return null;
  const t0 = Math.floor(nowMs / DAY), today = iso(t0);
  const before = oldLow && typeof oldLow === "object" ? oldLow : null, seed = iso(t0 - 1), low = {};
  for (const x of list) if (x.price != null && (x.price < PEG_MIN || x.price > PEG_MAX)) low[x.id] = before ? before[x.id] || today : seed;
  const gone = list.filter((x) => low[x.id] && low[x.id] < today), kept = list.filter((x) => !(low[x.id] && low[x.id] < today));
  const out = { n: gone.length, sum: gone.reduce((a, x) => a + x.circ, 0), min: PEG_MIN, max: PEG_MAX };
  const sumNow = kept.reduce((a, x) => a + x.circ, 0);
  const sane = (v, x) => +v > 0 && +v <= Math.max(10 * x.circ, 1e9) ? +v : 0;
  const dayTotal = (d) => {
    const k = iso(d);
    let s = 0, unknown = 0;
    for (const x of kept) {
      const e = store.coins[x.id] || { d: {} }, v = sane(e.d[k], x);
      if (v > 0) s += v;
      else if (!e.f && k !== today || +e.d[k] > 0) unknown += x.circ;
    }
    return s > 0 && unknown < sumNow * 0.01 ? Math.round(s) : null;
  };
  const tot = [];
  for (let k = 30; k >= 0; k--) tot.push(dayTotal(t0 - k));
  const total = tot[30];
  let y1 = null;
  if (store.y1 && store.y1.day && Math.abs(dn(store.y1.day) - (t0 - 365)) <= 3 && store.y1.v) {
    const s = kept.reduce((a, x) => a + sane(store.y1.v[x.id], x), 0), odd = kept.reduce((a, x) => a + (+store.y1.v[x.id] > 0 && !sane(store.y1.v[x.id], x) ? x.circ : 0), 0);
    if (s > 0 && odd < sumNow * 0.01) y1 = Math.round(s);
  }
  const m30 = (x) => {
    const e = store.coins[x.id], v = e ? sane(e.d[iso(t0 - 30)], x) : 0;
    return v > 0 ? Math.round(v) : null;
  };
  const top = kept.slice(0, 8).map((x) => ({ sym: x.sym, name: x.name, circ: x.circ, m30: m30(x), price: x.price }));
  return { v: 1, day: today, total, tot, y1, top, n: kept.length, out, low, src: "CoinMarketCap", at: store.at || new Date(nowMs).toISOString() };
}
async function stablesStep({ raw, cats, file, old, nowMs = Date.now(), fs, log = () => {
} }) {
  let store = null;
  try {
    store = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (_) {
  }
  if (!store || store.v !== 1 || typeof store.coins !== "object") store = { v: 1, coins: {}, y1: {} };
  if (!store.y1) store.y1 = {};
  const oldLow = old && old.src === "CoinMarketCap" && old.low ? old.low : null;
  const c = Array.isArray(cats) && cats.find((x) => x && CAT.test(String(x.name || "").trim()));
  if (c) store.cat = String(c.id);
  if (!store.cat) {
    log('stables: the "USD Stablecoin" category was not found — the last part stays');
    return old || null;
  }
  if (store.at && nowMs - Date.parse(store.at) < EVERY && store.list && store.list.length) return stablesFrom(store, nowMs, oldLow) || old || null;
  const cd = await raw(`/v1/cryptocurrency/category?id=${encodeURIComponent(store.cat)}&limit=1000&convert=USD`);
  const n = storeNow(store, cd && cd.coins, nowMs);
  if (!n) {
    log("stables: CoinMarketCap gave no coins — the last part stays");
    return old || null;
  }
  const t0 = Math.floor(nowMs / DAY), ids = store.list.map((x) => x.id), chunk = (a) => {
    const o = [];
    for (let i = 0; i < a.length; i += 50) o.push(a.slice(i, i + 50));
    return o;
  };
  const fresh = ids.filter((id) => !store.coins[id].f);
  for (const part of chunk(fresh)) {
    const h = await raw(`/v2/cryptocurrency/quotes/historical?id=${part.join(",")}&interval=daily&time_start=${iso(t0 - KEEP_DAYS)}&time_end=${iso(t0)}&convert=USD`);
    if (h) {
      storeFill(store, h);
      for (const id of part) store.coins[id].f = 1;
    }
  }
  const yd = iso(t0 - 365);
  if (store.y1.day !== yd) {
    const y = { day: yd, v: {} }, keep = store.y1;
    store.y1 = y;
    let ok = false;
    for (const part of chunk(ids)) {
      const h = await raw(`/v2/cryptocurrency/quotes/historical?id=${part.join(",")}&interval=daily&time_start=${yd}&time_end=${iso(t0 - 363)}&convert=USD`);
      if (h) {
        storeFill(store, h, yd);
        ok = true;
      }
    }
    if (!ok) store.y1 = keep;
  }
  storePrune(store, nowMs);
  fs.writeFileSync(file, JSON.stringify(store));
  const s = stablesFrom(store, nowMs, oldLow);
  if (!s || !s.total) {
    log("stables: not enough days yet — the last part stays");
    return old || null;
  }
  log("stables (CoinMarketCap)", (s.total / 1e9).toFixed(2) + "B", "·", s.n, "coins ·", fresh.length, "filled ·", s.tot.filter((v) => v != null).length, "of 31 days · a year ago", s.y1 ? (s.y1 / 1e9).toFixed(1) + "B" : "—", "· outside $" + PEG_MIN + "–" + PEG_MAX + ":", Object.keys(s.low).length, "seen,", s.out.n, "left out");
  return s;
}
export {
  CAT,
  EVERY,
  KEEP_DAYS,
  PEG_MAX,
  PEG_MIN,
  stablesFrom,
  stablesStep,
  storeFill,
  storeNow,
  storePrune
};
