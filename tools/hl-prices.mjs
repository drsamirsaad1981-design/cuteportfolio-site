const RAW = `
0G:zero-gravity 2Z:doublezero AAVE:aave ADA:cardano AIXBT:aixbt ALGO:algorand ALT:altlayer ANIME:anime APE:apecoin APT:aptos
AR:arweave ARB:arbitrum ASTER:aster-2 ATOM:cosmos AVAX:avalanche-2 AVNT:avantis AXS:axie-infinity AZTEC:aztec BABY:babylon
BCH:bitcoin-cash BERA:berachain-bera BIGTIME:big-time BIO:bio-protocol BNB:binancecoin BOME:book-of-meme BRETT:based-brett
BSV:bitcoin-cash-sv BTC:bitcoin CAKE:pancakeswap-token CASHCAT:cash-cat CC:canton-network CELO:celo CFX:conflux-token
COMP:compound-governance-token CRV:curve-dao-token DASH:dash DOGE:dogecoin DOT:polkadot DYDX:dydx-chain EIGEN:eigenlayer
ENA:ethena ENS:ethereum-name-service ETC:ethereum-classic ETH:ethereum ETHFI:ether-fi FARTCOIN:fartcoin FET:fetch-ai
FIL:filecoin GAS:gas GMT:stepn GMX:gmx GOAT:goatseus-maximus GRAM:the-open-network GRASS:grass HBAR:hedera-hashgraph
HYPE:hyperliquid HYPER:hyperlane ICP:internet-computer IMX:immutable-x INJ:injective-protocol IO:io IOTA:iota
JTO:jito-governance-token JUP:jupiter-exchange-solana KAITO:kaito KAS:kaspa LDO:lido-dao LINEA:linea LINK:chainlink
LIT:lighter LTC:litecoin MANTA:manta-network ME:magic-eden MEGA:megaeth MELANIA:melania-meme MEME:memecoin-2 MERL:merlin-chain
MET:meteora MINA:mina-protocol MNT:mantle MON:monad MOODENG:moo-deng MORPHO:morpho MOVE:movement NEAR:near NEO:neo NIL:nillion
NOT:notcoin NXPC:nexpace ONDO:ondo-finance OP:optimism ORDI:ordinals PENDLE:pendle PENGU:pudgy-penguins PEOPLE:constitutiondao
POL:polygon-ecosystem-token POLYX:polymesh PONS:pons POPCAT:popcat PROVE:succinct PUMP:pump-fun PURR:purr-2 PYTH:pyth-network
RENDER:render-token REZ:renzo RSR:reserve-rights-token RUNE:thorchain S:sonic-3 SAND:the-sandbox SEI:sei-network SKR:seeker
SKY:sky SNX:havven SOL:solana SPX:spx6900 STABLE:stable-2 STRK:starknet STX:blockstack SUI:sui SUPER:superfarm SUSHI:sushi
SYRUP:syrup TAO:bittensor TIA:celestia TRB:tellor TRUMP:official-trump TRX:tron TURBO:turbo UMA:uma UNI:uniswap
USELESS:useless-3 USUAL:usual VIRTUAL:virtual-protocol VVV:venice-token W:wormhole WCT:connect-token-wct WIF:dogwifcoin
WLD:worldcoin-wld WLFI:world-liberty-financial XLM:stellar XMR:monero XPL:plasma XRP:ripple XTEN:extended-2
YGG:yield-guild-games ZEC:zcash ZEN:zencash ZETA:zetachain ZK:zksync ZORA:zora ZRO:layerzero kBONK:bonk kFLOKI:floki
kLUNC:terra-luna kNEIRO:neiro-3 kPEPE:pepe kSHIB:shiba-inu`;
const hip3 = (name) => String(name || "").includes(":");
const idsOf = (raw) => new Map(raw.trim().split(/\s+/).map((x) => x.split(":")).filter((a) => a.length === 2));
const HL_IDS = idsOf(RAW);
function unitOf(name) {
  const n = String(name || ""), m = /^(1000000|1000|1M)(?=[A-Z])(.+)$/.exec(n) || /^(k)(?=[A-Z]{2,})(.+)$/.exec(n);
  return m ? { base: m[2], mult: m[1] === "1000000" || m[1] === "1M" ? 1e6 : 1e3 } : { base: n, mult: 1 };
}
function hlPrices(answer) {
  const out = new Map(), [meta, ctx] = Array.isArray(answer) ? answer : [], uni = meta && meta.universe || [];
  uni.forEach((u, i) => {
    const id = u && !u.isDelisted && !hip3(u.name) && HL_IDS.get(u.name), px = ctx && ctx[i] && ctx[i].oraclePx;
    if (!id || px == null || px === "") return;
    const p = +px / unitOf(u.name).mult;
    if (p > 0 && isFinite(p) && !out.has(id)) out.set(id, p);
  });
  return out;
}
export {
  HL_IDS,
  hip3,
  hlPrices,
  idsOf,
  unitOf
};
