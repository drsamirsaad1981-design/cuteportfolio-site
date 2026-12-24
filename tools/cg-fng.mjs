const FNG_DAYS = 35;
const FNG_CHART = `/global/fear_and_greed_chart?days=${FNG_DAYS}`;
const FNG_KEEP_MS = 864e5;
const FNG_LAG = 2;
const FNG_REREAD_MS = 20 * 36e5;
const FNG_RETRY_MS = 36e5;
const DAY = 864e5;
const FNG_BANDS = [[30, "Extreme Fear"], [45, "Fear"], [55, "Neutral"], [70, "Greed"], [100, "Extreme Greed"]];
const seasonLabel = (v) => v >= 75 ? "Altcoin Season" : v <= 25 ? "Bitcoin Season" : v >= 50 ? "Leaning Altcoins" : "Leaning Bitcoin";
const fngLabel = (v) => {
  const r = Math.round(+v);
  for (const [hi, name] of FNG_BANDS) if (r <= hi) return name;
  return "Extreme Greed";
};
const cgWord = (s) => s ? String(s).trim().split(/[_\s]+/).filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(" ") : null;
const labelOf = (v) => fngLabel(v);
const wordDiffers = (v, word) => {
  const w = cgWord(word);
  return !!w && w !== fngLabel(v);
};
const ok = (v) => v != null && v !== "" && isFinite(+v) && +v >= 0 && +v <= 100;
function fngNow(g) {
  const f = g && g.data && g.data.fear_and_greed_index;
  if (!f || typeof f !== "object" || !ok(f.value)) return null;
  const v = Math.round(+f.value);
  return { value: v, label: labelOf(v), ...wordDiffers(v, f.sentiment) ? { wordDiffers: true } : {} };
}
function fngRows(j) {
  const a = j && Array.isArray(j.fear_and_greed) ? j.fear_and_greed : null;
  if (!a) return null;
  const by = new Map();
  for (const x of a) {
    const t = Array.isArray(x) ? +x[0] : x && +(x.timestamp ?? x.t);
    const v = Array.isArray(x) ? x[1] : x && x.value;
    const w = Array.isArray(x) ? x[2] : x && x.sentiment;
    if (!(t > 0) || !ok(v)) continue;
    const ms = t < 1e11 ? t * 1e3 : t;
    by.set(Math.floor(ms / DAY), [Math.floor(ms / DAY), Math.round(+v), labelOf(+v), wordDiffers(+v, w)]);
  }
  const rows = [...by.values()].sort((p, q) => p[0] - q[0]);
  return rows.length ? rows : null;
}
function fngRefDay(rows, now) {
  const last = rows[rows.length - 1];
  return now && now.value !== last[1] ? last[0] + 1 : last[0];
}
function fngPart(rows, now, chartAt, valueAt) {
  if (!rows || !rows.length || !(chartAt > 0)) return null;
  const ref = fngRefDay(rows, now);
  const at = (d) => {
    const r = rows.find((x) => x[0] === d);
    return r ? r[1] : null;
  };
  const last = rows[rows.length - 1];
  const value = now ? now.value : last[1], label = now ? now.label : fngLabel(last[1]);
  const vAt = now ? valueAt : Math.min(valueAt, last[0] * DAY);
  return { value, label, prev: at(ref - 1), week: at(ref - 7), month: at(ref - 30), day: new Date(ref * DAY).toISOString().slice(0, 10), src: "cg", at: new Date(vAt).toISOString(), fetchedAt: chartAt, hist: rows.slice(-FNG_DAYS).map((r) => [r[0], r[1]]) };
}
const fngAlive = (f, nowMs) => !!(f && f.src === "cg" && +f.fetchedAt > 0 && nowMs - f.fetchedAt < FNG_KEEP_MS && Array.isArray(f.hist) && f.hist.length);
function fngNeedRead(old, gNow, nowMs) {
  if (!fngAlive(old, nowMs)) return true;
  const age = nowMs - old.fetchedAt, newest = old.hist[old.hist.length - 1];
  if (age >= FNG_REREAD_MS) return true;
  if (age < FNG_RETRY_MS) return false;
  return newest[0] < Math.floor(nowMs / DAY) - FNG_LAG || !!(gNow && gNow.value !== newest[1]);
}
async function fngStep({ api, old = null, gNow = null, nowMs = Date.now(), log = () => {
} }) {
  const alive = fngAlive(old, nowMs);
  let rows = null, chartAt = 0, read = false, kept = false;
  if (fngNeedRead(old, gNow, nowMs) && api) {
    const j = await api.get(FNG_CHART);
    read = true;
    rows = fngRows(j);
    if (rows) chartAt = nowMs;
    else log("fng (CoinGecko): the chart did not answer");
  }
  if (!rows && alive) {
    rows = old.hist.map((r) => [r[0], r[1], fngLabel(r[1])]);
    chartAt = +old.fetchedAt;
    kept = true;
  }
  if (!rows) {
    log("fng (CoinGecko): no reading");
    return { fng: null, read, kept };
  }
  if (gNow && gNow.wordDiffers || rows.some((r) => r[3])) log("fng (CoinGecko): its own word differs from our band on some reading");
  const fng = fngPart(rows, gNow, chartAt, nowMs);
  if (fng) log("fng (CoinGecko):", read ? "chart read" : "chart kept", gNow ? "· value from /global" : "· value from the chart");
  return { fng, read, kept };
}
export {
  FNG_BANDS,
  FNG_CHART,
  FNG_DAYS,
  FNG_KEEP_MS,
  FNG_LAG,
  FNG_REREAD_MS,
  FNG_RETRY_MS,
  cgWord,
  fngAlive,
  fngLabel,
  fngNeedRead,
  fngNow,
  fngPart,
  fngRefDay,
  fngRows,
  fngStep,
  seasonLabel
};
