import fs from "node:fs";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { match, sosoClient } from "./soso-ids.mjs";
const FILE = "soso-watch.json";
const TOP = 100, FROM_HOUR = 6, AGAIN_MS = 20 * 6e4, GIVE_UP_MS = 6 * 36e5, IDS_MS = 7 * 864e5, FLOOR = 3e4, PACE_MS = 250;
const BANDS = [[10, 5e-3], [50, 0.01], [Infinity, 0.025]];
const band = (rank) => BANDS.find(([to]) => rank <= to)[1];
function side(soso, a, b, rank) {
  if (![soso, a, b].every((v) => Number.isFinite(v) && v > 0)) return null;
  const w = band(rank), lo = Math.min(a, b), hi = Math.max(a, b);
  return soso > hi * (1 + w) ? 1 : soso < lo * (1 - w) ? -1 : 0;
}
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
function plan(st, now) {
  if (st.wait && st.wait.at) {
    const age = now - st.wait.at;
    if (age >= AGAIN_MS && age < GIVE_UP_MS) return "again";
    if (age < AGAIN_MS) return null;
  }
  return st.day !== dayOf(now) && new Date(now).getUTCHours() >= FROM_HOUR ? "full" : null;
}
const waiting = (seen, now) => {
  const o = Object.fromEntries(Object.entries(seen).filter(([, v]) => v));
  return Object.keys(o).length ? { at: now, s: o } : null;
};
const confirmed = (wait, seen) => Object.keys(wait.s).filter((id) => seen[id] === wait.s[id]);
async function look(rows, ids, { cgPrices, soso, sleep }) {
  const a = await cgPrices(rows.map((r) => r.id));
  if (!a) return null;
  const px = {};
  let left = null, asked = 0, bad = 0;
  for (const r of rows) {
    const id = ids[r.id];
    if (!id) continue;
    const x = await soso(`/currencies/${encodeURIComponent(id)}/market-snapshot`);
    asked++;
    if (x && x.left != null) left = x.left;
    const p = x && x.d ? +(x.d.price ?? x.d.current_price) : NaN;
    if (p > 0) {
      px[r.id] = p;
      bad = 0;
    } else if (++bad >= 5) break;
    await sleep(PACE_MS);
  }
  const b = await cgPrices(rows.map((r) => r.id));
  if (!b) return null;
  const seen = {}, gap = {};
  for (const r of rows) {
    const s = side(px[r.id], a[r.id], b[r.id], r.rank);
    if (s != null) {
      seen[r.id] = s;
      gap[r.id] = px[r.id] / ((a[r.id] + b[r.id]) / 2) - 1;
    }
  }
  return { seen, gap, left, asked, read: Object.keys(px).length };
}
async function run({ outDir, st, now = Date.now(), cg, soso, visible = () => true, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = () => {
} }) {
  const what = plan(st, now);
  if (!what) return { what: null, st };
  if (st.left != null && st.left < FLOOR && st.leftMonth === dayOf(now).slice(0, 7)) {
    log("soso watch: kept for the ETF card — not run");
    return { what: null, st };
  }
  const next = { ...st };
  delete next.wait;
  const list = await cg("/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=200&page=1");
  if (!Array.isArray(list) || list.length < 150) {
    log("soso watch: no list from CoinGecko");
    return { what: null, st };
  }
  let rows = list.map((c) => ({ id: c.id, sym: String(c.symbol || "").toUpperCase(), name: c.name, price: +c.current_price, ch24: c.price_change_percentage_24h, rank: +c.market_cap_rank || 999 })).filter(visible);
  if (what === "again") rows = rows.filter((r2) => st.wait.s[r2.id]);
  let ids = st.ids || {};
  if (what === "full" && (!st.idsAt || now - st.idsAt > IDS_MS || rows.slice(0, TOP).some((r2) => !(r2.id in ids)))) {
    const c = await soso("/currencies"), l = c && (Array.isArray(c.d) ? c.d : c.d && c.d.list);
    if (!Array.isArray(l) || l.length < 300) {
      log("soso watch: no list from SoSoValue");
      return { what: null, st };
    }
    ids = Object.fromEntries(rows.map((r2) => [r2.id, match(r2, l)]));
    next.ids = ids;
    next.idsAt = now;
  }
  rows = rows.filter((r2) => ids[r2.id]).slice(0, TOP);
  const cgPrices = async (want) => {
    const j = await cg(`/simple/price?ids=${want.map(encodeURIComponent).join(",")}&vs_currencies=usd&precision=full`);
    return j && Object.fromEntries(want.map((id) => [id, j[id] ? +j[id].usd : NaN]));
  };
  const r = await look(rows, ids, { cgPrices, soso, sleep });
  if (!r || what === "full" && r.read < 50) {
    log("soso watch: too few answers — tried again next run");
    return { what: null, st: { ...next, ...st.wait ? { wait: st.wait } : {} } };
  }
  if (r.left != null) {
    next.left = r.left;
    next.leftMonth = dayOf(now).slice(0, 7);
  }
  const symOf = Object.fromEntries(rows.map((x) => [x.id, x.sym]));
  const inside = Object.keys(r.seen).filter((id) => r.seen[id] === 0).map((id) => symOf[id]).filter(Boolean);
  if (what === "full") {
    next.day = dayOf(now);
    next.wait = waiting(r.seen, now) || void 0;
    log(`soso watch: ${r.read} coins read, ${Object.keys(next.wait && next.wait.s || {}).length} to look at again`);
    if (!next.wait) next.file = { src: "cg", fetchedAt: now, day: next.day, n: r.read, out: [], ok: inside };
    else next.wait.ok = inside;
  } else {
    const yes = confirmed(st.wait, r.seen);
    log(`soso watch: second look, ${yes.length} still outside`);
    next.file = { src: "cg", fetchedAt: now, day: st.day, n: Object.keys(st.wait.s).length, out: yes.map((id) => symOf[id]).filter(Boolean), gap: Object.fromEntries(yes.filter((id) => symOf[id]).map((id) => [symOf[id], +(r.gap[id] * 100).toFixed(2)])), ok: [...st.wait.ok || [], ...inside] };
  }
  if (next.file && outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, FILE), JSON.stringify(next.file));
  }
  const { file, ...keep } = next;
  return { what, st: keep, file: file || null, r, rows, ids };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const outDir = process.argv[2] || "out-watch", F = process.env.SOSO_WATCH_STATE || "soso-watch-state.json", key = process.env.SOSO_API_KEY || "";
  try {
    if (!key || !process.env.CG_API_KEY) {
      console.log("soso watch: a key is missing — not run");
      process.exit(0);
    }
    let st = {};
    try {
      st = JSON.parse(fs.readFileSync(F, "utf8")) || {};
    } catch (_) {
    }
    if (!plan(st, Date.now())) {
      console.log("soso watch: nothing to do");
      process.exit(0);
    }
    const { client, appMarket } = await import("./cg-market.mjs"), M = appMarket(path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
    const r = await run({ outDir, st, cg: client({ key: process.env.CG_API_KEY, budget: 6, deadline: 15e4 }).get, soso: sosoClient(key), visible: (x) => !M.isStable(x) && !M.isTokenStock(x), log: console.log });
    let ok = true;
    if (r.file) {
      try {
        const S = await import("./snap-sync.mjs");
        ok = (await S.pushDaily(outDir, [FILE], { token: await S.oidc() }))[FILE] === true;
      } catch (_) {
        ok = false;
      }
    }
    fs.writeFileSync(F, JSON.stringify(!ok && r.what === "again" ? st : r.st));
  } catch (e) {
    console.log("soso watch:", String(e && e.message).slice(0, 80));
  }
}
export {
  AGAIN_MS,
  BANDS,
  FILE,
  FLOOR,
  FROM_HOUR,
  GIVE_UP_MS,
  IDS_MS,
  PACE_MS,
  TOP,
  band,
  confirmed,
  dayOf,
  look,
  match,
  plan,
  run,
  side,
  sosoClient,
  waiting
};
