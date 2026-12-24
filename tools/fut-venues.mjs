const FUT_BLOCK = Object.freeze({});
function futBlocked(block = FUT_BLOCK) {
  if (!block || typeof block !== "object" || Array.isArray(block)) throw new Error("FUT_BLOCK: not an object");
  for (const [k, e] of Object.entries(block)) {
    if (!/^[a-z0-9]{2,20}$/.test(k)) throw new Error("FUT_BLOCK: not a venue name: " + k);
    if (!e || typeof e !== "object" || !/^20\d\d-\d\d-\d\d$/.test(String(e.date)) || Number.isNaN(Date.parse(e.date)) || typeof e.why !== "string" || !e.why.trim()) throw new Error("FUT_BLOCK: " + k + " needs a date (YYYY-MM-DD) and a why");
  }
  return new Set(Object.keys(block));
}
const X = (sym) => String(sym || "").toUpperCase().replace(/^XBT$/, "BTC");
const unPrefix = (x) => x.replace(/^(?:1000000|100000|10000|1000|1M)(?=[A-Z]{2})/, "");
async function futLists(out, sources, { block = FUT_BLOCK, log = () => {
} } = {}) {
  let off;
  try {
    off = futBlocked(block);
  } catch (e) {
    out.futBy = {};
    out.fut = [];
    log("links: futures — the take-down list is malformed (" + String(e && e.message).slice(0, 80) + "): nobody asked, no list written");
    return out;
  }
  out.futBy = out.futBy || {};
  delete out.futBy.okx;
  for (const name of Object.keys(out.futBy)) if (off.has(name.toLowerCase())) {
    delete out.futBy[name];
    log("links: futures", name, "is on the take-down list — its list dropped");
  }
  for (const [name, read] of Object.entries(sources)) {
    if (off.has(name.toLowerCase())) {
      log("links: futures", name, "is on the take-down list — not asked");
      continue;
    }
    let list = [];
    try {
      list = [...new Set((await read()).map(X).flatMap((x) => [x, unPrefix(x)]).filter((x) => /^[A-Z0-9]{1,20}$/.test(x)))];
    } catch (_) {
    }
    if (list.length > 20) {
      out.futBy[name] = list.sort();
      log("links: futures", name, list.length);
    } else log("links: futures", name, "no answer, kept its last list (" + (out.futBy[name] || []).length + ")");
  }
  if (off.size) {
    out.fut = [...new Set(Object.values(out.futBy).flat())].sort();
    log("links: futures in all", out.fut.length, "(take-down list:", [...off].join(", ") + ")");
    return out;
  }
  const fut = new Set([...Object.values(out.futBy).flat(), ...Object.keys(out.futBy).length ? [] : out.fut || []]);
  if (fut.size > 100) {
    out.fut = [...fut].sort();
    log("links: futures in all", fut.size);
  } else log("links: futures no answer, kept the last one");
  return out;
}
export {
  FUT_BLOCK,
  futBlocked,
  futLists
};
