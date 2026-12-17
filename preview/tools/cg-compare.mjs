import fs from "node:fs";
import path from "node:path";
import { visibleRow, appMarket } from "./cg-market.mjs";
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
const normName = (n) => String(n || "").toLowerCase().replace(/\(.*?\)/g, " ").replace(/\b(token|coin|network|protocol|finance|the|chain|dao|ai)\b/g, " ").replace(/[^a-z0-9]+/g, "");
const within = (a, b, k) => a > 0 && b > 0 && a / b < k && b / a < k;
const sameName = (a, b, ma, mb) => {
  const x = normName(a), y = normName(b);
  return !!x && !!y && (x === y || x.length >= 4 && y.length >= 4 && (x.includes(y) || y.includes(x)) && within(ma, mb, 2));
};
function pairRows(cmcRows, cgRows, idmap) {
  const byId = new Map(cgRows.map((r) => [r.id, r])), bySym = new Map(), used = new Set(), map = idmap && idmap.map || {};
  for (const r of cgRows) (bySym.get(r.sym) || bySym.set(r.sym, []).get(r.sym)).push(r);
  const near = (a, list) => list.sort((x, y) => Math.abs(Math.log((x.mcap || 1) / (a.mcap || 1))) - Math.abs(Math.log((y.mcap || 1) / (a.mcap || 1))))[0] || null;
  const got = new Array(cmcRows.length).fill(null);
  const pass = (how, pick) => cmcRows.forEach((a, i) => {
    if (got[i]) return;
    const b = pick(a);
    if (b && !used.has(b.id)) {
      used.add(b.id);
      got[i] = [b, how];
    }
  });
  pass("id", (a) => byId.get(a.id));
  pass("map", (a) => a.cmc != null ? byId.get(map[a.cmc]) : null);
  pass("name", (a) => near(a, (bySym.get(a.sym) || []).filter((x) => !used.has(x.id) && normName(a.name) && normName(a.name) === normName(x.name) && within(a.mcap, x.mcap, 10))));
  pass("sym", (a) => near(a, (bySym.get(a.sym) || []).filter((x) => !used.has(x.id) && within(a.mcap, x.mcap, 2))));
  const pairs = [];
  cmcRows.forEach((a, i) => {
    if (!got[i]) return;
    const [b, how] = got[i], p = [a, b];
    p.how = how;
    p.sameName = sameName(a.name, b.name, a.mcap, b.mcap);
    p.trusted = how === "id" || how === "map" || p.sameName;
    pairs.push(p);
  });
  return pairs;
}
const cover = (rows) => {
  const n = rows.length || 1;
  return { spark7: r1(rows.filter((r) => (r.spark || []).length >= 40).length / n * 100), spark24: r1(rows.filter((r) => (r.spark24 || []).length >= 24).length / n * 100) };
};
function rowsCh24(rows) {
  let now = 0, then = 0;
  for (const r of rows || []) if (r && r.mcap > 0 && r.ch24 != null && isFinite(r.ch24) && r.ch24 > -100) {
    now += r.mcap;
    then += r.mcap / (1 + r.ch24 / 100);
  }
  return then > 0 ? (now / then - 1) * 100 : null;
}
const who = (r) => ({ id: r.id, cmc: r.cmc != null ? r.cmc : null, sym: r.sym, name: r.name || "" });
function compare({ live, live500, shadow, shadow1000, idmap, M = null }) {
  const cmcAll = [...live && live.top || [], ...(live500 && live500.top || []).filter((r) => !(live && live.top || []).some((t) => t.id === r.id))];
  const cgAll = [...shadow && shadow.top || [], ...(shadow1000 && shadow1000.top || []).filter((r) => !(shadow && shadow.top || []).some((t) => t.id === r.id))];
  const pairs = pairRows(cmcAll, cgAll, idmap), pairOf = new Map(pairs.map(([a, b]) => [a.id, b.id])), backOf = new Map(pairs.map(([a, b]) => [b.id, a]));
  const cgById = new Map(cgAll.map((r) => [r.id, r]));
  const vis = (r) => visibleRow(r, M);
  const in500 = (r) => !(r.rank > 500);
  const cmcVis = cmcAll.filter(vis), cgVis = cgAll.filter(vis);
  const overlap = (A, Bl) => {
    const B = new Set(Bl.map((r) => r.id)), backB = new Set(A.map((a) => pairOf.get(a.id)).filter(Boolean));
    const onlyCmc = A.filter((a) => !B.has(pairOf.get(a.id))), onlyCg = Bl.filter((b) => !backB.has(b.id));
    return { n: Math.min(A.length, Bl.length), both: A.length - onlyCmc.length, onlyCmc, onlyCg };
  };
  const top100 = overlap(cmcVis.slice(0, 100), cgVis.slice(0, 100)), top500 = overlap(cmcVis.filter(in500), cgVis.filter(in500));
  const raw100 = overlap(cmcAll.slice(0, 100), cgAll.slice(0, 100));
  const whyCg = (b) => {
    const a = backOf.get(b.id);
    return { sym: b.sym, name: b.name || "", cg: b.id, cgRank: b.rank || null, cmcRank: a ? a.rank || null : null, cmcHas: !!a, cmcShown: a ? vis(a) : null };
  };
  const whyCmc = (a) => {
    const b = cgById.get(pairOf.get(a.id));
    return { sym: a.sym, name: a.name || "", cmc: a.cmc != null ? a.cmc : null, cmcRank: a.rank || null, cgRank: b ? b.rank || null : null, cgHas: !!b, cgShown: b ? vis(b) : null };
  };
  const diff = pairs.map((p) => ({ p, d: pct(p[1].price, p[0].price) })).filter((x) => x.d != null).map((x) => ({ ...x, d: Math.abs(x.d) }));
  const d = diff.map((x) => x.d), dSame = diff.filter((x) => x.p.trusted).map((x) => x.d);
  const LIST_MAX = 100, off = (lo, hi = Infinity) => diff.filter((x) => x.d > lo && x.d <= hi).sort((x, y) => y.d - x.d).map((x) => ({ sym: x.p[0].sym, how: x.p.how, sameName: x.p.sameName, trusted: x.p.trusted, cmc: who(x.p[0]), cg: who(x.p[1]) }));
  const o10 = off(10), o2 = off(2, 10), mism = pairs.filter((p) => !p.sameName);
  const d24 = pairs.map(([a, b]) => a.ch24 != null && b.ch24 != null ? Math.abs(b.ch24 - a.ch24) : null).filter((v) => v != null);
  const g1 = live && live.global || {}, g2 = shadow && shadow.global || {};
  const st1 = live && live.stocks || [], st2 = shadow && shadow.stocks || [], s2 = new Map(st2.map((r) => [r.sym, r]));
  const sd = st1.map((a) => s2.has(a.sym) ? pct(s2.get(a.sym).price, a.price) : null).filter((v) => v != null).map(Math.abs);
  const how = pairs.reduce((o, p) => (o[p.how] = (o[p.how] || 0) + 1, o), { id: 0, map: 0, name: 0, sym: 0 });
  const rc1 = rowsCh24(cmcAll.filter(in500)), rc2 = rowsCh24(cgAll.filter(in500));
  return { src: "cg", at: (new Date()).toISOString(), live: live && live.updated || null, shadow: shadow && shadow.updated || null, rows: { cmc: cmcAll.length, cg: cgAll.length, paired: pairs.length, cmc500: cmcAll.filter(in500).length, cg500: cgAll.filter(in500).length, cmcShown500: cmcVis.filter(in500).length, cgShown500: cgVis.filter(in500).length, cgPegTagged: cgAll.filter((r) => r.peg).length, cgPegOnly: cgAll.filter((r) => r.peg && !(M && M.isStable && M.isStable(r))).slice(0, 40).map((r) => r.sym), fundsOut: shadow && shadow.n ? shadow.n.fundsOut ?? null : null, fundsDropped: (shadow && shadow.funds || []).slice(0, 100).map((f) => ({ id: f.id, sym: f.sym, name: f.name, rank: f.rank ?? null, why: f.why })) }, top100: { n: top100.n, both: top100.both, onlyCmc: top100.onlyCmc.map((a) => a.sym), onlyCg: top100.onlyCg.map((b) => b.sym), whyCg: top100.onlyCg.map(whyCg), whyCmc: top100.onlyCmc.map(whyCmc) }, top500: { n: top500.n, both: top500.both, onlyCmc: top500.onlyCmc.length, onlyCg: top500.onlyCg.length }, top100raw: { n: raw100.n, both: raw100.both, onlyCmc: raw100.onlyCmc.map((a) => a.sym), onlyCg: raw100.onlyCg.map((b) => b.sym) }, pairs: { ...how, trusted: pairs.filter((p) => p.trusted).length, nameMismatch: mism.length, nameMismatchList: mism.slice(0, LIST_MAX).map((p) => ({ sym: p[0].sym, how: p.how, cmc: who(p[0]), cg: who(p[1]) })) }, price: { medianPct: r3(quant(d, 0.5)), p90Pct: r3(quant(d, 0.9)), over2: d.filter((v) => v > 2).length, over10: d.filter((v) => v > 10).length, trusted: { n: dSame.length, medianPct: r3(quant(dSame, 0.5)), p90Pct: r3(quant(dSame, 0.9)), over2: dSame.filter((v) => v > 2).length, over10: dSame.filter((v) => v > 10).length }, over10List: o10.slice(0, LIST_MAX), over10N: o10.length, over2List: o2.slice(0, LIST_MAX), over2N: o2.length }, ch24: { medianPts: r3(quant(d24, 0.5)), p90Pts: r3(quant(d24, 0.9)) }, global: { mcapPct: r3(pct(g2.mcap, g1.mcap)), volPct: r3(pct(g2.vol, g1.vol)), ch24Pts: g1.mcapCh24 != null && g2.mcapCh24 != null ? r3(g2.mcapCh24 - g1.mcapCh24) : null, domPts: ["btc", "eth", "usdt"].reduce((o, k) => {
    const a = g1.dom && g1.dom[k], b = g2.dom && g2.dom[k];
    o[k] = a != null && b != null ? r3(b - a) : null;
    return o;
  }, {}), ch24: { cmc: { pct: g1.mcapCh24 != null ? r3(g1.mcapCh24) : null, kept: !!g1.kept, at: live && live.parts && live.parts.dom || null, ydayPct: !g1.kept && g1.mcap > 0 && g1.mcapYday > 0 ? r3(pct(g1.mcap, g1.mcapYday)) : null, def: `CoinMarketCap /v1/global-metrics/quotes/latest → quote.USD.total_market_cap_yesterday_percentage_change: "Percentage change in total market cap compared with yesterday" (which moment of yesterday is not documented). kept = CoinMarketCap was silent: its last value moved by CoinGecko's total since (keepCmcGlobal) — then not a 24 h change.` }, cg: { pct: g2.mcapCh24 != null ? r3(g2.mcapCh24) : null, def: 'CoinGecko /global → data.market_cap_change_percentage_24h_usd: "Market cap change percentage in 24 hours in USD" (rolling 24 h).' }, rows: { cmc: r3(rc1), cg: r3(rc2), gapPts: rc1 != null && rc2 != null ? r3(rc2 - rc1) : null, def: "Each source's own rows ranked 1–500: Σ market cap now ÷ Σ market cap at each row's 24 h price change − 1 (supply changes not seen)." } } }, spark: { cmc: cover(cmcAll), cg: cover(cgAll) }, stocks: { cmc: st1.length, cg: st2.length, bySym: sd.length, medianPct: r3(quant(sd, 0.5)) }, calls: shadow && shadow.calls != null ? shadow.calls : null };
}
function lines(r) {
  const f = (v) => v == null ? "–" : String(v);
  return [`cg compare: rows cmc ${r.rows.cmc} · cg ${r.rows.cg} · paired ${r.rows.paired}`, `cg compare: rows ranked 1–500 cmc ${r.rows.cmc500} · cg ${r.rows.cg500} · shown by the app cmc ${r.rows.cmcShown500} · cg ${r.rows.cgShown500} · CoinGecko pegs tagged ${r.rows.cgPegTagged} · fund shares left out ${f(r.rows.fundsOut)}`, `cg compare: shown top 100 in both ${r.top100.both}/${r.top100.n} · shown ranks 1–500 in both ${r.top500.both}/${r.top500.n} · every row top 100 in both ${r.top100raw.both}/${r.top100raw.n}`, `cg compare: pairs by id ${r.pairs.id} · id map ${r.pairs.map} · ticker+name ${r.pairs.name} · ticker only ${r.pairs.sym} · names differ ${r.pairs.nameMismatch}`, `cg compare: price diff median ${f(r.price.medianPct)}% · p90 ${f(r.price.p90Pct)}% · over 2% ${r.price.over2} · over 10% ${r.price.over10}`, `cg compare: trusted pairs only (id, id map or names agree) — price diff median ${f(r.price.trusted.medianPct)}% · over 2% ${r.price.trusted.over2} · over 10% ${r.price.trusted.over10}`, `cg compare: 24h change diff median ${f(r.ch24.medianPts)} pts · p90 ${f(r.ch24.p90Pts)} pts`, `cg compare: market 24h — from each source's own rows gap ${f(r.global.ch24.rows.gapPts)} pts · CoinMarketCap's value kept from an earlier run ${r.global.ch24.cmc.kept ? "yes" : "no"}`, `cg compare: total mcap ${f(r.global.mcapPct)}% · volume ${f(r.global.volPct)}% · 24h ${f(r.global.ch24Pts)} pts · dominance BTC ${f(r.global.domPts.btc)} ETH ${f(r.global.domPts.eth)} USDT ${f(r.global.domPts.usdt)} pts`, `cg compare: 7d lines cmc ${f(r.spark.cmc.spark7)}% · cg ${f(r.spark.cg.spark7)}% · 24h lines cmc ${f(r.spark.cmc.spark24)}% · cg ${f(r.spark.cg.spark24)}%`, `cg compare: bStocks cmc ${r.stocks.cmc} · cg ${r.stocks.cg} · same ticker ${r.stocks.bySym} · price diff median ${f(r.stocks.medianPct)}%`, `cg compare: CoinGecko calls this run ${f(r.calls)}`];
}
function main(liveDir, shadowDir, { log = console.log, root } = {}) {
  const m = path.resolve(liveDir || "out", "m"), s = path.resolve(shadowDir || "out-shadow");
  const shadow = readJson(path.join(s, "cg-market.json"));
  if (!shadow) {
    log("cg compare: no shadow snapshot");
    return null;
  }
  let M = null;
  try {
    M = appMarket(root || path.resolve(path.dirname(new URL(import.meta.url).pathname), ".."));
  } catch (_) {
    log("cg compare: the app's market rules could not be read — pegs by the tag only");
  }
  const r = compare({ live: readJson(path.join(m, "market.json")), live500: readJson(path.join(m, "top500.json")), shadow, shadow1000: readJson(path.join(s, "cg-top1000.json")), idmap: readJson(path.join(m, "idmap.json")), M });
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
  normName,
  pairRows,
  quant,
  rowsCh24,
  sameName
};
