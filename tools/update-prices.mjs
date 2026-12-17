import fs from "node:fs";
import path from "node:path";
import { toRanges, fromRanges, inRanges } from "./cg-tag.mjs";
const DIR = path.resolve(process.argv[2] || "out", "p");
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const START = Date.parse("2026-10-15T00:00:00Z");
const H = 36e5, KEEP_HOURS = 400 * 24;
const API = process.env.CG_API || "https://api.coingecko.com/api/v3";
const deadline = Date.now() + 12 * 6e4;
const sleep = (ms) => new Promise((r) => setTimeout(r, process.env.CG_FAST ? Math.min(ms, 50) : ms));
const log = (...a) => console.log((new Date()).toISOString().slice(11, 19), ...a);
function coinIds() {
  const ids = new Set(["bitcoin"]);
  let list = null;
  try {
    list = Object.values(JSON.parse(fs.readFileSync(path.join(ROOT, "tools", "cg-ids.json"), "utf8")));
  } catch (_) {
  }
  if (list) {
    for (const id of list) if (/^[a-z0-9-]+$/.test(id)) ids.add(id);
  } else {
    const src = fs.readFileSync(path.join(ROOT, "samsam-coins.js"), "utf8");
    const m = src.match(/var CG_IDS = \{([\s\S]*?)\};/);
    if (m) for (const x of m[1].matchAll(/"[^"]+"\s*:\s*"([a-z0-9-]+)"/g)) ids.add(x[1]);
  }
  const extra = path.join(ROOT, "tools", "extra-price-ids.json");
  if (fs.existsSync(extra)) {
    for (const id of JSON.parse(fs.readFileSync(extra, "utf8"))) if (/^[a-z0-9-]+$/.test(id)) ids.add(id);
  }
  return [...ids].sort();
}
function load(id) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(DIR, id + ".json"), "utf8"));
    if (j.t0 > 0 && Array.isArray(j.p)) return j;
  } catch (_) {
  }
  return null;
}
function toMap(file) {
  const m = new Map();
  if (file) file.p.forEach((v, i) => {
    if (v > 0) m.set(file.t0 + i * H, v);
  });
  return m;
}
function put(m, t, v, overwrite = true, cg = null, src = null) {
  if (!(v > 0) || !(t > 0)) return false;
  const k = Math.floor(t / H) * H;
  if (!(overwrite || !m.has(k))) return false;
  m.set(k, v);
  if (cg) {
    if (src === "cg") cg.add(k);
    else cg.delete(k);
  }
  return true;
}
function toFile(id, m, full, cg = new Set(), tagFrom = 0) {
  const keys = [...m.keys()].sort((a, b) => a - b);
  if (!keys.length) return null;
  const last = keys[keys.length - 1];
  const t0 = Math.max(keys[0], last - (KEEP_HOURS - 1) * H);
  const p = [], cgHours = new Set();
  let prev = 0, prevCg = false;
  for (let t = t0; t <= last; t += H) {
    const own = m.get(t), v = own || prev, isCg = own ? cg.has(t) : prevCg;
    p.push(v > 0 ? +v.toPrecision(8) : 0);
    if (v > 0 && isCg) cgHours.add(t);
    if (own > 0) {
      prev = own;
      prevCg = isCg;
    }
  }
  return { id, t0, step: H, p, full: !!full, updated: (new Date()).toISOString(), tagFrom, cgh: toRanges(cgHours, H) };
}
async function get(url, tries = 4) {
  for (let i = 0; i < tries; i++) {
    let r;
    try {
      r = await fetch(url, { headers: { accept: "application/json" } });
    } catch (e) {
      r = null;
    }
    if (r && r.ok) return r.json();
    if (r && r.status === 404) return null;
    const wait = [2e4, 45e3, 75e3, 9e4][i];
    log("retry", r ? r.status : "network", url.replace(API, ""), "in", wait / 1e3, "s");
    if (Date.now() + wait > deadline) break;
    await sleep(wait);
  }
  return void 0;
}
async function main() {
  if (process.env.MARKET_SRC === "cg") {
    log("MARKET_SRC=cg — the hourly price files are not written (the Worker serves histories)");
    return;
  }
  fs.mkdirSync(DIR, { recursive: true });
  const ids = coinIds();
  const files = new Map(ids.map((id) => [id, load(id)]));
  const maps = new Map(ids.map((id) => [id, toMap(files.get(id))]));
  const cgs = new Map(ids.map((id) => [id, fromRanges(files.get(id) && files.get(id).cgh, H)]));
  const hourNow = Math.floor(Date.now() / H) * H;
  const tagFrom = new Map(ids.map((id) => {
    const f = files.get(id);
    return [id, f ? f.tagFrom != null ? +f.tagFrom : hourNow : 0];
  }));
  const full = new Set(ids.filter((id) => files.get(id) && files.get(id).full));
  let unknown = [];
  try {
    unknown = JSON.parse(fs.readFileSync(path.join(DIR, "index.json"), "utf8")).unknown || [];
  } catch (_) {
  }
  for (const id of unknown) full.add(id);
  log(ids.length, "coins");
  const fresh = new Set(), cmcAt = new Map(), cmcId = new Map();
  const OUTM = path.join(path.dirname(DIR), "m");
  for (const f of ["market.json", "top500.json"]) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(OUTM, f), "utf8")), at = Date.parse(j.parts && j.parts.top || j.updated) || 0;
      if (!(Date.now() - at < 90 * 6e4)) {
        log("cmc:", f, "is old — skipped");
        continue;
      }
      for (const r of [...j.top || [], ...j.stocks || []]) if (r && maps.has(r.id) && +r.cmc > 0) cmcId.set(r.id, +r.cmc);
      for (const r of [...j.top || [], ...j.stocks || []]) if (r && maps.has(r.id) && r.price > 0) {
        put(maps.get(r.id), at, r.price, true, cgs.get(r.id), "cmc");
        fresh.add(r.id);
        cmcAt.set(r.id, [at, r.price]);
      }
    } catch (_) {
    }
  }
  const SLUG = { "kinesis-silver": "silver" }, OWN = Object.fromEntries(Object.entries(SLUG).map(([a, b]) => [b, a]));
  const left = ids.filter((id) => !fresh.has(id)).map((id) => SLUG[id] || id);
  if (left.length && process.env.CMC_API_KEY) {
    let ask = left.slice();
    for (let n = 0; n < 4 && ask.length; n++) {
      try {
        const r = await fetch(`${process.env.CMC_PRO || "https://pro-api.coinmarketcap.com"}/v2/cryptocurrency/quotes/latest?slug=${ask.join(",")}&convert=USD&skip_invalid=true`, { headers: { accept: "application/json", "X-CMC_PRO_API_KEY": process.env.CMC_API_KEY } });
        const j = await r.json().catch(() => null);
        if (!r.ok) {
          const msg = String(j && j.status && j.status.error_message || ""), bad = [...msg.matchAll(/["']([a-z0-9-]+)["']/g)].map((m) => m[1]).filter((x) => ask.includes(x));
          log("cmc: by page name", r.status, msg.slice(0, 160));
          if (!bad.length) break;
          ask = ask.filter((x) => !bad.includes(x));
          continue;
        }
        for (const c of Object.values(j && j.data || {}).flat()) {
          const q = c && c.quote && c.quote.USD, id = c && (OWN[String(c.slug || "")] || String(c.slug || ""));
          if (maps.has(id) && +c.id > 0) cmcId.set(id, +c.id);
          if (q && +q.price > 0 && maps.has(id) && !fresh.has(id)) {
            const t = Date.parse(q.last_updated) || Date.now();
            put(maps.get(id), t, +q.price, true, cgs.get(id), "cmc");
            fresh.add(id);
            cmcAt.set(id, [t, +q.price]);
          }
        }
        break;
      } catch (e) {
        log("cmc: by page name failed", e.message);
        break;
      }
    }
  }
  log("cmc:", fresh.size, "of", ids.length, "coins priced by CoinMarketCap");
  for (let i = 0; i < ids.length; i += 250) {
    const chunk = ids.slice(i, i + 250);
    const rows = await get(`${API}/coins/markets?vs_currency=usd&ids=${chunk.join(",")}&sparkline=true&per_page=250&page=1`);
    if (!Array.isArray(rows)) {
      log("markets: no answer");
      continue;
    }
    for (const r of rows) {
      const m = maps.get(r.id), cg = cgs.get(r.id);
      if (!m) continue;
      const sp = r.sparkline_in_7d && r.sparkline_in_7d.price || [];
      const end = Date.parse(r.last_updated) || Date.now();
      sp.forEach((v, j) => put(m, end - (sp.length - 1 - j) * H, v, false, cg, "cg"));
      put(m, end, r.current_price, !fresh.has(r.id), cg, "cg");
    }
    log("markets:", rows.length, "coins");
  }
  const need = ids.filter((id) => !full.has(id));
  log(need.length, "coins need their full history");
  const days = Math.min(90, Math.max(2, Math.ceil((Date.now() - START) / 864e5) + 1));
  for (const id of need) {
    if (Date.now() > deadline) {
      log("out of time — the rest next hour");
      break;
    }
    if (process.env.CMC_API_KEY && cmcId.has(id)) {
      const m = maps.get(id), n = cmcId.get(id), PRO = process.env.CMC_PRO || "https://pro-api.coinmarketcap.com";
      const ask = async (q) => {
        try {
          const r = await fetch(`${PRO}/v2/cryptocurrency/quotes/historical?id=${n}&convert=USD&${q}`, { headers: { accept: "application/json", "X-CMC_PRO_API_KEY": process.env.CMC_API_KEY } });
          const j2 = r.ok ? await r.json() : null;
          const d = j2 && j2.data;
          const qs = d && (d.quotes || (Object.values(d)[0] || {}).quotes);
          return Array.isArray(qs) ? qs : null;
        } catch (_) {
          return null;
        }
      };
      const daily = await ask(`interval=daily&time_start=${new Date(START).toISOString()}&count=400`);
      const hourly = await ask(`interval=hourly&time_start=${new Date(Math.max(START, Date.now() - 29 * 864e5)).toISOString()}&count=800`);
      const val = (x) => x && x.quote && x.quote.USD && +x.quote.USD.price;
      for (const x of daily || []) put(m, Date.parse(x.timestamp), val(x), false, cgs.get(id), "cmc");
      for (const x of hourly || []) put(m, Date.parse(x.timestamp), val(x), true, cgs.get(id), "cmc");
      if (daily || hourly) {
        log("history (CoinMarketCap)", id, (daily || []).length, "days +", (hourly || []).length, "hours");
        full.add(id);
        continue;
      }
    }
    const j = await get(`${API}/coins/${id}/market_chart?vs_currency=usd&days=${days}`);
    if (j === void 0) {
      log("busy — the rest next hour");
      break;
    }
    if (j && Array.isArray(j.prices)) {
      const m = maps.get(id);
      for (const [t, v] of j.prices) put(m, t, v, true, cgs.get(id), "cg");
      log("history", id, j.prices.length);
    } else {
      log("unknown to CoinGecko:", id);
      if (!unknown.includes(id)) unknown.push(id);
    }
    full.add(id);
    await sleep(7e3);
  }
  for (const [id, [t, v]] of cmcAt) put(maps.get(id), t, v, true, cgs.get(id), "cmc");
  const index = { updated: (new Date()).toISOString(), step: H, coins: {}, unknown: unknown.filter((id) => ids.includes(id)) };
  for (const [id, m] of maps) {
    const f = toFile(id, m, full.has(id), cgs.get(id), tagFrom.get(id));
    if (!f) continue;
    fs.writeFileSync(path.join(DIR, id + ".json"), JSON.stringify(f));
    index.coins[id] = [f.t0, f.t0 + (f.p.length - 1) * H];
  }
  fs.writeFileSync(path.join(DIR, "index.json"), JSON.stringify(index));
  const day = Math.floor(Date.now() / 864e5) * 864e5, close = { day: new Date(day).toISOString().slice(0, 10), t: day, updated: index.updated, p: {}, cg: [] };
  for (const [id, m] of maps) {
    const f = toFile(id, m, full.has(id), cgs.get(id), tagFrom.get(id));
    if (!f) continue;
    const i = Math.round((day - f.t0) / H);
    for (const k of [i, i - 1, i + 1]) {
      const v = f.p[k];
      if (v > 0 && k >= 0) {
        close.p[id] = +(+v).toPrecision(8);
        if (inRanges(f.cgh, f.t0 + k * H)) close.cg.push(id);
        break;
      }
    }
  }
  fs.writeFileSync(path.join(DIR, "close.json"), JSON.stringify(close));
  log("wrote", Object.keys(index.coins).length, "files", "+ close for", Object.keys(close.p).length);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
