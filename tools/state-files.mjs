import fs from "node:fs";
import { pathToFileURL } from "node:url";
const NOT_CG = ["out/m/market.json", "out/m/top500.json", "out/m/spark.json", "out/m/hist.json", "out/m/caps.json", "out/m/stables.json", "out/p"];
const CG_MARK = /"src"\s*:\s*"(cg|CoinGecko)"/;
function keep(state, src, { read = (f) => {
  try {
    return fs.statSync(f).isFile() ? fs.readFileSync(f, "utf8") : null;
  } catch (_) {
    return null;
  }
}, warn = () => {
} } = {}) {
  const all = String(state || "").split(/\s+/).filter(Boolean);
  if (src !== "cg") return all;
  return all.filter((f) => {
    if (NOT_CG.includes(f) || NOT_CG.some((d) => f.startsWith(d + "/"))) return false;
    const t = /\.json$/.test(f) ? read(f) : null;
    if (t && CG_MARK.test(t)) {
      warn("state: " + f + " carries CoinGecko data — not kept");
      return false;
    }
    return true;
  });
}
const skip = (src) => src === "cg" ? NOT_CG.map((f) => "--exclude=" + f) : [];
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2], src = process.env.MARKET_SRC === "cg" ? "cg" : "cmc";
  if (mode === "keep") console.log(keep([process.env.STATE, process.env.STATE_EXTRA].filter(Boolean).join(" "), src, { warn: (m) => console.error(m) }).join(" "));
  else if (mode === "skip") console.log(skip(src).join(" "));
  else {
    console.error("usage: node tools/state-files.mjs keep|skip");
    process.exit(2);
  }
}
export {
  CG_MARK,
  NOT_CG,
  keep,
  skip
};
