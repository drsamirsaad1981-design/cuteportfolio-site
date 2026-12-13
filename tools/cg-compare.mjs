import fs from "node:fs";
import path from "node:path";
const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch (_) {
    return null;
  }
};
const r1 = (v) => v == null || !isFinite(v) ? null : Math.round(v * 10) / 10;
const r3 = (v) => v == null || !isFinite(v) ? null : Math.round(v * 1e3) / 1e3;
const pct = (a, b) => a > 0 && b > 0 ? (a / b - 1) * 100 : null;
function quant(a, q) {
  a = a.filter((v) => v != null && isFinite(v)).sort((x, y) => x - y);
  if (!a.length) return null;
  const i = (a.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return a[lo] + (a[hi] - a[lo]) * (i - lo);
}
function pairRows(cmcRows, cgRows, idmap) {
  const byId = new Map(cgRows.map((r) => [r.id, r])), bySym = new Map(), used = new Set(), map = idmap && idmap.map || {};
  for (const r of cgRows) (bySym.get(r.sym) || bySym.set(r.sym, []).get(r.sym)).push(r);
  const pairs = [];
  for (const a of cmcRows) {
    let b = byId.get(a.id) || a.cmc != null && byId.get(map[a.cmc]) || null;
    if (b && used.has(b.id)) b = null;
    if (!b) b = (bySym.get(a.sym) || []).filter((x) => !used.has(x.id) && a.mcap > 0 && x.mcap > 0 && a.mcap / x.mcap < 2 && x.mcap / a.mcap < 2).sort((x, y) => Math.abs(Math.log(x.mcap / a.mcap)) - Math.abs(Math.log(y.mcap / a.mcap)))[0] || null;
    if (b) {
      used.add(b.id);
      pairs.push([a, b]);
    }
  }
  return pairs;
}
const cover = (rows) => {
  const n = rows.length || 1;
  return { spark7: r1(rows.filter((r) => (r.spark || []).length >= 40).length / n * 100), spark24: r1(rows.filter((r) => (r.spark24 || []).length >= 24).length / n * 100) };
};
function compare({ live, live500, shadow, shadow1000, idmap }) {
  const cmcAll = [...live && live.top || [], ...(live500 && live500.top || []).filter((r) => !(live && live.top || []).some((t) => t.id === r.id))];
  const cgAll = [...shadow && shadow.top || [], ...(shadow1000 && shadow1000.top || []).filter((r) => !(shadow && shadow.top || []).some((t) => t.id === r.id))];
  const pairs = pairRows(cmcAll, cgAll, idmap), pairOf = new Map(pairs.map(([a, b]) => [a.id, b.id]));
  const overlap = (n) => {
    const A = cmcAll.slice(0, n), B = new Set(cgAll.slice(0, n).map((r) => r.id)), hit = A.filter((a) => B.has(pairOf.get(a.id)));
    const backB = new Set(A.map((a) => pairOf.get(a.id)).filter(Boolean));
    return { n: Math.min(n, A.length, cgAll.length), both: hit.length, onlyCmc: A.filter((a) => !B.has(pairOf.get(a.id))).map((a) => a.sym), onlyCg: cgAll.slice(0, n).filter((b) => !backB.has(b.id)).map((b) => b.sym) };
  };
  const d = pairs.map(([a, b]) => pct(b.price, a.price)).filter((v) => v != null).map(Math.abs);
  const d24 = pairs.map(([a, b]) => a.ch24 != null && b.ch24 != null ? Math.abs(b.ch24 - a.ch24) : null).filter((v) => v != null);
  const g1 = live && live.global || {}, g2 = shadow && shadow.global || {};
  const st1 = live && live.stocks || [], st2 = shadow && shadow.stocks || [], s2 = new Map(st2.map((r) => [r.sym, r]));
  const sd = st1.map((a) => s2.has(a.sym) ? pct(s2.get(a.sym).price, a.price) : null).filter((v) => v != null).map(Math.abs);
  const top100 = overlap(100), top500 = overlap(500);
  return { src: "cg", at: (new Date()).toISOString(), live: live && live.updated || null, shadow: shadow && shadow.updated || null, rows: { cmc: cmcAll.length, cg: cgAll.length, paired: pairs.length }, top100: { n: top100.n, both: top100.both, onlyCmc: top100.onlyCmc, onlyCg: top100.onlyCg }, top500: { n: top500.n, both: top500.both, onlyCmc: top500.onlyCmc.length, onlyCg: top500.onlyCg.length }, price: { medianPct: r3(quant(d, 0.5)), p90Pct: r3(quant(d, 0.9)), over2: d.filter((v) => v > 2).length, over10: d.filter((v) => v > 10).length }, ch24: { medianPts: r3(quant(d24, 0.5)), p90Pts: r3(quant(d24, 0.9)) }, global: { mcapPct: r3(pct(g2.mcap, g1.mcap)), volPct: r3(pct(g2.vol, g1.vol)), ch24Pts: g1.mcapCh24 != null && g2.mcapCh24 != null ? r3(g2.mcapCh24 - g1.mcapCh24) : null, domPts: ["btc", "eth", "usdt"].reduce((o, k) => {
    const a = g1.dom && g1.dom[k], b = g2.dom && g2.dom[k];
    o[k] = a != null && b != null ? r3(b - a) : null;
    return o;
  }, {}) }, spark: { cmc: cover(cmcAll), cg: cover(cgAll) }, stocks: { cmc: st1.length, cg: st2.length, bySym: sd.length, medianPct: r3(quant(sd, 0.5)) }, calls: shadow && shadow.calls != null ? shadow.calls : null };
}
function lines(r) {
  const f = (v) => v == null ? "–" : String(v);
  return [`cg compare: rows cmc ${r.rows.cmc} · cg ${r.rows.cg} · paired ${r.rows.paired}`, `cg compare: top 100 in both ${r.top100.both}/${r.top100.n} · top 500 in both ${r.top500.both}/${r.top500.n}`, `cg compare: price diff median ${f(r.price.medianPct)}% · p90 ${f(r.price.p90Pct)}% · over 2% ${r.price.over2} · over 10% ${r.price.over10}`, `cg compare: 24h change diff median ${f(r.ch24.medianPts)} pts · p90 ${f(r.ch24.p90Pts)} pts`, `cg compare: total mcap ${f(r.global.mcapPct)}% · volume ${f(r.global.volPct)}% · 24h ${f(r.global.ch24Pts)} pts · dominance BTC ${f(r.global.domPts.btc)} ETH ${f(r.global.domPts.eth)} USDT ${f(r.global.domPts.usdt)} pts`, `cg compare: 7d lines cmc ${f(r.spark.cmc.spark7)}% · cg ${f(r.spark.cg.spark7)}% · 24h lines cmc ${f(r.spark.cmc.spark24)}% · cg ${f(r.spark.cg.spark24)}%`, `cg compare: bStocks cmc ${r.stocks.cmc} · cg ${r.stocks.cg} · same ticker ${r.stocks.bySym} · price diff median ${f(r.stocks.medianPct)}%`, `cg compare: CoinGecko calls this run ${f(r.calls)}`];
}
function main(liveDir, shadowDir, { log = console.log } = {}) {
  const m = path.resolve(liveDir || "out", "m"), s = path.resolve(shadowDir || "out-shadow");
  const shadow = readJson(path.join(s, "cg-market.json"));
  if (!shadow) {
    log("cg compare: no shadow snapshot");
    return null;
  }
  const r = compare({ live: readJson(path.join(m, "market.json")), live500: readJson(path.join(m, "top500.json")), shadow, shadow1000: readJson(path.join(s, "cg-top1000.json")), idmap: readJson(path.join(m, "idmap.json")) });
  fs.writeFileSync(path.join(s, "cg-report.json"), JSON.stringify(r));
  for (const l of lines(r)) log(l);
  return r;
}
if (import.meta.url === "file://" + process.argv[1]) {
  try {
    main(process.argv[2], process.argv[3]);
  } catch (e) {
    console.log("cg compare:", String(e && e.message).slice(0, 120));
  }
  process.exit(0);
}
export {
  compare,
  lines,
  main,
  pairRows,
  quant
};
