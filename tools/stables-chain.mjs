import fs from "node:fs";
import path from "node:path";
const STABLES_CHAIN = false;
const CHAIN_COINS = [];
const DRIFT = 0.05, MAX_AGE = 24 * 36e5, END_MS = 6 * 36e5, WINDOW = 30;
const PAUSE_MS = 300, TIMEOUT = 15e3, CHAIN_DEADLINE = 4e4, FRESH_MS = 60 * 6e4, DAYS_KEPT = 400;
const BACKOFF = [1e3, 2e3, 4e3, 8e3], RETRY_AFTER_MAX = 3e4, BEHIND_TRIES = 2, BEHIND_WAIT = 2e3;
const HOSTS = { ethereum: "ethereum-rpc.publicnode.com", bsc: "bsc-rpc.publicnode.com", base: "base-rpc.publicnode.com", arbitrum: "arbitrum-one-rpc.publicnode.com", polygon: "polygon-bor-rpc.publicnode.com", avalanche: "avalanche-c-chain-rpc.publicnode.com", optimism: "optimism-rpc.publicnode.com", linea: "linea-rpc.publicnode.com", unichain: "unichain-rpc.publicnode.com", sonic: "sonic-rpc.publicnode.com", solana: "solana-rpc.publicnode.com", tron: "tron-rpc.publicnode.com" };
const TRON_BACKUP = "api.trongrid.io";
const ALLOWED = new Set([...Object.values(HOSTS), TRON_BACKUP]);
const callOk = (url) => {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && ALLOWED.has(u.hostname);
  } catch (_) {
    return false;
  }
};
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const loadConfig = (root = ROOT) => JSON.parse(fs.readFileSync(path.join(root, "tools", "stables-chain.json"), "utf8"));
const DAY = 864e5, iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const enabledOf = (on = STABLES_CHAIN, coins = CHAIN_COINS) => on ? Array.isArray(coins) ? coins.map(String) : [] : [];
const bandOf = (c) => +c.band > 0 ? Math.min(DRIFT, +c.band) : DRIFT;
function raWait(v, nowMs) {
  if (v == null) return null;
  const s = String(v).trim();
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) return +s * 1e3;
  const t = Date.parse(s);
  return isFinite(t) ? Math.max(0, t - nowMs) : null;
}
const rpcLimited = (j) => !!(j && typeof j === "object" && j.error && (+j.error.code === -32005 || +j.error.code === 429));
function door({ fetchFn = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now(), log = () => {
}, deadline = CHAIN_DEADLINE, pause = PAUSE_MS } = {}) {
  const t0 = now(), d = { calls: 0, waits: [], down: new Set(), over: false };
  let last = -Infinity;
  const left = () => deadline - (now() - t0);
  const timeUp = () => {
    if (!d.over) log("chain: time is up — the rest waits for the next run");
    d.over = true;
    return new Error("time is up");
  };
  d.post = async (url, body, headers = {}) => {
    if (!callOk(url)) throw new Error("host not allowed");
    const host = new URL(url).hostname;
    if (d.over) throw new Error("time is up");
    if (d.down.has(host)) throw new Error("down this run");
    for (let i = 0; ; i++) {
      const gap = Math.max(0, last + pause - now());
      if (left() <= gap) throw timeUp();
      if (gap > 0) await sleep(gap);
      d.calls++;
      let r = null, s = 0;
      try {
        r = await fetchFn(url, { method: "POST", redirect: "error", headers: { "content-type": "application/json", accept: "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(Math.max(1, Math.min(TIMEOUT, left()))) });
      } catch (e) {
        if (/redirect/i.test(String(e && e.message) + " " + String(e && e.cause && e.cause.message))) {
          last = now();
          d.down.add(host);
          throw new Error("redirect refused");
        }
        r = null;
      }
      last = now();
      s = r ? r.status : 0;
      if (r && r.ok) {
        let j;
        try {
          j = await r.json();
        } catch (_) {
          d.down.add(host);
          throw new Error("not JSON");
        }
        if (!rpcLimited(j)) return j;
        s = 429;
      }
      if (r && s !== 429 && s < 500) {
        d.down.add(host);
        throw new Error("status " + s);
      }
      if (s === 429 ? i >= BACKOFF.length : i >= 1) break;
      const ra = s === 429 && r && r.headers && typeof r.headers.get === "function" ? raWait(r.headers.get("retry-after"), now()) : null;
      if (ra != null && ra > RETRY_AFTER_MAX) {
        log("chain: " + host + " asks for a long wait — not asked again this run");
        break;
      }
      const w = ra != null && ra > 0 ? ra : BACKOFF[i];
      if (left() <= w) {
        d.down.add(host);
        throw timeUp();
      }
      d.waits.push(w);
      log("chain: " + host + " answered " + (s || "nothing") + " — waiting " + Math.round(w / 1e3) + " s");
      await sleep(w);
    }
    d.down.add(host);
    throw new Error("no answer");
  };
  d.wait = async (ms) => {
    if (left() <= ms) throw timeUp();
    await sleep(ms);
  };
  return d;
}
const hex = (h) => {
  const s = String(h || "").replace(/^0x/, "");
  if (!/^[0-9a-fA-F]+$/.test(s)) throw new Error("not a number");
  return BigInt("0x" + s);
};
const pad = (a) => String(a).replace(/^0x/, "").toLowerCase().padStart(64, "0");
const units = (b, dec) => Number(b) / 10 ** dec;
async function evmBlock(D, chain) {
  const j = await D.post("https://" + HOSTS[chain], { jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] });
  if (!j || j.error || !/^0x[0-9a-fA-F]+$/.test(String(j.result || ""))) throw new Error("eth_blockNumber refused");
  const n = BigInt(j.result) - 5n;
  return "0x" + (n > 0n ? n : 0n).toString(16);
}
async function evmCall(D, chain, to, data, tag = "latest") {
  const j = await D.post("https://" + HOSTS[chain], { jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to, data }, tag] });
  if (!j || j.error || j.result == null) throw new Error("eth_call refused");
  return hex(j.result);
}
async function tronCall(D, addr, sel, param = "", key = "") {
  const body = { owner_address: addr, contract_address: addr, function_selector: sel, parameter: param, visible: true };
  const pick = (j) => {
    const r = j && Array.isArray(j.constant_result) && j.constant_result[0];
    if (!r) throw new Error("no result");
    return hex(r);
  };
  try {
    return pick(await D.post("https://" + HOSTS.tron + "/wallet/triggerconstantcontract", body));
  } catch (e) {
    if (D.over) throw e;
    return pick(await D.post("https://" + TRON_BACKUP + "/wallet/triggerconstantcontract", body, key ? { "TRON-PRO-API-KEY": key } : {}));
  }
}
const TOKEN_PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];
const b58 = (t) => {
  let n = 0n;
  for (const c of String(t)) {
    const d = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz".indexOf(c);
    if (d < 0) throw new Error("not base58");
    n = n * 58n + BigInt(d);
  }
  return n.toString(16).padStart(64, "0");
};
async function solAccount(D, addr, slot = 0) {
  const body = { jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [addr, { encoding: "base64", commitment: "finalized", ...slot ? { minContextSlot: slot } : {} }] };
  let j = await D.post("https://" + HOSTS.solana, body);
  for (let i = 0; i < BEHIND_TRIES && j && j.error && +j.error.code === -32016; i++) {
    await D.wait(BEHIND_WAIT);
    j = await D.post("https://" + HOSTS.solana, body);
  }
  const v = j && j.result && j.result.value;
  if (!v || !TOKEN_PROGRAMS.includes(v.owner) || !Array.isArray(v.data) || v.data[1] !== "base64") throw new Error("getAccountInfo refused");
  return { d: Buffer.from(v.data[0], "base64"), slot: +(j.result.context && j.result.context.slot) || 0 };
}
async function solMint(D, token) {
  const { d, slot } = await solAccount(D, token);
  if (!(d.length === 82 || d.length > 165 && d[165] === 1) || d[45] !== 1) throw new Error("not a mint");
  return { b: d.readBigUInt64LE(36), dec: d[44], slot };
}
async function solBalance(D, addr, token, slot) {
  const { d } = await solAccount(D, addr, slot);
  if (!(d.length === 165 || d.length > 165 && d[165] === 2) || d.subarray(0, 32).toString("hex") !== b58(token)) throw new Error("not an account of this token");
  return d.readBigUInt64LE(64);
}
async function readPart(D, p, { tronKey = "" } = {}) {
  if (p.chain === "solana") {
    const s = await solMint(D, p.token);
    if (p.dec != null && s.dec !== p.dec) throw new Error("decimals changed");
    let less2 = 0;
    for (const x of p.less || []) less2 += units(await solBalance(D, x.addr, p.token, s.slot), s.dec);
    return { sup: units(s.b, s.dec), less: less2 };
  }
  if (p.chain === "tron") {
    for (const x of p.less || []) if (!/^[0-9a-fA-F]{64}$/.test(String(x.hex || ""))) throw new Error("a Tron treasury needs its hex form");
    const [sup2, dec2] = [await tronCall(D, p.token, "totalSupply()", "", tronKey), Number(await tronCall(D, p.token, "decimals()", "", tronKey))];
    if (p.dec != null && dec2 !== p.dec) throw new Error("decimals changed");
    let less2 = 0;
    for (const x of p.less || []) less2 += units(await tronCall(D, p.token, "balanceOf(address)", x.hex, tronKey), dec2);
    return { sup: units(sup2, dec2), less: less2 };
  }
  if (!HOSTS[p.chain]) throw new Error("no endpoint for " + p.chain);
  const tag = (p.less || []).length ? await evmBlock(D, p.chain) : "latest";
  const sup = await evmCall(D, p.chain, p.token, "0x18160ddd", tag), dec = Number(await evmCall(D, p.chain, p.token, "0x313ce567", tag));
  if (p.dec != null && dec !== p.dec) throw new Error("decimals changed");
  let less = 0;
  for (const x of p.less || []) less += units(await evmCall(D, p.chain, p.token, "0x70a08231" + pad(x.addr), tag), dec);
  return { sup: units(sup, dec), less };
}
const emptyState = () => ({ v: 3, parts: {}, days: {}, latest: {}, sig: {} });
const loadState = (s) => s && s.v === 3 && s.parts && typeof s.parts === "object" ? { v: 3, parts: { ...s.parts }, days: { ...s.days || {} }, latest: { ...s.latest || {} }, sig: { ...s.sig || {} } } : emptyState();
const sigOf = (c) => JSON.stringify(c.parts.map((p) => [p.chain, String(p.token).toLowerCase(), p.dec, (p.less || []).map((x) => [String(x.addr).toLowerCase(), x.hex || ""])]));
function syncSig(state, cfg, log = () => {
}) {
  const st = loadState(state);
  for (const c of cfg.coins) {
    const g = sigOf(c);
    if (st.sig[c.sym] && st.sig[c.sym] !== g) {
      delete st.days[c.sym];
      delete st.latest[c.sym];
      for (const k of Object.keys(st.parts)) if (k.startsWith(c.sym + ":")) delete st.parts[k];
      log("chain: " + c.sym + " — its parts changed in the json, its days start again");
    }
    st.sig[c.sym] = g;
  }
  return st;
}
const dayStart = (ms) => Math.floor(ms / DAY) * DAY;
const morningOpen = (nowMs) => nowMs - dayStart(nowMs) < END_MS;
const lacksDay = (state, sym, nowMs) => !((state.days || {})[sym] || {})[iso(dayStart(nowMs) - DAY)];
const morningNeed = (state, cfg, nowMs) => morningOpen(nowMs) ? cfg.coins.filter((c) => lacksDay(state, c.sym, nowMs)).map((c) => c.sym) : [];
async function readAll({ cfg, state, D, nowMs = Date.now(), log = () => {
}, tronKey = "", only = null }) {
  const st = loadState(state);
  let read = 0, kept = 0;
  const failed = [];
  for (const c of cfg.coins) for (const p of c.parts) {
    if (only && !only.includes(c.sym)) continue;
    const k = c.sym + ":" + p.chain, old = st.parts[k];
    if (old && nowMs - old.at < FRESH_MS && iso(old.at) === iso(nowMs)) {
      kept++;
      continue;
    }
    try {
      const r = await readPart(D, p, { tronKey });
      if (!(r.sup > 0) || r.less < 0 || r.less > r.sup) throw new Error("not a supply");
      st.parts[k] = { v: Math.round(r.sup - r.less), sup: Math.round(r.sup), less: Math.round(r.less), at: nowMs };
      read++;
    } catch (e) {
      failed.push(k);
      if (!D.over) log("chain: " + k + " waits (" + String(e && e.message).slice(0, 40) + ")" + (old ? " — the last reading is kept" : ""));
    }
  }
  for (const k of Object.keys(st.parts)) if (!(nowMs - st.parts[k].at < MAX_AGE * 7)) delete st.parts[k];
  return { state: st, read, kept, failed, calls: D.calls };
}
function coinReading(c, state) {
  const ps = c.parts.map((p) => state.parts[c.sym + ":" + p.chain]);
  if (!ps.length || !ps.every(Boolean)) return null;
  return { v: ps.reduce((a, p) => a + p.v, 0), at: Math.min(...ps.map((p) => p.at)), newest: Math.max(...ps.map((p) => p.at)) };
}
const cgSupply = (rows, id) => {
  const r = (rows || []).find((x) => x && x.id === id);
  if (!r) return null;
  const v = +r.circ > 0 ? +r.circ : +r.mcap > 0 && +r.price > 0 ? +r.mcap / +r.price : 0;
  return v > 0 ? v : null;
};
function keepDays(state, cfg, nowMs = Date.now(), rows = null) {
  const cut = iso(nowMs - DAYS_KEPT * DAY), days = { ...state.days || {} }, latest = { ...state.latest || {} };
  for (const c of cfg.coins) {
    const r = coinReading(c, state), d = { ...days[c.sym] || {} };
    if (r) {
      if (!latest[c.sym] || r.at > latest[c.sym].at) latest[c.sym] = { v: r.v, at: r.at };
      const d0 = dayStart(r.at);
      if (r.newest < d0 + END_MS) {
        const key = iso(d0 - DAY), cg = cgSupply(rows, c.cg);
        if (!d[key]) d[key] = { v: r.v, ok: cg ? Math.abs(r.v / cg - 1) <= bandOf(c) : null };
      }
    }
    for (const k of Object.keys(d)) if (k < cut) delete d[k];
    days[c.sym] = d;
  }
  return { ...state, days, latest };
}
function cover(days, today) {
  let n = 0;
  for (let d = today - WINDOW; d < today; d++) {
    const x = (days || {})[iso(d * DAY)];
    if (x && x.ok === true && +x.v > 0) n++;
  }
  return n;
}
function guard({ cfg, state, list, nowMs = Date.now(), enabled = enabledOf() }) {
  const out = {}, byId = new Map((list || []).map((x) => [x.id, x]));
  for (const c of cfg.coins) {
    const r = coinReading(c, state), band = bandOf(c), age = r ? nowMs - r.at : Infinity;
    const row = byId.get(c.cg), cg = row && +row.circ > 0 ? +row.circ : null;
    const pct = r && cg ? Math.round((r.v / cg - 1) * 1e3) / 10 : null;
    const st = !(age <= MAX_AGE) ? "stale" : !cg ? "nocg" : Math.abs(r.v / cg - 1) > band ? "drift" : !(age <= FRESH_MS) ? "wait" : "ok";
    out[c.sym] = { st, v: r ? r.v : null, at: r ? r.at : null, pct, cg: c.cg, band, on: enabled.includes(c.sym) };
  }
  return out;
}
function mix({ list, g, state, nowMs = Date.now() }) {
  const today = Math.floor(nowMs / DAY), days = state.days || {};
  const use = Object.entries(g).filter(([sym, x]) => x.on && x.st === "ok" && cover(days[sym], today) === WINDOW && (list || []).some((r) => r.id === x.cg));
  if (!use.length) return null;
  const byCg = new Map(use.map(([sym, x]) => [x.cg, { sym, ...x }]));
  const L = list.map((r) => byCg.has(r.id) ? { ...r, circ: byCg.get(r.id).v } : r);
  const own = {};
  for (const [sym, x] of use) {
    const d = days[sym] || {}, o = {};
    for (let k = today - WINDOW; k < today; k++) o[k] = d[iso(k * DAY)].v;
    const y = d[iso((today - 365) * DAY)];
    if (y && y.ok === true && +y.v > 0) o[today - 365] = y.v;
    own[x.cg] = o;
  }
  return { list: L, own, chain: { v: 1, syms: use.map(([s]) => s), at: new Date(Math.min(...use.map(([, x]) => x.at))).toISOString() } };
}
function privateFile(g, state, nowMs = Date.now(), on = STABLES_CHAIN, used = []) {
  const today = Math.floor(nowMs / DAY), coins = {};
  for (const [s, x] of Object.entries(g)) coins[s] = { st: x.st, pct: x.pct, at: x.at, v: x.v, band: x.band, on: !!x.on, cover: cover((state.days || {})[s], today), used: used.includes(s) };
  return { v: 2, on: !!on, window: WINDOW, coins, src: "cg", fetchedAt: nowMs, at: new Date(nowMs).toISOString() };
}
const logLine = (r) => "chain: read " + r.read + ", kept " + r.kept + ", waiting " + r.failed.length + " · calls " + r.calls;
async function chainRead({ stateFile, cfg = loadConfig(), fetchFn = fetch, sleep, now, nowMs = Date.now(), log = () => {
}, tronKey = process.env.TRONGRID_API_KEY || "", deadline = CHAIN_DEADLINE, rows = null, only = null }) {
  let st = null;
  try {
    st = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  } catch (_) {
    st = null;
  }
  st = syncSig(st, cfg, log);
  const D = door({ fetchFn, sleep, now, log, deadline });
  const r = await readAll({ cfg, state: st, D, nowMs, log, tronKey, only });
  const state = keepDays(r.state, cfg, nowMs, rows);
  try {
    fs.writeFileSync(stateFile, JSON.stringify(state));
  } catch (e) {
    log("chain: the state could not be written");
  }
  log(logLine(r));
  return { state, r, cfg, nowMs };
}
function chainFinish({ list, read, on = STABLES_CHAIN, coins = CHAIN_COINS }) {
  const { state, cfg, nowMs } = read, enabled = enabledOf(on, coins);
  const g = guard({ cfg, state, list, nowMs, enabled });
  const mixed = enabled.length ? mix({ list, g, state, nowMs }) : null;
  return { state, g, file: privateFile(g, state, nowMs, on, mixed ? mixed.chain.syms : []), mixed, calls: read.r.calls };
}
async function chainStep({ list, on = STABLES_CHAIN, coins = CHAIN_COINS, ...o }) {
  return chainFinish({ list, read: await chainRead({ rows: list, ...o }), on, coins });
}
function chainJob(o) {
  let p = null;
  const cfg = o.cfg || loadConfig();
  const need = (nowMs) => {
    let st = null;
    try {
      st = JSON.parse(fs.readFileSync(o.stateFile, "utf8"));
    } catch (_) {
    }
    return morningNeed(syncSig(st, cfg), cfg, nowMs);
  };
  const pre = (nowMs = Date.now(), { rows = null, all = true } = {}) => p = p || chainRead({ ...o, cfg, nowMs, rows, only: all ? null : need(nowMs) });
  return { need, pre, step: async (list, nowMs = Date.now()) => chainFinish({ list, read: await pre(nowMs, { rows: list }), on: o.on === void 0 ? STABLES_CHAIN : o.on, coins: o.coins || CHAIN_COINS }) };
}
export {
  ALLOWED,
  BACKOFF,
  BEHIND_TRIES,
  BEHIND_WAIT,
  CHAIN_COINS,
  CHAIN_DEADLINE,
  DAYS_KEPT,
  DRIFT,
  END_MS,
  FRESH_MS,
  HOSTS,
  MAX_AGE,
  PAUSE_MS,
  RETRY_AFTER_MAX,
  STABLES_CHAIN,
  TIMEOUT,
  TRON_BACKUP,
  WINDOW,
  b58,
  bandOf,
  callOk,
  cgSupply,
  chainFinish,
  chainJob,
  chainRead,
  chainStep,
  coinReading,
  cover,
  door,
  emptyState,
  enabledOf,
  guard,
  keepDays,
  lacksDay,
  loadConfig,
  logLine,
  mix,
  morningNeed,
  morningOpen,
  privateFile,
  raWait,
  readAll,
  readPart,
  rpcLimited,
  sigOf,
  syncSig
};
