import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { HL_IDS, unitOf } from "./hl-prices.mjs";
import { ownYear, ownOk } from "./own-shape.mjs";
const DAY = 864e5, HL = process.env.HL_INFO || "https://api.hyperliquid.xyz/info";
const SRC = "Hyperliquid", FROM = Date.UTC(2020, 0, 1) / DAY;
const CALLS = 40, PACE = 1500, BUDGET = 1e5;
const WEIGHT = 850, cost = (n) => 20 + Math.ceil(n / 60);
const SETTLE = 20 * 6e4;
const BACK = 3, AGREE = 0.02;
const jan1 = (y) => Date.UTC(y, 0, 1) / DAY, yearOf = (d) => new Date(d * DAY).getUTCFullYear();
const sig = (v) => +(+v).toPrecision(7);
function load(dir) {
  const S = new Map();
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const y = ownYear(f);
    if (y == null) continue;
    let j;
    try {
      j = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
    } catch (_) {
      j = null;
    }
    if (!ownOk(f, j)) throw new Error(f + " is not a whole file");
    for (const [id, a] of Object.entries(j.ids)) {
      const d = S.get(id) || S.set(id, new Map()).get(id);
      a.forEach((v, i) => {
        if (v != null) d.set(jan1(y) + i, v);
      });
    }
  }
  return S;
}
function yearFile(S, y) {
  const a = jan1(y), b = jan1(y + 1), ids = {};
  for (const id of [...S.keys()].sort()) {
    const d = S.get(id);
    let top = -1;
    for (const k of d.keys()) if (k >= a && k < b && k - a > top) top = k - a;
    if (top >= 0) ids[id] = Array.from({ length: top + 1 }, (_, i) => d.get(a + i) ?? null);
  }
  return { v: 1, year: y, src: SRC, ids };
}
const lastOf = (d) => {
  let n = null;
  if (d) {
    for (const k of d.keys()) if (n == null || k > n) n = k;
  }
  return n;
};
const target = (now) => Math.floor((now - SETTLE) / DAY) - 1;
function todo(S, now, tried = {}) {
  const t = target(now);
  return [...HL_IDS].map(([name, id]) => ({ name, id, last: lastOf(S.get(id)) })).filter((x) => !(x.last >= t && x.last != null) && tried[x.id] !== t).sort((a, b) => (a.last == null) - (b.last == null) || a.last - b.last);
}
function read(name, answer, kept, t) {
  if (!Array.isArray(answer)) return { bad: "no answer" };
  const m = unitOf(name).mult, days = new Map();
  for (const c of answer) {
    const k = c && +c.t / DAY, v = c && +c.c / m;
    if (Number.isInteger(k) && k >= FROM && k <= t && v > 0 && isFinite(v)) days.set(k, sig(v));
  }
  const last = lastOf(kept);
  if (last != null) {
    const both = [...days].filter(([k]) => kept.has(k));
    if (!both.length) return { bad: "nothing to hold it against" };
    if (both.some(([k, v]) => Math.abs(v / kept.get(k) - 1) > AGREE)) return { bad: "does not agree with the kept days" };
  }
  return { days: new Map([...days].filter(([k]) => !(kept && kept.has(k)))) };
}
async function run(dir, { fetchFn = fetch, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console.log, calls = CALLS } = {}) {
  const t0 = now(), t = target(t0), S = load(dir);
  const F = path.join(dir, "tried.json");
  let tried = {};
  try {
    tried = JSON.parse(fs.readFileSync(F, "utf8")).t || {};
  } catch (_) {
  }
  const list = todo(S, t0, tried);
  if (!list.length) {
    log("own closes: nothing due ·", S.size, "coins kept");
    return { asked: 0, added: 0, files: [] };
  }
  const touched = new Set(), refused = [];
  let asked = 0, added = 0, silent = 0, spent = 0;
  for (const x of list.slice(0, calls)) {
    if (now() - t0 > BUDGET || spent >= WEIGHT) break;
    const at = now(), kept = S.get(x.id);
    asked++;
    let j = null;
    try {
      const r = await fetchFn(HL, { method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(15e3), body: JSON.stringify({ type: "candleSnapshot", req: { coin: x.name, interval: "1d", startTime: (x.last == null ? FROM : x.last - BACK + 1) * DAY, endTime: (t + 1) * DAY - 1 } }) });
      if (r.status === 429) {
        log("own closes: asked to slow down — the rest next run");
        break;
      }
      j = r.ok ? await r.json() : null;
    } catch (_) {
    }
    spent += cost(Array.isArray(j) ? j.length : 0);
    if (!Array.isArray(j)) {
      if (++silent >= 5) {
        log("own closes: no answer five times — the rest next run");
        break;
      }
    } else {
      silent = 0;
      const a = read(x.name, j, kept, t);
      if (a.bad) refused.push(x.id + " (" + a.bad + ")");
      else {
        const d = kept || new Map();
        for (const [k, v] of a.days) {
          d.set(k, v);
          touched.add(yearOf(k));
          added++;
        }
        if (d.size) S.set(x.id, d);
      }
      if (!(lastOf(S.get(x.id)) >= t)) tried[x.id] = t;
    }
    await sleep(Math.max(0, PACE - (now() - at)));
  }
  const files = [];
  for (const y of [...touched].sort()) {
    const f = `own-${y}.json`, p = path.join(dir, f), j = yearFile(S, y);
    if (!ownOk(f, j)) throw new Error(f + " would not be whole");
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p + ".tmp", JSON.stringify(j));
    fs.renameSync(p + ".tmp", p);
    files.push(f);
  }
  for (const id in tried) if (tried[id] < t) delete tried[id];
  try {
    fs.mkdirSync(path.dirname(F), { recursive: true });
    fs.writeFileSync(F, JSON.stringify({ t: tried }));
  } catch (_) {
  }
  if (refused.length) console.log(`::warning::own closes: ${refused.length} answer(s) refused — ${refused.join(", ")}`);
  log("own closes: asked", asked, "· new days", added, "· coins kept", S.size, "· left for the next run", Math.max(0, list.length - asked), "· files", files.join(" ") || "none");
  return { asked, added, files, refused };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) run(process.argv[2] || "own-closes").catch((e) => {
  console.error("own closes:", e && e.message);
  process.exit(1);
});
export {
  AGREE,
  BACK,
  BUDGET,
  CALLS,
  FROM,
  PACE,
  SETTLE,
  SRC,
  WEIGHT,
  cost,
  load,
  read,
  run,
  target,
  todo,
  yearFile
};
