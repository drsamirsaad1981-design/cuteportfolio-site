// tools/fng-own.mjs — 😨 the Cute Fear & Greed Index: how it is computed, and the
// daily BTC funding history and BTC closes it is computed from. This file is the public reference for the method.
//
//   node tools/fng-own.mjs <out> daily      the price job, every run: extends the kept histories by the newest finished
//                                           days and writes the index (nothing when the histories are missing)
//   node tools/fng-own.mjs <out> backfill   by hand, once — and once more after a venue is dropped
//                                           (VENUES_DROPPED): builds both histories from the sources' own archives,
//                                           checks them, and writes them; exits 1 when it wrote nothing
//   node tools/fng-own.mjs <out> fixclose [<YYYY-MM-DD> <price> [force]]
//                                           by hand: sets ONE kept close — a wrong one, or the next day held
//                                           back — and records the repair (`fixes`); exits 1 when refused
//
// Credits
//   Data: daily BTC prices from Bitview (bitview.space), CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). The index
//   is our own calculation from these prices; it is not made or endorsed by Bitview.
//   Bitview: https://bitview.space
//   We keep our own daily copy of Bitview's prices (m/fngclose.json), so the index stays stable if Bitview later revises a
//   past day: a revision is logged, and values already kept and published are not rewritten.
//   BTC funding: Hyperliquid's public API. (The code can also read Bitget and Gate; VENUES_DROPPED, below, leaves both out.)
//
// ── What the index is ──────────────────────────────────────────────────────────────────────────────────────────────────
// A daily reading from 0 (extreme fear) to 100 (extreme greed), on the UTC daily close. Three inputs, each turned into
// "higher than N% of the last 730 days" (a percentile rank; ties count half; at least 180 earlier days, else no rank), and
// oriented so that 100 = greed:
//   volDown   0.40   BTC 30-day DOWNSIDE volatility: the root mean square of the falling days' log returns (a rising day
//                    counts as 0), annualised — high = fear, so its score is 100 − rank
//   momentum  0.40   the BTC close against its 30- and 90-day averages: the mean of the two gaps, in % — above = greed
//   funding   0.20   BTC perpetual funding, the mean of the last 7 days (at least 5 present), % per 8 h — high = greed
// The index = the weighted mean of the three scores (all three must be there). The weights were chosen by reasoning
// (December 2026) — never fitted to anyone else's index. It describes the market's recent past; it is not a forecast.
//
// ── Its value and zones ────────────────────────────────────────────────────────────────────────────────────────────────
//   The value SHOWN is the whole number (Math.round of the computed mean); the zone is read from that whole number:
//   0–24 Extreme Fear · 25–44 Fear · 45–55 Neutral · 56–75 Greed · 76–100 Extreme Greed (ZONES; the file carries a key —
//   the words belong to the texts). The computed value is kept beside it (`raw`, two decimals).
//
// ── Sources (nothing here has a time limit on keeping it, so both histories are kept for good) ─────────────────────────
//   closes    Bitview's daily BTC price (/api/series/price/day1: day index 0 = 1 Jan 2009; a day's reading = that UTC
//             day's close), read in ONE place (readCloses) so the source can be swapped. Only FINISHED days are kept: day
//             D − 1 is taken only once Bitview's answer already holds day D (the day still moving), and its close + 30 min
//             has passed. Extending a kept history, a new close that is not plausible against the day before (≤ 0, or a move
//             over 25% in a day — MAX_DAY_MOVE) is HELD: not kept, no index day, said in the log — until the source
//             corrects it, it is RELEASED (the same value for 24 h and a plausible next day: a real move), or it is set by
//             hand (`fixclose`). The first history (the backfill's archive) is never held: past crashes are real days.
//             A day once kept is never rewritten by the source — when Bitview later gives a different number for one of the last 30 kept days, the revision is recorded in the file (`revisions`: day, kept, new,
//             the day it was seen) and the kept number stays. A day Bitview has not given yet is waited for: the
//             history never has a hole, and when Bitview is silent or late the index is NOT computed for the missing
//             days — it ends on the last kept day, no other source stands in, and the maintainer is warned when it falls
//             behind.
//   funding   Hyperliquid's own public API (paid every hour) — the ONLY venue in use. The code can read Bitget and Gate too
//             (every 8 h): what is said below of "venues" holds for whichever VENUES_DROPPED leaves in. Any
//             venue named in VENUES_DROPPED is never asked, and no kept day may hold its rates (below).
//             Each payment's time is snapped to the whole hour (a stamp can be a few ms past it), its rate scaled to 8 h (rate × 8 ÷ period) and given to the UTC day it CLOSES (the 00:00 payment is the day
//             before's last). A venue's day = the plain mean of its payments; the day's funding = the plain mean of the
//             venues that paid that day (no free open-interest history exists, so no weighting). Each venue's period is
//             CHECKED on its own payments (the typical gap between them): a venue whose period is not the expected one is
//             refused for that run, never mis-scaled.
//             History: Hyperliquid's goes back to May 2023, so every kept day is Hyperliquid's (each day records who
//             answered — `k` below). A second venue would reach back less far: Bitget's archive ~90 days, Gate's ~360.
//
// ── The funding history (m/fundhist.json) ─────────────────────────────────────────────────────────────────────────────
//   { v, start, unit, p: [value a day from `start`], k: [the venues that answered that day: 'H' Hyperliquid · 'B' Bitget ·
//     'G' Gate; '' = no venue answered — the day CARRIES the day before's value] }
//   · The BACKFILL (by hand, once): Hyperliquid's whole history (May 2023 on), and that of any other venue in use. Written only when
//     Hyperliquid answered every page to the newest finished day, the history is at least 737 days (730 ranks + 7 for the
//     average) and at most 2% of its days are carried. A history already kept is MERGED (a day keeps whichever version
//     more venues answered), never overwritten.
//   · A DROPPED venue (VENUES_DROPPED): a kept day is one number — the mean of its venues — so a venue cannot be taken out of
//     it afterwards. The days whose code names a dropped venue must be rebuilt: until then the daily step writes nothing.
//     The backfill does it: those days are replaced by the remaining venues' own archives (all of them must answer in full,
//     or nothing is written), the other days stay, and the rebuild is counted (`nFixes`) so that it wins over any older copy.
//     A day older than a remaining venue's archive keeps only the venues whose archives still reach it.
//   · The daily step: once a UTC day, 30 min after the close (SETTLE_MS), the days since the last one kept. Here a venue's
//     day counts only when it is whole (Hyperliquid ≥ 22 of 24 payments, an 8-hour venue all 3).
//   · 🔁 429 "too many requests" is waited out, never skipped: 1 · 2 · 4 · 8 · 16 · 30 s, or the server's Retry-After (at
//     most 60 s), up to 7 tries; any other failure 3 tries; a refusal (400 / 401 / 403 / 404 / 451) is final at once. An
//     answer that is not the venue's normal shape (an error object, not a list) is a failure, never "no more data".
//   · ⏱ A time budget for the whole step (2 min daily, 10 min for the backfill): out of time → nothing is written.
//   · 📌 A day no venue answered keeps the last good day's value and is MARKED (k = '') — never a gap, never silent. A carried
//     day of the last 30 is asked again at most once an hour; a day fewer venues answered than the week before is asked
//     again once. A better answer replaces it. (When they were asked lives in the job's own state, m/fundstate.json —
//     never in the kept file, so a retry does not rewrite it.)
//   · 🔔 The run of carried days up to the newest one is counted; past 3 days in a row (ALERT_AFTER) the index file says
//     so (`carried.alert`) and the maintainer is told; also when there are 2 or more missing days (finished days with no
//     index day — Bitview silent, a close held back, or the step failing).
//
// ── The closes history (m/fngclose.json) ──────────────────────────────────────────────────────────────────────────────
//   { v, start, src, p: [one close a day from `start`, no hole], revisions?: [[day, kept, new, seen]], fixes?: [[day, from,
//   to, done]], nFixes?, held?: { day, value, since }, released?: [[day, value, done]], nReleased? } — the lists keep the last
//   200, the counters count them all — from 1 Jan 2020 (the ranks of the first
//   index day need ~2.5 years of closes before it).
//   Which kept copy counts, when there are two: the whole one with more repairs — even up to 3 days shorter, the daily step
//   adds those days again —, else the longer; an index file only with a newer day (tools/fng-shape.mjs → storeBetter,
//   notBehind). A kept copy is never replaced by one behind it.
//
// ── The index file (m/fngown.json) ────────────────────────────────────────────────────────────────────────────────────
//   { v, method, weights, window, rankMin, day, value (whole number), raw (two decimals), zone ('xfear' | 'fear' |
//     'neutral' | 'greed' | 'xgreed'), parts: { volDown, momentum, funding } (the three scores), carried: { run, alertAfter,
//     alert, days }, funding: { day, venues, used }, closes: { day, src, held (a day held back, or null), released (how many
//     held closes were released), releasedDay (the last one) },
//     hist: { start, n, v: [whole numbers], z: [zone index 0–4], raw: [], volDown: [], momentum: [], funding: [] } }
//   No clock in it: an unchanged day writes the same bytes.
//
// LOGS: counts and statuses only.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isHist, validHist, validCloses, shapeOk, fixesOf, releasedOf } from './fng-shape.mjs';
export { validHist, validCloses, shapeOk };

export const DAY = 864e5, HOUR = 3600e3;
export const WINDOW = 730;            // the percentile ranks look back 730 days
export const RANK_MIN = 180;          // fewer earlier values than this → no rank that day
export const WEIGHTS = Object.freeze({ volDown: 0.40, momentum: 0.40, funding: 0.20 });
export const METHOD = 'btc+funding · dir · 730';
export const ALERT_AFTER = 3;         // more carried days in a row than this → the maintainer is told
export const SETTLE_MS = 30 * 60e3;   // a UTC day's funding is read 30 min after its close (every venue has paid by then)
export const REFILL_DAYS = 30;        // carried / thin days this recent are asked again…
export const RETRY_MS = HOUR;         // …a carried one at most once an hour
export const BACKFILL_FROM = '2023-01-01';   // before Hyperliquid's first BTC funding (May 2023): its whole history
export const BACKFILL_MIN = WINDOW + 7;      // days the backfill must reach, or nothing is written
export const BACKFILL_MAX_CARRIED = 0.02;    // a backfill with more carried days than this share is refused
export const BUDGET_MS = 120e3, BACKFILL_BUDGET_MS = 600e3;   // the whole step's time budget: daily · backfill
export const VENUE_CODE = Object.freeze({ Hyperliquid: 'H', Bitget: 'B', Gate: 'G' });
// ⚙️ THE venues setting: the venues left out of the funding, by name — [] = all three; ['Gate', 'Bitget'] = Hyperliquid alone.
// After naming a venue here, run the backfill once: it rebuilds the kept days that hold the dropped venue's rates (until
// then the daily step writes nothing).
export const VENUES_DROPPED = Object.freeze(['Gate', 'Bitget']);
let droppedNow = VENUES_DROPPED;
export const setDropped = a => { const old = droppedNow; droppedNow = a; return old; };   // (the tests try both)
const isDropped = venue => droppedNow.includes(venue);
// does a day's code name a dropped venue? · how many kept days do
const tainted = code => droppedNow.some(v => String(code || '').includes(VENUE_CODE[v]));
export const droppedDays = f => (isHist(f) ? f.k.filter(tainted).length : 0);
export const VENUE_HOURS = Object.freeze({ Hyperliquid: 1, Bitget: 8, Gate: 8 });   // the expected payment period
// the zones on the ROUNDED value: [highest whole number, key]
export const ZONES = Object.freeze([[24, 'xfear'], [44, 'fear'], [55, 'neutral'], [75, 'greed'], [100, 'xgreed']]);
export const shown = v => v == null || !isFinite(v) ? null : Math.round(v);   // the whole number shown
export const zoneIx = v => { const r = shown(v); return r == null ? -1 : ZONES.findIndex(([hi]) => r <= hi); };
export const zoneOf = v => { const i = zoneIx(v); return i >= 0 ? ZONES[i][1] : null; };

export const iso = d => new Date(d * DAY).toISOString().slice(0, 10);
export const dayNum = s => Math.floor(Date.parse(String(s).slice(0, 10) + 'T00:00:00Z') / DAY);
const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const r1 = v => Math.round(v * 10) / 10, r2 = v => Math.round(v * 100) / 100, r8 = v => +(+v).toPrecision(8);
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } };

// ═══ the maths ═══════════════════════════════════════════════════
// values of `s` on the `n` days ending with `d` — null when any is missing
function last(s, d, n) { const a = []; for (let i = d - n + 1; i <= d; i++) { if (s[i] == null) return null; a.push(s[i]); } return a; }
// 30-day DOWNSIDE volatility, annualised, in %: the root mean square of the falling days' log returns (rises count as 0)
export function downsideVol(close, d, n = 30) {
  const c = last(close, d, n + 1); if (!c) return null;
  let s = 0; for (let i = 1; i < c.length; i++) { const r = Math.log(c[i] / c[i - 1]); if (r < 0) s += r * r; }
  return Math.sqrt(s / n) * Math.sqrt(365) * 100;
}
// the close against its 30- and 90-day averages: the mean of the two gaps, in %
export function momentum(close, d) {
  const a30 = last(close, d, 30), a90 = last(close, d, 90); if (!a30 || !a90) return null;
  return ((close[d] / mean(a30) - 1) + (close[d] / mean(a90) - 1)) / 2 * 100;
}
// the mean of the last 7 days that have a value (at least 5 of them)
export function avg7(s, d) { const a = []; for (let i = d - 6; i <= d; i++) if (s[i] != null) a.push(s[i]); return a.length >= 5 ? mean(a) : null; }
// "higher than N% of the last n days": the share of the earlier values (d − n … d − 1) below today's, ties counted half
export function pctRank(s, d, n = WINDOW, min = RANK_MIN) {
  const x = s[d]; if (x == null) return null;
  let below = 0, tie = 0, k = 0;
  for (let i = d - n; i < d; i++) { const v = s[i]; if (v == null) continue; k++; if (v < x) below++; else if (v === x) tie++; }
  return k >= min ? (below + tie / 2) / k * 100 : null;
}
// the three inputs: key → { raw: fn(inputs, day), greedHigh: true when a high raw value means greed }
export const COMPONENTS = {
  volDown:  { raw: (I, d) => downsideVol(I.close, d), greedHigh: false },
  momentum: { raw: (I, d) => momentum(I.close, d), greedHigh: true },
  funding:  { raw: (I, d) => avg7(I.funding, d), greedHigh: true },
};
// every input's raw series (from `from − win` on) and its 0–100 greed score on each day `from … to`
export function scores(I, from, to, win = WINDOW) {
  const out = {};
  for (const [k, c] of Object.entries(COMPONENTS)) {
    const raw = {}; for (let d = from - win; d <= to; d++) { const v = c.raw(I, d); if (v != null && isFinite(v)) raw[d] = v; }
    const sc = {}; for (let d = from; d <= to; d++) { const p = pctRank(raw, d, win); if (p != null) sc[d] = c.greedHigh ? p : 100 - p; }
    out[k] = { raw, score: sc };
  }
  return out;
}
// the index on day d: the weighted mean of the scores present; null unless every weighted input is there (3 here)
export function indexOn(S, w, d) {
  const need = Math.min(3, Object.values(w).filter(x => x > 0).length);
  let s = 0, ws = 0, n = 0;
  for (const [k, wk] of Object.entries(w)) { if (!wk) continue; const v = S[k] && S[k].score[d]; if (v == null) continue; s += wk * v; ws += wk; n++; }
  return n >= need && ws > 0 ? s / ws : null;
}

// ═══ funding: payments → days ═══════════════════════════════════════════════════════════════════════════════════════════
export const snapHour = t => Math.round(t / HOUR) * HOUR;
export const payDay = t => Math.floor((snapHour(t) - 1) / DAY);   // the UTC day a payment CLOSES
// events [{ t: ms, r: rate per period, h: period in hours }] → { day: mean 8-hour-equivalent rate in % } (+ counts in `n`)
export function fundingDaily(events, counts = null) {
  const sum = {}, n = {};
  for (const e of events || []) {
    if (!(e.t > 0) || !isFinite(e.r) || !(e.h > 0)) continue;
    const d = payDay(e.t), v = e.r * (8 / e.h) * 100;
    sum[d] = (sum[d] || 0) + v; n[d] = (n[d] || 0) + 1;
  }
  if (counts) Object.assign(counts, n);
  return Object.fromEntries(Object.keys(sum).map(d => [d, sum[d] / n[d]]));
}
// several venues' daily series → their plain mean per day
export function meanOf(series) {
  const out = {}, days = new Set(series.flatMap(s => Object.keys(s)));
  for (const d of days) { const v = series.map(s => s[d]).filter(x => x != null && isFinite(x)); if (v.length) out[d] = v.reduce((a, b) => a + b, 0) / v.length; }
  return out;
}
// the typical gap between a venue's payments, in hours (the median of the gaps between consecutive snapped times) — null
// with too few payments to tell
export function periodOf(events) {
  const t = [...new Set((events || []).map(e => snapHour(e.t)))].sort((a, b) => a - b), g = [];
  for (let i = 1; i < t.length; i++) g.push(t[i] - t[i - 1]);
  if (g.length < 3) return null;
  g.sort((a, b) => a - b); return g[Math.floor(g.length / 2)] / HOUR;
}

// ═══ fetching, with the 429 rule and the time budget ═══════════════════════════════════════════════════════════════════
let sleep = ms => new Promise(r => setTimeout(r, ms));
export const setSleep = f => { const old = sleep; sleep = f; return old; };   // (the tests run the waits instantly)
export const BACKOFF_429 = Object.freeze([1e3, 2e3, 4e3, 8e3, 16e3, 30e3]), RETRY_AFTER_MAX = 60e3, OTHER_WAIT = Object.freeze([2e3, 8e3, 15e3]);
export const REFUSED = Object.freeze([400, 401, 403, 404, 451]);
export class OutOfTime extends Error { constructor() { super('out of time'); this.outOfTime = true; } }
// budget: { clock: () => ms, deadline: ms } — a request or a wait that would pass the deadline stops the whole step
const within = (budget, ms = 0) => { if (budget && budget.clock() + ms > budget.deadline) throw new OutOfTime(); };
// one JSON answer, or null. stats (per tag): asks · n429 (429 answers seen) · recovered (a 429, then an answer) · failed
export async function getJson(fetchFn, url, opt = {}, stats = {}, tag = 'x', budget = null) {
  const st = stats[tag] || (stats[tag] = { asks: 0, n429: 0, recovered: 0, failed: 0 }); st.asks++;
  let saw429 = false, other = 0;
  for (let i = 0; i < 1 + BACKOFF_429.length; i++) {
    within(budget);
    let r = null;
    try { r = await fetchFn(url, { ...opt, signal: AbortSignal.timeout(25e3) }); } catch (_) {}
    if (r && r.ok) { try { const j = await r.json(); if (saw429) st.recovered++; return j; } catch (_) { st.failed++; return null; } }
    if (r && REFUSED.includes(r.status)) { st.failed++; return null; }
    if (r && r.status === 429) {
      st.n429++; saw429 = true;
      if (i >= BACKOFF_429.length) break;   // the 7th 429: given up
      const ra = r.headers && typeof r.headers.get === 'function' ? +r.headers.get('retry-after') : 0, w = ra > 0 ? Math.min(ra * 1e3, RETRY_AFTER_MAX) : BACKOFF_429[i];
      within(budget, w); await sleep(w); continue;
    }
    if (other >= OTHER_WAIT.length - 1) break;   // network error, timeout, 5xx: 3 tries in all
    within(budget, OTHER_WAIT[other]); await sleep(OTHER_WAIT[other++]);
  }
  st.failed++; return null;
}

const HL = process.env.HL_INFO || 'https://api.hyperliquid.xyz/info';
const BG = process.env.BG_API || 'https://api.bitget.com/api/v2/mix/market';
const GT = process.env.GATE_API || 'https://api.gateio.ws/api/v4/futures/usdt';
const HL_PAGES = 400;   // 500 hours a page: ~22 years — the loop ends by reaching now, never by this (reaching it = a failure)
const uniq = ev => { const m = new Map(); for (const e of ev) m.set(snapHour(e.t), e); return [...m.values()].sort((a, b) => a.t - b.t); };
// each venue's payments from startMs on → { ev: { venue: [{ t, r, h }] }, ok: { venue: true when every page it was asked for
// answered in its normal shape and its period is the expected one }, last: { venue: its newest payment's time } }.
// A venue that is not ok is not used for that run (its last day could be half a day, or mis-scaled).
export async function fetchVenues(fetchFn, startMs, nowMs, stats = {}, budget = null) {
  const ev = {}, ok = {};
  { const a0 = []; let good = true, t = startMs, i = 0;   // Hyperliquid: hourly payments, up to 500 a call, forward from startTime
    for (; i < HL_PAGES; i++) {
      const a = await getJson(fetchFn, HL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'fundingHistory', coin: 'BTC', startTime: t }) }, stats, 'hyperliquid', budget);
      if (!Array.isArray(a)) { good = false; break; }   // (no answer, or an error object: never "the end")
      if (!a.length) break;                               // the end of its history
      for (const x of a) a0.push({ t: +x.time, r: +x.fundingRate, h: 1 });
      const newest = Math.max(...a.map(x => +x.time)); if (!(newest > t)) break; t = newest + 1;
      if (t >= nowMs - HOUR) break;                       // reached the newest payment there can be
      within(budget, 300); await sleep(300);              // its info endpoint is weight-limited per minute
    }
    if (i >= HL_PAGES) good = false;
    ev.Hyperliquid = uniq(a0); ok.Hyperliquid = good; }
  if (!isDropped('Bitget')) { const a0 = []; let good = true;   // Bitget (v2): pages of 100, newest first, 8-hour payments
    for (let p = 1; p <= 60; p++) {
      const j = await getJson(fetchFn, `${BG}/history-fund-rate?symbol=BTCUSDT&productType=usdt-futures&pageSize=100&pageNo=${p}`, {}, stats, 'bitget', budget);
      if (!j || !Array.isArray(j.data) || (j.code != null && String(j.code) !== '00000')) { good = false; break; }
      const a = j.data; if (!a.length) break;
      for (const x of a) a0.push({ t: +x.fundingTime, r: +x.fundingRate, h: 8 });
      if (Math.min(...a.map(x => +x.fundingTime)) < startMs) break;
    }
    ev.Bitget = uniq(a0); ok.Bitget = good; }
  if (!isDropped('Gate')) { const a0 = []; let good = true, to = Math.floor(nowMs / 1e3);   // Gate: by time window, up to 1000 a call, 8-hour payments
    for (let i = 0; i < 12 && to * 1e3 > startMs; i++) {
      const j = await getJson(fetchFn, `${GT}/funding_rate?contract=BTC_USDT&limit=1000&to=${to}`, { headers: { accept: 'application/json' } }, stats, 'gate', budget);
      if (!Array.isArray(j)) { good = false; break; }
      if (!j.length) break;
      for (const x of j) a0.push({ t: +x.t * 1e3, r: +x.r, h: 8 });
      const oldest = Math.min(...j.map(x => +x.t)); if (oldest >= to) break; to = oldest - 1;
    }
    ev.Gate = uniq(a0); ok.Gate = good; }
  // each venue's period, checked on its own payments: not the expected one → refused (never mis-scaled)
  const period = {};
  for (const k of Object.keys(ev)) { period[k] = periodOf(ev[k]); if (ok[k] && period[k] != null && Math.abs(period[k] - VENUE_HOURS[k]) > 0.01) ok[k] = false; }
  const last = Object.fromEntries(Object.entries(ev).map(([k, e]) => [k, e.length ? e[e.length - 1].t : null]));
  return { ev, ok, last, period };
}

// ═══ the funding history file ══════════════════════════════════════════════════════════════════════════════════════════
export const UNIT = '% per 8 h — a venue\'s day is the mean of its payments; the day is the plain mean of the venues that paid';
// the file → { day: value } and its first / last day
export function histSeries(f) { const d0 = dayNum(f.start), s = {}; f.p.forEach((v, i) => { s[d0 + i] = v; }); return { s, first: d0, last: d0 + f.p.length - 1 }; }
// how many carried days end the file (0 when the newest day was answered)
export function carriedRun(f) { let n = 0; for (let i = f.k.length - 1; i >= 0 && f.k[i] === ''; i--) n++; return n; }
// the carried days among the last `n` (ISO dates)
export function carriedDays(f, n = REFILL_DAYS) { const d0 = dayNum(f.start), out = []; for (let i = Math.max(0, f.k.length - n); i < f.k.length; i++) if (f.k[i] === '') out.push(iso(d0 + i)); return out; }
// the newest day whose funding can be final at `nowMs` (its close + SETTLE_MS has passed)
export const lastFinal = nowMs => Math.floor((nowMs - SETTLE_MS) / DAY) - 1;
const WHOLE = { H: 22, B: 3, G: 3 };   // payments a venue's day needs to count on the daily path
// the venues' payments → per day { m: value, code: the venues in it } (only venues that answered in full; `whole`: only
// a venue's whole days)
function venueDays(V, whole = false) {
  const per = [];
  for (const [k, e] of Object.entries(V.ev)) {
    if (!V.ok[k] || isDropped(k)) continue;
    const n = {}, s = fundingDaily(e, n), c = VENUE_CODE[k];
    if (whole) for (const d of Object.keys(s)) if (n[d] < WHOLE[c]) delete s[d];
    if (Object.keys(s).length) per.push([c, s]);
  }
  const m = meanOf(per.map(x => x[1])), code = {};
  for (const d of Object.keys(m)) code[d] = per.filter(([, s]) => s[d] != null && isFinite(s[d])).map(([c]) => c).sort((a, b) => 'HBG'.indexOf(a) - 'HBG'.indexOf(b)).join('');
  return { m, code };
}
// two histories → one: each day keeps the version more venues answered (the newer on a tie); a day only one has is kept;
// a gap left between them carries the day before (marked). A day of the older one that holds a dropped venue's rates is not
// kept: the newer one's stands in, and the rebuild is counted (nFixes).
export function mergeHist(older, newer) {
  if (!isHist(older)) return newer;
  const A = histSeries(older), B = histSeries(newer), first = Math.min(A.first, B.first), lastD = Math.max(A.last, B.last), p = [], k = [];
  for (let d = first; d <= lastD; d++) {
    const ia = d - A.first, ib = d - B.first;
    const a = ia >= 0 && ia < older.p.length && typeof older.p[ia] === 'number' && isFinite(older.p[ia]) && !tainted(older.k[ia]) ? [older.p[ia], String(older.k[ia] || '')] : null;
    const b = ib >= 0 && ib < newer.p.length ? [newer.p[ib], newer.k[ib]] : null;
    const pick = !a ? b : !b ? a : a[1].length > b[1].length ? a : b;
    if (pick) { p.push(pick[0]); k.push(pick[1]); } else if (p.length) { p.push(p[p.length - 1]); k.push(''); }
  }
  const fixes = fixesOf(older) + (droppedDays(older) ? 1 : 0);
  return { ...newer, start: iso(lastD - p.length + 1), p, k, ...(fixes ? { nFixes: fixes } : {}) };   // (the first day kept: a dropped venue's day before the newer history's first is left out)
}
// the one-time backfill: { file } or { file: null, why }. prior = a readable older history, merged in.
export function backfillFrom(V, nowMs, prior = null) {
  const end = lastFinal(nowMs);
  if (!V.ok.Hyperliquid) return { file: null, why: 'Hyperliquid did not answer in full' };
  if (!(V.last.Hyperliquid > 0) || payDay(V.last.Hyperliquid) < end) return { file: null, why: 'Hyperliquid\'s history does not reach the newest day' };
  if (droppedDays(prior) && Object.keys(VENUE_CODE).some(k => !isDropped(k) && !V.ok[k])) return { file: null, why: 'a remaining venue did not answer in full (needed to rebuild the days of a dropped one)' };
  const { m, code } = venueDays(V), days = Object.keys(m).map(Number).filter(d => d <= end);
  if (!days.length) return { file: null, why: 'no funding day' };
  const first = Math.min(...days);
  if (end - first + 1 < BACKFILL_MIN) return { file: null, why: 'history too short' };
  const p = [], k = [];
  for (let d = first; d <= end; d++) {
    if (m[d] != null) { p.push(r8(m[d])); k.push(code[d]); } else { p.push(p[p.length - 1]); k.push(''); }   // (the first day has a value)
  }
  if (k.filter(x => x === '').length > BACKFILL_MAX_CARRIED * k.length) return { file: null, why: 'too many days without an answer' };
  return { file: mergeHist(prior, { v: 1, start: iso(first), unit: UNIT, p, k }) };
}
// the daily step on a kept file: which days to ask — new ones; recent carried ones (once an hour); recent "thin" ones (fewer
// venues than the most any of the 7 days before had) once. state = the job's own { tried, again: { day: 1 } }
export function daysToAsk(f, nowMs, state = {}) {
  const { first, last } = histSeries(f), end = lastFinal(nowMs), want = new Set(), thin = [];
  for (let d = last + 1; d <= end; d++) want.add(d);
  const retry = !(state.tried > 0) || nowMs - state.tried >= RETRY_MS, again = state.again || {};
  for (let i = Math.max(0, f.k.length - REFILL_DAYS); i < f.k.length; i++) {
    const d = first + i; if (d <= end - REFILL_DAYS) continue;
    if (f.k[i] === '') { if (retry) want.add(d); continue; }
    let most = 0; for (let j = Math.max(0, i - 7); j < i; j++) most = Math.max(most, f.k[j].length);
    if (f.k[i].length < most && !again[iso(d)]) { want.add(d); thin.push(d); }
  }
  return { want: [...want].sort((a, b) => a - b), thin };
}
// the answers laid into the file → the new file (a copy). A new day with no venue carries the day before's value (k = '');
// a kept day is replaced only by an answer at least as many venues gave.
export function applyDays(f, V, want) {
  const { first } = histSeries(f), out = { ...f, p: f.p.slice(), k: f.k.slice() }, { m, code } = venueDays(V, true);
  for (const d of want) {
    const i = d - first; if (i < 0) continue;
    if (m[d] != null) { if (i >= out.p.length || out.k[i] === '' || code[d].length >= out.k[i].length) { out.p[i] = r8(m[d]); out.k[i] = code[d]; } }
    else if (i >= out.p.length) { out.p[i] = out.p[i - 1]; out.k[i] = ''; }
  }
  return out;
}
// the whole funding step: old file (or null) → { file, changed, asked, state, why?, backfill? }
export async function updateFunding(old, nowMs, { fetchFn = fetch, stats = {}, state = {}, budget = null } = {}) {
  if (!validHist(old)) {
    const V = await fetchVenues(fetchFn, Date.parse(BACKFILL_FROM + 'T00:00:00Z'), nowMs, stats, budget);
    const b = backfillFrom(V, nowMs, isHist(old) ? old : null);
    return b.file ? { file: b.file, changed: true, asked: true, backfill: true, state: {} } : { file: null, changed: false, asked: true, why: b.why, state };
  }
  const { want, thin } = daysToAsk(old, nowMs, state);
  if (!want.length) return { file: old, changed: false, asked: false, state };
  const V = await fetchVenues(fetchFn, want[0] * DAY, nowMs, stats, budget);
  const file = applyDays(old, V, want), st = { again: { ...(state.again || {}) } };
  for (const d of thin) st.again[iso(d)] = 1;
  const end = lastFinal(nowMs); for (const k of Object.keys(st.again)) if (dayNum(k) <= end - REFILL_DAYS) delete st.again[k];
  if (carriedDays(file).length) st.tried = nowMs;   // carried days left: asked again in an hour, not every half hour
  return { file, changed: JSON.stringify(file) !== JSON.stringify(old), asked: true, state: st };
}

// ═══ the index ════════════════════════════════════════════════════════════════════════════════════════════════════════
// ═══ the closes ═══════════════════════════════════════════════════════════════════════════════════════════════════════
const BV = process.env.BV_API || 'https://bitview.space';
export const BV0 = dayNum('2009-01-01');       // Bitview's day1 index 0
export const CLOSES_FROM = '2020-01-01';
export const CLOSE_SRC = 'Bitview (bitview.space), CC BY 4.0 — /api/series/price/day1';
export const MAX_DAY_MOVE = 0.25;          // a new close moving more than this from the day before is held
export const REVISIONS_DAYS = 30;          // kept days compared with the source's answer (revisions recorded)
const REVISIONS_KEEP = 200;
// Bitview's answer → Map(day → close) of the FINISHED days only: a day is taken only when the answer already holds a later
// day (the day still moving) AND its close + SETTLE_MS has passed (the second guard)
export function bvDays(j, nowMs) {
  if (!j || !Array.isArray(j.data)) return null;
  const d0 = BV0 + (+j.start || 0), all = new Map();
  j.data.forEach((v, i) => { const c = +(typeof v === 'number' ? v : Array.isArray(v) ? v[3] : v && (v.close ?? v.c)); if (v != null && isFinite(c)) all.set(d0 + i, c); });
  const newest = all.size ? Math.max(...all.keys()) : null, out = new Map();
  for (const [d, c] of all) if (d < newest && d <= lastFinal(nowMs)) out.set(d, c);
  return out;
}
export async function fetchBitview(fetchFn, fromDay, nowMs, stats = {}, budget = null) {
  return bvDays(await getJson(fetchFn, `${BV}/api/series/price/day1?start=${Math.max(0, fromDay - BV0)}`, { headers: { accept: 'application/json' } }, stats, 'bitview', budget), nowMs);
}
// a new close against the day before: plausible?
export const plausible = (v, prev) => v > 0 && isFinite(v) && (!(prev > 0) || Math.abs(v / prev - 1) <= MAX_DAY_MOVE);
// the kept closes + Bitview's days → { file, added, held: [iso day, value] | null, released: [iso day, value] | null,
// revised: the revisions new this run }. A kept day is never rewritten; new days are added only in order from the day after
// the last kept one (a missing day stops the adding — no hole).
//   guard (every path that extends a kept history — NEVER the first history: real crashes such as 12 Mar 2020's −37% are
//   true days): a new close that
//   is not plausible against the day before is HELD (`held` in the file: day, value, first seen). It is RELEASED by itself —
//   kept, and listed in `released` — when the source has given the SAME value for it for 24 h or more AND the next day is
//   plausible against it (a real move stays; a glitch is corrected by the source or set by hand with `fixclose`).
export function addCloses(old, got, seenDay = null, { guard = false, nowMs = Date.now() } = {}) {
  const res = { file: old, added: 0, held: null, released: null, revised: [] }; if (!got || !got.size) return res;
  let out;
  if (!validCloses(old)) {   // the first history: from its first day on
    const ds = [...got.keys()].filter(d => d >= dayNum(CLOSES_FROM)).sort((a, b) => a - b); if (!ds.length) { res.file = null; return res; }
    out = { v: 1, start: iso(ds[0]), src: CLOSE_SRC, p: [] };
  } else {
    out = { ...old, p: old.p.slice() };
    const d0 = dayNum(old.start), seen = new Set((old.revisions || []).map(r => r[0] + '|' + r[2])), rev = (old.revisions || []).slice();
    for (const [d, v] of got) {
      const i = d - d0; if (i < 0 || i >= old.p.length || i < old.p.length - REVISIONS_DAYS || Math.abs(v / old.p[i] - 1) <= 1e-9) continue;
      const r = [iso(d), old.p[i], v, seenDay ? iso(seenDay) : null]; if (seen.has(r[0] + '|' + r[2])) continue;
      seen.add(r[0] + '|' + r[2]); rev.push(r); res.revised.push(r);
    }
    if (res.revised.length) out.revisions = rev.slice(-REVISIONS_KEEP);
  }
  const d0 = dayNum(out.start), same = (a, b) => Math.abs(a / b - 1) <= 1e-9;
  for (let d = d0 + out.p.length; got.has(d); d++) {
    const v = got.get(d), prev = out.p.length ? out.p[out.p.length - 1] : null;
    if (!guard || plausible(v, prev)) { out.p.push(v); res.added++; continue; }
    const h = out.held;
    if (h && h.day === iso(d) && v > 0 && (h.value === v || same(h.value, v)) && nowMs - h.since >= DAY && got.has(d + 1) && plausible(got.get(d + 1), v)) {
      out.p.push(v); res.added++; res.released = [iso(d), v];
      out.released = (out.released || []).concat([[iso(d), v, seenDay != null ? iso(seenDay) : null]]).slice(-REVISIONS_KEEP);
      out.nReleased = releasedOf(old) + 1;   // (counts every release; the list keeps the last 200)
      delete out.held; continue;
    }
    if (!h || h.day !== iso(d) || !(h.value === v || same(h.value, v))) out.held = { day: iso(d), value: v, since: nowMs };
    res.held = [iso(d), v]; break;
  }
  if (out.held && dayNum(out.held.day) < d0 + out.p.length) delete out.held;   // (the held day was kept: corrected or released)
  if (!validCloses(old) && !out.p.length) { res.file = null; return res; }
  res.file = !validCloses(old) || JSON.stringify(out) !== JSON.stringify(old) ? out : old;
  return res;
}
// ✍️ a repair by hand: ONE kept day set to `value` — or the day right after the last kept one added (a day held back).
// Checked: a real calendar date, a finished day (≤ lastFinal), a plain decimal price, within MAX_DAY_MOVE of its kept
// neighbours unless `force`. Recorded in `fixes`. → { file } or { file: null, why }
export function fixClose(old, day, value, nowMs = Date.now(), force = false) {
  if (!validCloses(old)) return { file: null, why: 'no kept closes' };
  const ds = String(day || ''), vs = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ds) || !isFinite(dayNum(ds)) || iso(dayNum(ds)) !== ds) return { file: null, why: 'the day must be a real date, YYYY-MM-DD' };
  if (!/^\d+(\.\d+)?$/.test(vs) || !(+vs > 0)) return { file: null, why: 'the price must be a plain number above 0 (digits and one dot)' };
  const d = dayNum(ds), v = +vs, d0 = dayNum(old.start), i = d - d0;
  if (d > lastFinal(nowMs)) return { file: null, why: 'the day is not finished yet' };
  if (i < 0 || i > old.p.length) return { file: null, why: 'the day is neither kept nor the next one' };
  const prev = i > 0 ? old.p[i - 1] : null, next = i + 1 < old.p.length ? old.p[i + 1] : null;
  if (!force && (!plausible(v, prev) || (next > 0 && !plausible(next, v)))) return { file: null, why: 'the price is over 25% away from a kept neighbour (set force to accept it)' };
  const out = { ...old, p: old.p.slice() }, from = i < old.p.length ? old.p[i] : null;
  out.p[i] = v; out.fixes = (old.fixes || []).concat([[ds, from, v, iso(Math.floor(nowMs / DAY))]]).slice(-REVISIONS_KEEP);
  out.nFixes = fixesOf(old) + 1;   // (counts every repair; the list keeps the last 200)
  if (out.held && dayNum(out.held.day) <= d0 + out.p.length - 1) delete out.held;
  return { file: out };
}
// the inputs of a run started by hand (GitHub writes the event to GITHUB_EVENT_PATH) — read here so they never appear in a
// command line or a step's environment in the public log
export function dispatchInputs(env = process.env) {
  try { const e = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8')); return (e && e.inputs) || {}; } catch (_) { return {}; }
}
export function closesOf(f) {
  if (!validCloses(f)) return null;
  const d0 = dayNum(f.start), close = {}; f.p.forEach((v, i) => { close[d0 + i] = v; });
  const rel = Array.isArray(f.released) ? f.released : [];
  return { close, last: d0 + f.p.length - 1, src: f.src || null, held: f.held ? f.held.day : null, released: releasedOf(f), releasedDay: rel.length ? rel[rel.length - 1][0] : null };
}
// 🔌 THE closes input — the one function to change if the closes' source changes: <out>/m → the closes in the shape
// buildIndex takes ({ close: { UTC day: close }, last, src }), or null
export const readCloses = OUT => closesOf(readJson(path.join(OUT, 'fngclose.json')));
// closes + the funding file → the index file (or null when there is no day of it yet)
export function buildIndex(closes, fund) {
  if (!closes || !validHist(fund)) return null;
  const F = histSeries(fund), to = Math.min(closes.last, F.last), from = F.first;   // (no day before the funding starts can have an index)
  if (to < from) return null;
  const S = scores({ close: closes.close, funding: F.s }, from, to, WINDOW), days = [];
  for (let d = from; d <= to; d++) { const v = indexOn(S, WEIGHTS, d); if (v != null) days.push([d, v]); }
  if (!days.length) return null;
  const h0 = days[0][0], at = new Map(days), col = k => { const a = []; for (let d = h0; d <= to; d++) a.push(S[k].score[d] != null ? r1(S[k].score[d]) : null); return a; };
  const hv = [], hz = [], hr = []; for (let d = h0; d <= to; d++) { const x = at.has(d) ? at.get(d) : null; hv.push(shown(x)); hz.push(x == null ? null : zoneIx(x)); hr.push(x == null ? null : r1(x)); }
  const [dl, vl] = days[days.length - 1], run = carriedRun(fund);
  return {
    v: 1, method: METHOD, weights: { ...WEIGHTS }, window: WINDOW, rankMin: RANK_MIN,
    day: iso(dl), value: shown(vl), raw: r2(vl), zone: zoneOf(vl), parts: Object.fromEntries(Object.keys(WEIGHTS).map(k => [k, r1(S[k].score[dl])])),
    carried: { run, alertAfter: ALERT_AFTER, alert: run > ALERT_AFTER, days: carriedDays(fund) },
    funding: { day: iso(F.last), venues: fund.k[F.last - F.first], used: fund.k[dl - F.first] },
    closes: { day: iso(closes.last), src: closes.src, held: closes.held || null, released: closes.released || 0, releasedDay: closes.releasedDay || null },
    hist: { start: iso(h0), n: to - h0 + 1, v: hv, z: hz, raw: hr, volDown: col('volDown'), momentum: col('momentum'), funding: col('funding') },
  };
}

// ═══ the job step ═════════════════════════════════════════════════════════════════════════════════════════════════════
const log = (...a) => console.log('[funding]', ...a);
export async function main(dir, mode = 'daily', nowMs = Date.now(), { fetchFn = fetch, clock = () => Date.now(), budgetMs = null, ...opts } = {}) {
  const OUT = path.resolve(dir, 'm'), FH = path.join(OUT, 'fundhist.json'), FC = path.join(OUT, 'fngclose.json'), FI = path.join(OUT, 'fngown.json'), FS = path.join(OUT, 'fundstate.json');
  fs.mkdirSync(OUT, { recursive: true });
  const back = mode === 'backfill', oldH = readJson(FH), oldC = readJson(FC), st0 = readJson(FS) || {}, stats = {};
  if (mode === 'fixclose') {   // ✍️ one kept close set by hand; the next run's daily step writes the index from it
    try {
      const fx = fixClose(oldC, opts.day, opts.value, nowMs, opts.force === true || opts.force === 'true');
      if (!fx.file) { log('fixclose refused:', fx.why); return { index: false, fixed: false }; }
      fs.writeFileSync(FC, JSON.stringify(fx.file)); log('fixclose: one kept close set by hand (recorded in the file)'); return { index: false, fixed: true };
    } catch (e) { log('fixclose failed:', String(e && e.message).slice(0, 80)); return { index: false, fixed: false }; }
  }
  if (!back && !(validHist(oldH) && validCloses(oldC))) { log('no history yet — the one-time backfill has not been run'); return { index: false, missing: true }; }
  if (!back && droppedDays(oldH)) { log('the kept history still holds a dropped venue\'s days — run the backfill once to rebuild them; nothing written'); return { index: false, rebuild: true }; }
  const budget = { clock, deadline: clock() + (budgetMs || (back ? BACKFILL_BUDGET_MS : BUDGET_MS)) };
  let r, C;
  try {
    // funding: the backfill builds it (merging what is kept); the daily step extends it
    r = back ? await updateFunding(isHist(oldH) ? { ...oldH, v: 0 } : null, nowMs, { fetchFn, stats, state: {}, budget })
      : await updateFunding(oldH, nowMs, { fetchFn, stats, state: st0, budget });
    // closes: the backfill from CLOSES_FROM (or from the last 30 kept days); the daily step, once a new day can be final,
    // from the last 30 kept days (their revisions are recorded)
    const from = validCloses(oldC) ? dayNum(oldC.start) + oldC.p.length - REVISIONS_DAYS : dayNum(CLOSES_FROM);
    const got = closesOf(oldC) && closesOf(oldC).last >= lastFinal(nowMs) && !back ? null : await fetchBitview(fetchFn, from, nowMs, stats, budget);
    C = addCloses(validCloses(oldC) ? oldC : null, got, Math.floor(nowMs / DAY), { guard: validCloses(oldC), nowMs });   // (the hold: never for the FIRST history — the archive keeps real crashes)
  } catch (e) {
    if (e && e.outOfTime) { log('time budget used up — nothing written this run'); return { index: false, outOfTime: true }; }
    log('failed:', String(e && e.message).slice(0, 80)); return { index: false };
  }
  for (const [k, st] of Object.entries(stats)) log(`${k}: ${st.asks} asks · ${st.n429} × 429 · ${st.recovered} recovered · ${st.failed} failed`);
  if (C.revised.length) log('kept closes revised by the source since:', C.revised.length, '(recorded in the file; the kept values stay)');
  if (C.held) log('a new close is held back as implausible — no index day until the source corrects it, it is released after 24 h unchanged with a plausible next day, or it is set by hand (fixclose)');
  if (C.released) log('a held close was released: unchanged for 24 h and the next day plausible (listed in the file)');
  if (back) {   // the backfill writes only a whole, checked pair
    const cl = closesOf(C.file);
    if (!r.file) { log('backfill not written:', r.why); return { index: false }; }
    if (!cl || cl.last < lastFinal(nowMs) - 1) { log('backfill not written: the closes do not reach the newest finished day'); return { index: false }; }
  }
  if (r.why) log('history not written:', r.why);
  if (r.file && r.changed) { fs.writeFileSync(FH, JSON.stringify(r.file)); log(r.backfill ? 'history backfilled' : 'history updated'); }
  else if (r.file) log(r.asked ? 'history: no change' : 'history: nothing to ask');
  if (C.file && C.file !== oldC) { fs.writeFileSync(FC, JSON.stringify(C.file)); log('closes:', C.added, 'day(s) added'); }
  if (!back && JSON.stringify(r.state || {}) !== JSON.stringify(st0)) fs.writeFileSync(FS, JSON.stringify(r.state || {}));   // (the job's own state only — never pushed)
  if (!r.file) return { index: false };
  const run = carriedRun(r.file);
  // never silent: a carried newest day is said in the log; past ALERT_AFTER days, as a warning on the run's page too
  if (run > ALERT_AFTER) console.log('::warning::[funding] no venue has answered for more than ' + ALERT_AFTER + ' days in a row — the last good day is carried');
  else if (run) log('the newest day is carried (no venue answered)');
  const idx = buildIndex(readCloses(OUT), r.file);
  if (!idx) { log('nothing derived yet'); return { index: false }; }
  const text = JSON.stringify(idx), was = fs.existsSync(FI) ? fs.readFileSync(FI, 'utf8') : '';
  if (text !== was) { fs.writeFileSync(FI, text); log('derived file written'); } else log('derived file: no change');
  return { index: true, carriedRun: run };
}
// the command's exit code: a refused repair, or a backfill that wrote nothing, FAILS the run (1); the daily step never does
export const cliExit = (mode, r) => (mode === 'fixclose' && !(r && r.fixed)) || (mode === 'backfill' && !(r && r.index)) ? 1 : 0;
const cliFile = globalThis.process?.argv?.[1];   // (the file named on the command line, when there is one)
if (cliFile && import.meta.url === pathToFileURL(cliFile).href) {
  const [dir = 'out', mode = 'daily', day, value, force] = process.argv.slice(2), inp = dispatchInputs();
  if (!['daily', 'backfill', 'fixclose'].includes(mode)) { console.log('usage: node tools/fng-own.mjs <out> daily|backfill|fixclose [<YYYY-MM-DD> <price> [force]]'); process.exit(2); }
  const o = mode === 'fixclose' ? { day: day || inp.fixclose_day, value: value || inp.fixclose_value, force: force === 'force' || inp.fixclose_force === true || inp.fixclose_force === 'true' } : {};
  main(dir, mode, Date.now(), o).then(r => { const c = cliExit(mode, r); if (c) process.exit(c); }).catch(e => { log('FAILED:', String(e && e.message).slice(0, 120)); process.exit(1); });
}
