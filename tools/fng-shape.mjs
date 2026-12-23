// tools/fng-shape.mjs — the shape of the three kept files of the Cute Fear & Greed Index (tools/fng-own.mjs), in one
// place: checked before a file is kept, and before one copy replaces another. Pure: no import, no I/O.
const DATE = /^\d{4}-\d{2}-\d{2}$/;
// a real calendar day (2026-02-30 is not one)
export const realDay = s => typeof s === 'string' && DATE.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
// an index value: a whole number from 0 to 100
const idx = v => Number.isInteger(v) && v >= 0 && v <= 100;
// the funding history: { v: 1, start, p: [numbers], k: [venue codes] } of equal lengths
export const isHist = f => !!(f && DATE.test(f.start || '') && Array.isArray(f.p) && Array.isArray(f.k) && f.p.length === f.k.length && f.p.length > 0);
export const validHist = f => isHist(f) && f.v === 1 && f.p.every(x => typeof x === 'number' && isFinite(x)) && f.k.every(x => typeof x === 'string');
// the closes: { v: 1, start, p: [prices above 0] }
// (and a close held back, when there is one: { day, value, since })
export const heldOk = h => h == null || (typeof h === 'object' && DATE.test(h.day || '') && typeof h.value === 'number' && isFinite(h.value) && h.since > 0);
// (and the counters, when there are: non-negative whole numbers, never under the length of their list — the lists keep 200)
const countOk = (n, list) => n === undefined || (Number.isInteger(n) && n >= 0 && n >= (Array.isArray(list) ? list.length : 0));
export const validCloses = f => !!(f && f.v === 1 && DATE.test(f.start || '') && Array.isArray(f.p) && f.p.length > 0 && f.p.every(x => typeof x === 'number' && x > 0 && isFinite(x)) && heldOk(f.held)
  && countOk(f.nFixes, f.fixes) && countOk(f.nReleased, f.released));
// the file's shape by its name (an unknown name is never whole)
export function shapeOk(name, j) {
  if (!j || typeof j !== 'object' || Array.isArray(j)) return false;
  if (name === 'fundhist.json') return validHist(j);
  if (name === 'fngclose.json') return validCloses(j);
  // (`app`: the short copy the app is served — never a file to keep over the whole one)
  if (name === 'fngown.json') return j.v === 1 && !j.app && realDay(j.day) && idx(j.value) && !!j.hist && realDay(j.hist.start) && Array.isArray(j.hist.v) && j.hist.v.length > 0 && j.hist.v.every(x => x === null || idx(x));
  return false;
}
// how many repairs / releases a file has had: a counter that only grows (`nFixes` / `nReleased` — the lists keep the last
// 200 only), else the list's length (a file written before the counters)
export const fixesOf = x => (x && Number.isInteger(x.nFixes) ? x.nFixes : x && Array.isArray(x.fixes) ? x.fixes.length : 0);
export const releasedOf = x => (x && Number.isInteger(x.nReleased) ? x.nReleased : x && Array.isArray(x.released) ? x.released.length : 0);
const len = x => (Array.isArray(x.p) ? x.p.length : 0);
// a copy with more repairs may be this many days shorter than the other (the daily step adds those days again); more than
// that is a copy too old to trust, repairs or not
export const SHORTER_MAX = 3;
// is the store's copy `w` better than the cached `c`? Whole, and: MORE repairs wins even when shorter — by SHORTER_MAX days
// at most (a repair must never be lost to a cache a day or two ahead); with the same repairs, longer wins; identical copies
// are equal; an index file only with a newer day.
export function storeBetter(name, w, c) {
  if (!shapeOk(name, w)) return false;
  if (!shapeOk(name, c)) return true;
  if (JSON.stringify(w) === JSON.stringify(c)) return true;
  if (name === 'fngown.json') return String(w.day) > String(c.day);
  return (fixesOf(w) > fixesOf(c) && len(w) >= len(c) - SHORTER_MAX) || (fixesOf(w) === fixesOf(c) && len(w) > len(c));
}
// may `incoming` replace the stored copy? The same rule seen from the store: never fewer repairs; with the same repairs never
// shorter; MORE repairs may be shorter by SHORTER_MAX days at most (a repair by hand); an index file never an
// older day
export function notBehind(name, incoming, stored) {
  if (!shapeOk(name, stored)) return true;
  if (name === 'fngown.json') return String(incoming.day) >= String(stored.day);
  return (fixesOf(incoming) > fixesOf(stored) && len(incoming) >= len(stored) - SHORTER_MAX) || (fixesOf(incoming) === fixesOf(stored) && len(incoming) >= len(stored));
}
