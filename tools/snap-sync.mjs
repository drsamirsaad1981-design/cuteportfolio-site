import { ownYear, ownOk } from "./own-shape.mjs";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";
const SNAP_FILES = ["market.json", "top500.json", "etf.json", "macro.json", "alt.json", "btcday.json", "rainbow.json"];
const WORKER = process.env.SNAP_WORKER || "https://samsam-analysis.dr-samir-saad-1981.workers.dev";
const AUD = "cute-portfolio-snap";
const CG_MARK = /"src"\s*:\s*"(cg|CoinGecko)"/;
async function oidc(env = process.env, fetchFn = fetch) {
  const u = env.ACTIONS_ID_TOKEN_REQUEST_URL, t = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!u || !t) throw new Error("no OIDC (the workflow needs permissions: id-token: write)");
  const r = await fetchFn(u + (u.includes("?") ? "&" : "?") + "audience=" + AUD, { headers: { authorization: "bearer " + t, accept: "application/json" } });
  const j = r.ok ? await r.json() : null;
  if (!j || !j.value) throw new Error("OIDC " + r.status);
  return j.value;
}
function bundleP(dir) {
  const d = path.join(dir, "p");
  if (!fs.existsSync(d)) return null;
  const out = {};
  for (const f of fs.readdirSync(d).sort()) if (/^[a-z0-9_][a-z0-9._-]{0,99}\.json$/.test(f)) {
    try {
      out[f] = JSON.parse(fs.readFileSync(path.join(d, f), "utf8"));
    } catch (_) {
    }
  }
  return out["index.json"] ? out : null;
}
async function pullP(dir, { token, fetchFn = fetch, log = console.log } = {}) {
  const d = path.join(dir, "p");
  if (fs.existsSync(path.join(d, "index.json"))) {
    log("pull p/: kept from the job's cache");
    return 0;
  }
  try {
    const r = await fetchFn(`${WORKER}/prices/p/_all.json`, { headers: { authorization: "Bearer " + token } });
    const j = r.ok ? JSON.parse(await r.text()) : null;
    let n = 0;
    if (j && j["index.json"]) {
      fs.mkdirSync(d, { recursive: true });
      for (const [f, v] of Object.entries(j)) if (/^[a-z0-9_][a-z0-9._-]{0,99}\.json$/.test(f) && v && typeof v === "object") {
        fs.writeFileSync(path.join(d, f), JSON.stringify(v));
        n++;
      }
    }
    log(`pull p/: ${r.status}${n ? " " + n + " files" : ""}`);
    return n;
  } catch (e) {
    log(`pull p/: ${String(e && e.message).slice(0, 80)}`);
    return 0;
  }
}
async function pushP(dir, { token, fetchFn = fetch, log = console.log } = {}) {
  const b = bundleP(dir);
  if (!b) {
    log("push p/: no files");
    return false;
  }
  try {
    const body = JSON.stringify(b);
    const r = await fetchFn(`${WORKER}/prices/p/_all.json`, { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body });
    log(`push p/: ${r.status} (${Object.keys(b).length} files, ${body.length} bytes)`);
    return !!r.ok;
  } catch (e) {
    log(`push p/: ${String(e && e.message).slice(0, 80)}`);
    return false;
  }
}
let storeHook = null;
import { shapeOk, storeBetter } from "./fng-shape.mjs";
const STORE_FIRST = ["fundhist.json", "fngclose.json", "fngown.json"];
SNAP_FILES.push(...STORE_FIRST);
storeHook = { names: STORE_FIRST, better: storeBetter, why: (f, w) => shapeOk(f, w) ? "behind the cached copy" : "not a whole file" };
async function pull(dir, { token, fetchFn = fetch, log = console.log, only = null, strict = false } = {}) {
  let n = 0, bad = false;
  for (const f of only ? SNAP_FILES.filter((x) => only.includes(x)) : SNAP_FILES) {
    const p = path.join(dir, "m", f);
    const first = !!storeHook && storeHook.names.includes(f);
    if (fs.existsSync(p) && !first) {
      log(`pull ${f}: kept from the job's cache`);
      continue;
    }
    try {
      const r = await fetchFn(`${WORKER}/prices/m/${f}`, { headers: { authorization: "Bearer " + token } });
      let text = r.ok ? await r.text() : "";
      if (strict && !r.ok) {
        let body = "";
        try {
          body = await r.text();
        } catch (_) {
        }
        if (!(r.status === 404 && /"not yet"/.test(body))) {
          bad = true;
          log(`pull ${f}: ${r.status} — not the store's answer`);
          continue;
        }
      }
      if (text && first) {
        const w = JSON.parse(text), c = fs.existsSync(p) ? (() => {
          try {
            return JSON.parse(fs.readFileSync(p, "utf8"));
          } catch (_) {
            return null;
          }
        })() : null;
        if (!storeHook.better(f, w, c)) {
          log(`pull ${f}: ${r.status} — not taken (${storeHook.why(f, w)})`);
          continue;
        }
      }
      if (text) {
        JSON.parse(text);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, text);
        n++;
      }
      log(`pull ${f}: ${r.status}${text ? " " + text.length + " bytes" : fs.existsSync(p) ? " (the cached copy stands in)" : ""}`);
    } catch (e) {
      if (strict) bad = true;
      log(`pull ${f}: ${String(e && e.message).slice(0, 80)}${fs.existsSync(p) ? " (the cached copy stands in)" : ""}`);
    }
  }
  return bad ? -1 : n;
}
async function push(dir, { token, fetchFn = fetch, log = console.log, seen = null, only = null } = {}) {
  let all = true, kept = {};
  if (seen) try {
    kept = JSON.parse(fs.readFileSync(seen, "utf8")) || {};
  } catch (_) {
    kept = {};
  }
  for (const f of only ? SNAP_FILES.filter((x) => only.includes(x)) : SNAP_FILES) {
    const p = path.join(dir, "m", f);
    if (!fs.existsSync(p)) {
      log(`push ${f}: no file`);
      all = false;
      continue;
    }
    const body = fs.readFileSync(p, "utf8"), h = crypto.createHash("sha256").update(body).digest("hex");
    if (seen && kept[f] === h) {
      log(`push ${f}: unchanged`);
      continue;
    }
    try {
      const r = await fetchFn(`${WORKER}/prices/m/${f}`, { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body });
      log(`push ${f}: ${r.status}${r.status === 410 ? " (past its 24 h — gone)" : ""}`);
      if (!r.ok) {
        all = false;
        delete kept[f];
      } else kept[f] = h;
    } catch (e) {
      log(`push ${f}: ${String(e && e.message).slice(0, 80)}`);
      all = false;
      delete kept[f];
    }
  }
  if (seen) try {
    fs.writeFileSync(seen, JSON.stringify(kept));
  } catch (_) {
  }
  return all;
}
const SHADOW = { "cg-market.json": "shadow-cg-market.json", "cg-top1000.json": "shadow-cg-top1000.json", "cg-report.json": "shadow-cg-report.json" };
async function pushShadow(dir, { token, fetchFn = fetch, log = console.log } = {}) {
  let n = 0;
  for (const [f, name] of Object.entries(SHADOW)) {
    const p = path.join(dir, f);
    if (!fs.existsSync(p)) {
      log(`push ${name}: no file`);
      continue;
    }
    try {
      const r = await fetchFn(`${WORKER}/prices/m/${name}`, { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: fs.readFileSync(p, "utf8"), signal: AbortSignal.timeout(15e3) });
      log(`push ${name}: ${r.status}`);
      if (r.ok) n++;
    } catch (e) {
      log(`push ${name}: ${String(e && e.message).slice(0, 80)}`);
    }
  }
  return n;
}
const DAILY = ["cg-alt.json", "cg-season.json", "cg-stables.json", "cg-stocks.json", "cg-close.json", "cg-vol.json"];
const CHAIN_FILE = "stables-chain.json";
const WATCH_FILE = "soso-watch.json";
async function pushDaily(dir, files = DAILY, { token, fetchFn = fetch, log = console.log } = {}) {
  const sent = {};
  for (const f of files) {
    if (!DAILY.includes(f) && f !== CHAIN_FILE && f !== WATCH_FILE) {
      log(`push ${f}: not a daily file`);
      continue;
    }
    const p = path.join(dir, f);
    if (!fs.existsSync(p)) {
      log(`push ${f}: no file`);
      continue;
    }
    try {
      const r = await fetchFn(`${WORKER}/prices/m/${f}`, { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: fs.readFileSync(p, "utf8"), signal: AbortSignal.timeout(2e4) });
      log(`push ${f}: ${r.status}`);
      sent[f] = !!r.ok;
    } catch (e) {
      log(`push ${f}: ${String(e && e.message).slice(0, 80)}`);
      sent[f] = false;
    }
  }
  return sent;
}
const ownFile = (f) => ownYear(f) != null, ownWhole = (f, t) => {
  try {
    return ownOk(f, JSON.parse(t));
  } catch (_) {
    return false;
  }
};
async function pullOwn(dir, { token, fetchFn = fetch, log = console.log, year = (new Date()).getUTCFullYear() } = {}) {
  let n = 0, doubt = false;
  fs.mkdirSync(dir, { recursive: true });
  for (let y = 2020; y <= year; y++) {
    const f = `own-${y}.json`, p = path.join(dir, f);
    if (fs.existsSync(p)) {
      if (ownWhole(f, fs.readFileSync(p, "utf8"))) continue;
      fs.rmSync(p);
    }
    try {
      const r = await fetchFn(`${WORKER}/prices/m/${f}`, { headers: { authorization: "Bearer " + token }, signal: AbortSignal.timeout(2e4) }), t = r.ok ? await r.text() : "";
      if (ownWhole(f, t)) {
        fs.writeFileSync(p + ".tmp", t);
        fs.renameSync(p + ".tmp", p);
        n++;
      } else if (r.status !== 404) doubt = true;
      log(`pull ${f}: ${r.status}`);
    } catch (e) {
      doubt = true;
      log(`pull ${f}: ${String(e && e.message).slice(0, 80)}`);
    }
  }
  return doubt ? -1 : n;
}
async function pushOwn(dir, { token, fetchFn = fetch, log = console.log } = {}) {
  const S = path.join(dir, "pushed.json");
  let kept = {}, all = true;
  try {
    kept = JSON.parse(fs.readFileSync(S, "utf8")) || {};
  } catch (_) {
  }
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).filter(ownFile).sort() : []) {
    const p = path.join(dir, f), body = fs.readFileSync(p, "utf8"), h = crypto.createHash("sha256").update(body).digest("hex");
    if (kept[f] === h) continue;
    try {
      const r = await fetchFn(`${WORKER}/prices/m/${f}`, { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body, signal: AbortSignal.timeout(2e4) });
      log(`push ${f}: ${r.status}`);
      if (r.ok) {
        kept[f] = h;
        continue;
      }
      all = false;
      delete kept[f];
      if (r.status === 409) for (const g of fs.readdirSync(dir).filter(ownFile)) fs.rmSync(path.join(dir, g));
    } catch (e) {
      all = false;
      log(`push ${f}: ${String(e && e.message).slice(0, 80)}`);
    }
    break;
  }
  if (fs.existsSync(dir)) fs.writeFileSync(S, JSON.stringify(kept));
  return all;
}
async function alerts({ token, fetchFn = fetch, log = console.log } = {}) {
  try {
    const r = await fetchFn(`${WORKER}/alerts/run`, { method: "POST", headers: { authorization: "Bearer " + token }, signal: AbortSignal.timeout(9e4) });
    let j = null;
    try {
      j = JSON.parse(await r.text());
    } catch (_) {
    }
    if (r.ok && j && j.ran === true) {
      const kinds = Array.isArray(j.kinds) && j.kinds.length ? " (" + j.kinds.map((k) => String(k).replace(/[^a-z0-9]/gi, "").slice(0, 12)).join(", ") + ")" : "";
      log(`alerts: ${+j.sent || 0} sent${j.failed ? `, ${+j.failed} failed` : ""}${kinds}${j.saved ? "" : " — memory not saved (the next run tries again)"}`);
      return "ran";
    }
    if (r.status >= 400 && r.status < 500 || j && j.ran === false) {
      log(`alerts: not run by the Worker (${r.status}${j && j.why ? " " + String(j.why).replace(/[^\w .:-]/g, "").slice(0, 60) : ""})`);
      return "no";
    }
    log(`alerts: no clear answer from the Worker (${r.status})`);
    return "unknown";
  } catch (e) {
    log(`alerts: ${String(e && e.message).slice(0, 80)}`);
    return "unknown";
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, dir = "out", group = "m"] = process.argv.slice(2);
  try {
    const token = await oidc();
    if (mode === "alerts") process.exit(await alerts({ token }) === "no" ? 3 : 0);
    if (mode === "pull-own") process.exit(await pullOwn(dir, { token }) < 0 ? 1 : 0);
    if (mode === "push-own") process.exit(await pushOwn(dir, { token }) ? 0 : 1);
    if (mode === "push-shadow") {
      await pushShadow(dir, { token });
      process.exit(0);
    }
    const only = process.argv[5] ? process.argv[5].split(",") : null;
    if (only && (!only.length || only.some((f) => !SNAP_FILES.includes(f)))) {
      console.log("push: unknown file");
      process.exit(2);
    }
    if (mode === "pull") {
      const strict = process.argv[6] === "strict";
      const n = await (group === "p" ? pullP : pull)(dir, { token, only, strict });
      process.exit(strict && n < 0 ? 1 : 0);
    }
    if (mode === "push") process.exit(await (group === "p" ? pushP : push)(dir, { token, seen: process.env.SNAP_SEEN || null, only }) ? 0 : 1);
    console.log("usage: snap-sync.mjs pull|push <dir> [m|p] · snap-sync.mjs push-shadow <dir> · snap-sync.mjs alerts");
    process.exit(2);
  } catch (e) {
    console.log(String(e && e.message).slice(0, 120));
    process.exit(mode === "pull" || mode === "push-shadow" ? 0 : mode === "alerts" ? 3 : 1);
  }
}
export {
  CG_MARK,
  CHAIN_FILE,
  DAILY,
  SHADOW,
  SNAP_FILES,
  STORE_FIRST,
  WATCH_FILE,
  WORKER,
  alerts,
  bundleP,
  oidc,
  pull,
  pullOwn,
  pullP,
  push,
  pushDaily,
  pushOwn,
  pushP,
  pushShadow,
  storeBetter
};
