const VOL_SOURCES = { cg: { on: true }, binance: { on: false }, gate: { on: false }, bitget: { on: false }, hyperliquid: { on: true } };
const volOn = (k) => Object.prototype.hasOwnProperty.call(VOL_SOURCES, k) && VOL_SOURCES[k].on === true;
const VOL_START = "2023-05-12", VOL_FILE = "cg-vol.json";
const DAY = 864e5, num = (v) => {
  const x = typeof v === "string" && v.trim() ? +v : v;
  return typeof x === "number" && isFinite(x) && x > 0 ? x : 0;
};
const day0 = Date.parse(VOL_START + "T00:00:00Z") / DAY;
const days = (rows) => {
  const o = {};
  for (const [t, v] of rows) if (t % DAY === 0 && v > 0) o[t / DAY] = v;
  return o;
};
async function ask(fetchFn, url, body, { tries = 3, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (let i = 0; ; i++) {
    let r = null;
    try {
      r = await fetchFn(url, { ...body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}, signal: AbortSignal.timeout(15e3) });
    } catch (_) {
    }
    if (r && r.ok) return r.json();
    if (r && r.status !== 429 && r.status < 500) throw new Error("answered " + r.status);
    if (i + 1 >= tries) throw new Error(r ? "answered " + r.status : "no answer");
    await sleep(1e3 * 2 ** i);
  }
}
const READ = { async binance(a, b, get) {
  const out = {};
  for (let d = a; d <= b; d += 1e3) Object.assign(out, days((await get(`https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1d&startTime=${d * DAY}&endTime=${(Math.min(b, d + 999) + 1) * DAY - 1}&limit=1000`)).map((k) => [+k[0], num(k[7])])));
  return out;
}, async gate(a, b, get) {
  const out = {};
  for (let d = a; d <= b; d += 900) Object.assign(out, days((await get(`https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=BTC_USDT&interval=1d&from=${d * 86400}&to=${Math.min(b, d + 899) * 86400}`)).map((k) => [+k[0] * 1e3, num(k[1])])));
  return out;
}, async bitget(a, b, get) {
  const out = {};
  for (let e = b + 1; e > a; e -= 200) {
    const j = await get(`https://api.bitget.com/api/v2/spot/market/history-candles?symbol=BTCUSDT&granularity=1Dutc&endTime=${e * DAY}&limit=200`);
    if (!j || !Array.isArray(j.data)) throw new Error("another shape");
    Object.assign(out, days(j.data.map((k) => [+k[0], num(k[6])])));
  }
  return out;
}, async hyperliquid(a, b, get) {
  return days((await get("https://api.hyperliquid.xyz/info", { type: "candleSnapshot", req: { coin: "BTC", interval: "1d", startTime: a * DAY, endTime: (b + 1) * DAY - 1 } })).map((k) => [+k.t, num(k.v) * (num(k.o) + num(k.h) + num(k.l) + num(k.c)) / 4]));
} };
async function volStep({ cgVol, nowMs = Date.now(), fetchFn = fetch, log = () => {
}, sleep, budgetMs = 45e3 } = {}) {
  const last = Math.floor(nowMs / DAY) - 1, n = last - day0 + 1, s = {}, missing = [], late = [];
  const lay = (k, o) => {
    const v = Array.from({ length: n }, (_, i) => {
      const x = o[day0 + i];
      return x > 0 ? Math.round(x / 1e6) : null;
    }), have = v.filter((x) => x != null).length;
    if (have < 30 || v[n - 1] == null) {
      missing.push(k);
      if (have >= 30) late.push(k);
      log("btc volume:", k, have < 30 ? "too few days" : "the last day is not out yet");
    }
    if (have >= 30) s[k] = v;
  };
  if (volOn("cg")) {
    const o = {};
    for (const [d, v] of Object.entries(cgVol || {})) o[d - 1] = v;
    lay("cg", o);
  }
  let timer;
  const cap = new Promise((_, no) => {
    timer = setTimeout(() => no(new Error("too slow")), budgetMs);
  });
  cap.catch(() => {
  });
  await Promise.all(Object.keys(READ).filter(volOn).map(async (k) => {
    try {
      lay(k, await Promise.race([READ[k](day0, last, (u, b) => ask(fetchFn, u, b, { sleep })), cap]));
    } catch (e) {
      missing.push(k);
      log("btc volume:", k, String(e && e.message).slice(0, 60));
    }
  }));
  clearTimeout(timer);
  const file = Object.keys(s).length ? { v: 1, src: "cg", start: VOL_START, fetchedAt: nowMs, unit: "M USD", s: Object.fromEntries(Object.keys(VOL_SOURCES).filter((k) => s[k]).map((k) => [k, s[k]])) } : null;
  log("btc volume:", Object.keys(s).length, "sources ·", n, "days", missing.length ? "· waiting for " + missing.join(", ") : "");
  return { file, done: !!file && !missing.length, waiting: !!file && missing.join() === "cg" && late.includes("cg") };
}
function volForApp(text) {
  let j;
  try {
    j = JSON.parse(text);
  } catch (_) {
    return null;
  }
  if (!j || !j.s || typeof j.s !== "object") return null;
  j.s = Object.fromEntries(Object.entries(j.s).filter(([k, v]) => volOn(k) && Array.isArray(v)));
  return Object.keys(j.s).length ? JSON.stringify(j) : null;
}
export {
  READ,
  VOL_FILE,
  VOL_SOURCES,
  VOL_START,
  volForApp,
  volOn,
  volStep
};
