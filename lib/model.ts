// The token radar's model: one snapshot of the protocol universe in, one ranked
// board out.
//
// The board covers every slug in the snapshot's watchlist (the floor, never a
// ceiling) and may add pre-token protocols below the watchlist floor: the early
// rows the radar exists to find. A protocol is pre-token when its index entry
// records no token (no market cap, no CoinGecko id, no symbol); the snapshot's
// live-token protocols are kept apart and shown as the market's own values,
// never mixed into the ranked board.
//
// Implied value follows only from the snapshot's own figures:
//
//   base       = tvl_usd x BASE_MULTIPLE
//   growth     = clamp(change_7d, -60, 120) per cent
//   growthMult = 1 + (growth / 100) x GROWTH_WEIGHT
//   maturity   = 0.6 + min(age_days, 1095) / 1095 x 0.4   (age_days unknown: 365)
//   implied    = max(1, round(base x growthMult x maturity))
//
// When at least ten peers carry both a positive TVL and a positive market cap, `base`
// comes from a robust size curve instead of the flat multiple. See
// `fitSizeCurve` for the Huber fit. The constants are the house model's, stated
// in the dashboard and changeable in the model sandbox. No protocol name is ever
// special-cased: the same function scores every row.
//
// This module owns three boundaries:
//
//   1. `parseSnapshot` turns untrusted JSON into a `Snapshot`, refusing anything
//      the model cannot score (bad dates, duplicate slugs, missing watchlist
//      entries, negative TVL, non-finite numbers, wrong field types).
//   2. `buildRadar` scores the snapshot deterministically and never mutates it.
//   3. `boardIssue` is the last gate: it states, in one sentence, why the board
//      would be refused, or null when the board has the shape the scorer wants.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
  /** Counts of sealed-snapshot quirks, for diagnostics; they never enter scoring. */
  quirks?: SnapshotQuirks;
}

/** Placeholder and pool-record patterns the sealed snapshot carries. */
export interface SnapshotQuirks {
  /** Records whose mcap_usd was a non-positive number, read as no market cap. */
  nonpositive_mcap: number;
  /** Versioned pre-token records (for example Aera V2) kept out of the early radar. */
  versioned_pretoken: number;
  /** Records with a symbol but no market cap (for example Uniswap V3); not live peers. */
  symbol_only_no_mcap: number;
}

/** The model's constants, as the dashboard states them and the sandbox may change them. */
export interface ModelConstants {
  base_multiple: number;
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
}

export const MODEL: ModelConstants = {
  base_multiple: 0.25,
  growth_weight: 0.5,
  growth_floor: -60,
  growth_cap: 120,
  maturity_floor: 0.6,
  maturity_range: 0.4,
  maturity_days: 1095,
  unknown_age_days: 365,
};

/** The model's version label: the dashboard names it and the rules quote it. */
export const MODEL_VERSION = 'radar-2';

/** How many pre-token protocols below the watchlist floor the early radar carries, by TVL. */
export const EARLY_ROWS = 160;

/** How many live-token protocols the Live token view carries, by market cap. */
export const LIVE_ROWS = 24;

/** Build options. The defaults preserve the radar-2 board exactly. */
export interface BuildOptions {
  /**
   * Apply the house product exclusions to the early radar as well as the
   * watchlist: no bridges, liquid staking/restaking, wrapped/staked products or
   * exchange products. Off by default so an existing board keeps its rows; pass
   * `--strict-early` on the command line to turn it on.
   */
  strict_early?: boolean;
}

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  implied_lo_usd: number;
  implied_hi_usd: number;
  model: {
    base_multiple: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    age_days: number | null;
    curve_intercept: number | null;
    curve_slope: number | null;
    curve_peers: number;
    curve_residual_sd: number | null;
  };
  farm_steps: string[];
}

/** The dashboard's compact view of one row, with farm plans generated in the page. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  implied_lo_usd: number;
  implied_hi_usd: number;
  growth_multiplier: number;
  maturity_multiplier: number;
}

/** A live-token protocol: it already trades, so the board shows the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** Everything the dashboard needs: the board, the live set, and the model it runs. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  size_curve: SizeCurve | null;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: RadarRow[];
  live: LiveRow[];
}

/** The size curve fitted to peers with both a positive market cap and a positive TVL. */
export interface SizeCurve {
  intercept: number;
  slope: number;
  peer_count: number;
  residual_sd: number;
  median_ratio: number;
  r2: number;
}

/** The figures `impliedValue` derives for one protocol. */
export interface ImpliedValue {
  implied: number;
  implied_lo: number;
  implied_hi: number;
  growthPct: number;
  growthMult: number;
  maturityMult: number;
  age: number | null;
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** A record with string keys, or null. */
function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** A real calendar date in `YYYY-MM-DD`, as UTC midnight milliseconds, or null. */
export function parseDateOnly(value: string): number | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(ms)) return null;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return null;
  // A round trip rejects 2026-02-31 and 2026-13-99, which Date.parse would roll over.
  return date.toISOString().slice(0, 10) === value ? ms : null;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = parseDateOnly(asOf);
  const b = parseDateOnly(listedAt);
  if (a === null || b === null) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/**
 * The size curve: what a token is worth at a given TVL, read off the protocols
 * whose tokens already trade. A robust (Huber) fit of log10(market cap) on
 * log10(TVL) over those peers, so a few outliers cannot bend the line.
 * Returns null when fewer than 10 peers carry both figures, when every peer has
 * the same TVL (a vertical line has no slope), or when the fit cannot be kept
 * finite. The board then falls back to the flat multiple, with a wide, explicit
 * two-times range.
 */
export function fitSizeCurve(snapshot: Snapshot): SizeCurve | null {
  const peers = snapshot.protocols.filter((p) => finite(p.mcap_usd, 0) > 0 && p.tvl_usd > 0);
  if (peers.length < 10) return null;
  const xs = peers.map((p) => Math.log10(p.tvl_usd));
  const ys = peers.map((p) => Math.log10(finite(p.mcap_usd, 0)));
  if (xs.some((x) => !Number.isFinite(x)) || ys.some((y) => !Number.isFinite(y))) return null;
  const n = xs.length;
  const mean = (a: number[]): number => a.reduce((s, v) => s + v, 0) / a.length;
  const mx = mean(xs);
  const my = mean(ys);
  const dx = xs.reduce((s, x) => s + (x - mx) * (x - mx), 0);
  if (!Number.isFinite(dx) || dx <= 1e-12) return null;
  let slope = xs.reduce((s, x, i) => s + (x - mx) * (ys[i]! - my), 0) / dx;
  let intercept = my - slope * mx;
  if (!Number.isFinite(slope) || !Number.isFinite(intercept)) return null;
  for (let round = 0; round < 3; round++) {
    const resid = xs.map((x, i) => ys[i]! - (intercept + slope * x));
    const sorted = [...resid].sort((a, b) => a - b);
    const med = sorted[Math.floor(resid.length / 2)] ?? 0;
    const absDev = [...resid.map((r) => Math.abs(r - med))].sort((a, b) => a - b);
    let sigma = 1.4826 * (absDev[Math.floor(resid.length / 2)] ?? 0);
    if (!Number.isFinite(sigma) || sigma <= 0) sigma = 1e-12;
    const w = resid.map((r) => Math.min(1, (1.345 * sigma) / Math.max(Math.abs(r), 1e-9)));
    const sw = w.reduce((s, v) => s + v, 0);
    if (!Number.isFinite(sw) || sw <= 0) break;
    const wx = w.reduce((s, wi, i) => s + wi * xs[i]!, 0) / sw;
    const wy = w.reduce((s, wi, i) => s + wi * ys[i]!, 0) / sw;
    const wdx = w.reduce((s, wi, i) => s + wi * (xs[i]! - wx) * (xs[i]! - wx), 0);
    if (!Number.isFinite(wdx) || wdx <= 1e-12) break;
    const nextSlope = w.reduce((s, wi, i) => s + wi * (xs[i]! - wx) * (ys[i]! - wy), 0) / wdx;
    const nextIntercept = wy - nextSlope * wx;
    if (!Number.isFinite(nextSlope) || !Number.isFinite(nextIntercept)) break;
    slope = nextSlope;
    intercept = nextIntercept;
  }
  const resid = xs.map((x, i) => ys[i]! - (intercept + slope * x));
  const residual_sd = Math.sqrt(resid.reduce((s, r) => s + r * r, 0) / Math.max(n - 2, 1));
  const ssTot = ys.reduce((s, y) => s + (y - my) * (y - my), 0);
  const ssRes = resid.reduce((s, r) => s + r * r, 0);
  const r2 = ssTot > 0 ? 1 - ssRes / ssTot : 0;
  const ratios = peers.map((p) => finite(p.mcap_usd, 0) / p.tvl_usd).sort((a, b) => a - b);
  const median_ratio = ratios[Math.floor(ratios.length / 2)] ?? 0;
  if (!Number.isFinite(slope) || !Number.isFinite(intercept) || !Number.isFinite(residual_sd) || !Number.isFinite(r2) || !Number.isFinite(median_ratio)) {
    return null;
  }
  return { intercept, slope, peer_count: n, residual_sd, median_ratio, r2 };
}

/** Round to a positive safe integer; a non-finite or non-positive result becomes 1. */
function safeRound(value: number): number {
  if (!Number.isFinite(value)) return 1;
  const rounded = Math.round(value);
  if (!Number.isFinite(rounded) || rounded < 1) return 1;
  return Math.min(rounded, Number.MAX_SAFE_INTEGER);
}

export function impliedValue(protocol: SnapshotProtocol, asOf: string, model: ModelConstants, curve: SizeCurve | null): ImpliedValue {
  const age = ageDays(asOf, protocol.listed_at);
  const growthWeight = finite(model.growth_weight, MODEL.growth_weight);
  const growthFloor = finite(model.growth_floor, MODEL.growth_floor);
  const growthCap = finite(model.growth_cap, MODEL.growth_cap);
  const maturityFloor = finite(model.maturity_floor, MODEL.maturity_floor);
  const maturityRange = finite(model.maturity_range, MODEL.maturity_range);
  const maturityDays = finite(model.maturity_days, MODEL.maturity_days);
  const unknownAge = finite(model.unknown_age_days, MODEL.unknown_age_days);
  const baseMultiple = finite(model.base_multiple, MODEL.base_multiple);

  const rawGrowth = finite(protocol.change_7d, 0);
  const growthPct = Math.min(growthCap, Math.max(growthFloor, rawGrowth));
  const growthMult = 1 + (growthPct / 100) * growthWeight;
  const ageForModel = age ?? unknownAge;
  const safeMaturityDays = maturityDays > 0 ? maturityDays : MODEL.maturity_days;
  const maturityMult = maturityFloor + (Math.min(Math.max(ageForModel, 0), safeMaturityDays) / safeMaturityDays) * maturityRange;
  const base = curve && protocol.tvl_usd > 0
    ? Math.pow(10, curve.intercept + curve.slope * Math.log10(protocol.tvl_usd))
    : protocol.tvl_usd * baseMultiple;
  const implied = safeRound(base * growthMult * maturityMult);
  const halfWidth = curve ? 1.28 * curve.residual_sd : Math.log10(2);
  const lo = safeRound(implied * Math.pow(10, -halfWidth));
  let hi = Math.max(implied, safeRound(implied * Math.pow(10, halfWidth)));
  if (hi <= lo) hi = Math.min(Number.MAX_SAFE_INTEGER, lo + 1);
  return {
    implied,
    implied_lo: lo,
    implied_hi: hi,
    growthPct,
    growthMult,
    maturityMult,
    age,
  };
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Categories the house treats as another protocol's product, not a launch candidate. */
const PRODUCT_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

/** A name that says it is a wrapped, staked or staking product in any case. */
const PRODUCT_NAME = /\b(?:wrapped|staked|staking)\b/i;

/** A name that begins with an exchange's brand. */
const EXCHANGE_NAME = /^(?:Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whether the name is a release of a parent protocol (Uniswap V3, Aave V2, ...). */
export function isVersionedPool(p: SnapshotProtocol): boolean {
  return VERSIONED.test(p.name);
}

/**
 * Whether a protocol is a live-token peer: it carries a positive market cap and
 * is not a CEX. A versioned pool record can carry the parent's symbol without a
 * market cap (Uniswap V3 records UNI), so it is not a live token here; a versioned
 * deployment that does carry a real market cap (Aave V2) remains a live peer.
 */
export function isLiveToken(p: SnapshotProtocol): boolean {
  return !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.category !== 'CEX';
}

/** Whether a protocol is a wrapped, staked, bridged or exchange product of another protocol. */
export function isExcludedProduct(p: SnapshotProtocol): boolean {
  return PRODUCT_CATEGORIES.has(p.category ?? '') || PRODUCT_NAME.test(p.name) || EXCHANGE_NAME.test(p.name);
}

/**
 * Whether a protocol is one the board may rank: pre-token and not a versioned
 * pool. `strictEarly` also applies the house's product exclusions (bridges,
 * liquid staking/restaking, wrapped/staked products, exchange products) to the
 * early radar, matching the watchlist's definition.
 */
export function isRankable(p: SnapshotProtocol, strictEarly = false): boolean {
  if (!isPreToken(p) || isVersionedPool(p)) return false;
  return strictEarly ? !isExcludedProduct(p) : p.category !== 'CEX';
}

/** The snapshot's protocol by slug. */
function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** The headline sentence's figures: how many watchlist slugs, how many rows, how many live protocols. */
export interface BoardSummary {
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL, options: BuildOptions = {}): BoardRow[] {
  const strictEarly = options.strict_early === true;
  const curve = fitSizeCurve(snapshot);
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  // The watchlist is the floor: every slug, even one the snapshot no longer carries. A missing or
  // now-token-bearing watchlist entry is an input error, not a row to invent.
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p === undefined) throw new SnapshotError(`the watchlist names ${slug}, which the snapshot does not carry`);
    if (!isPreToken(p)) throw new SnapshotError(`the watchlist names ${slug}, but its record now carries a token`);
    chosen.set(slug, p);
  }
  // The early radar: pre-token protocols below the watchlist floor, by TVL, capped. Never a replacement
  // for a watchlist row: a chosen protocol stays chosen.
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p, strictEarly) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, EARLY_ROWS);
  for (const p of early) chosen.set(p.slug, p);

  const scored = [...chosen.values()].map((p) => {
    const { implied, implied_lo, implied_hi, growthPct, growthMult, maturityMult, age } = impliedValue(p, snapshot.as_of, model, curve);
    return { p, implied, implied_lo, implied_hi, growthPct, growthMult, maturityMult, age };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    age_days: s.age,
    implied_value_usd: s.implied,
    implied_lo_usd: s.implied_lo,
    implied_hi_usd: s.implied_hi,
    model: {
      base_multiple: model.base_multiple,
      curve_intercept: curve ? round4(curve.intercept) : null,
      curve_slope: curve ? round4(curve.slope) : null,
      curve_peers: curve ? curve.peer_count : 0,
      curve_residual_sd: curve ? round4(curve.residual_sd) : null,
      growth_pct: s.growthPct,
      growth_multiplier: round4(s.growthMult),
      maturity_multiplier: round4(s.maturityMult),
      age_days: s.age,
    },
    farm_steps: farmSteps(s.p, s.age).map(stepText),
  }));
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The category's one action, in the words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain} and keep the position open.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm')) return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds in its app.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Deposit $${capital} of USDC as margin on ${name} and open one small hedge.`;
  if (c.includes('prediction')) return `Fund $${capital} and place one market position on ${name}.`;
  if (c.includes('curator') || c.includes('allocator')) return `Deposit $${capital} into a ${name} vault on ${chain} and keep the shares.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  if (c.includes('rwa')) return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/**
 * A protocol's farm plan: six steps, each an action with a cost and a time. The plan is derived from
 * the protocol's own record (category, chains, TVL, age), never from a hand-written list of names.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const action = actionFor(p, capital, chain);
  return [
    {
      text: `Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.`,
      cost: 'under $3 of gas for the first transaction',
      time: '5 minutes',
    },
    {
      text: action,
      cost: `$${capital} of capital and about $${capital >= 150 ? 8 : 4} of gas`,
      time: '15 minutes to set up',
    },
    {
      text: `Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.`,
      cost: 'about $2 of gas a week',
      time: '10 minutes a week',
    },
    {
      text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`,
      cost: `the $${capital} stays in the position`,
      time: `${hold} days`,
    },
    {
      text: `Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.`,
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: `Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
}

/** The live-token protocols with a positive market cap, by market cap, then TVL, then slug. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter(isLiveToken)
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** A board row's compact form for data.js, with the farm plan generated in the page. */
export function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    implied_lo_usd: row.implied_lo_usd,
    implied_hi_usd: row.implied_hi_usd,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL, options: BuildOptions = {}): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model, options);
  const curve = fitSizeCurve(snapshot);
  const live = liveRows(snapshot);
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    size_curve: curve,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    rows: board.map(radarRow),
    live,
  };
  return { board, radar };
}

/** A required string field. */
function requiredString(o: Record<string, unknown>, key: string, where: string): string {
  const value = o[key];
  if (typeof value !== 'string' || value.length === 0) throw new SnapshotError(`${where} needs a non-empty ${key}`);
  return value;
}

/** An optional string field: null and an absent field become null; a non-string is refused. */
function optionalString(o: Record<string, unknown>, key: string, where: string): string | null {
  const value = o[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new SnapshotError(`${where}'s ${key} must be a string or null`);
  return value;
}

/** A required finite, non-negative number field. */
function requiredNonNegative(o: Record<string, unknown>, key: string, where: string): number {
  const value = o[key];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new SnapshotError(`${where}'s ${key} must be a finite, non-negative number`);
  return value;
}

/**
 * An optional market cap. DefiLlama writes -1 (and sometimes 0) when it has no
 * usable market cap, so a non-positive figure is normalised to null here. The
 * sealed snapshot carries such a sentinel for AUTOfinance and for many
 * zero-cap protocols; treating them as "no market cap" is what the model's
 * `mcap_usd > 0` peer rule already does.
 */
function optionalMarketCap(o: Record<string, unknown>, key: string, where: string): number | null {
  const value = o[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new SnapshotError(`${where}'s ${key} must be a finite number or null`);
  return value > 0 ? value : null;
}

/** An optional finite number field (a percentage change may legitimately be negative). */
function optionalFinite(o: Record<string, unknown>, key: string, where: string): number | null {
  const value = o[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new SnapshotError(`${where}'s ${key} must be a finite number or null`);
  return value;
}

/** An optional token id: an absent or blank id is no token id. */
function optionalTokenId(o: Record<string, unknown>, key: string, where: string): string | null {
  const value = optionalString(o, key, where);
  return value !== null && value.trim().length === 0 ? null : value;
}

/** An optional calendar date in YYYY-MM-DD. */
function optionalDate(o: Record<string, unknown>, key: string, where: string): string | null {
  const value = o[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || parseDateOnly(value) === null) throw new SnapshotError(`${where}'s ${key} must be a real YYYY-MM-DD date or null`);
  return value;
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  const o = asRecord(raw);
  if (o === null) throw new SnapshotError('snapshot.json is not a JSON object');

  if (typeof o.as_of !== 'string' || parseDateOnly(o.as_of) === null) {
    throw new SnapshotError('snapshot.json\'s as_of must be a real YYYY-MM-DD date');
  }
  if (typeof o.source !== 'string' || o.source.length === 0) throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) {
    throw new SnapshotError('snapshot.json\'s floor_usd must be a positive whole number of dollars');
  }
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string' || s.length === 0)) {
    throw new SnapshotError('snapshot.json has no watchlist of non-empty slugs');
  }

  const seen = new Set<string>();
  let nonpositiveMcap = 0;
  const protocols = o.protocols.map((value, i) => {
    const where = `snapshot.json's protocol ${i}`;
    const p = asRecord(value);
    if (p === null) throw new SnapshotError(`${where} is not an object`);
    const slug = requiredString(p, 'slug', where);
    if (seen.has(slug)) throw new SnapshotError(`${where} repeats the slug ${slug}`);
    seen.add(slug);
    if (typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) && p.mcap_usd <= 0) nonpositiveMcap += 1;
    const name = requiredString(p, 'name', where);
    const category = optionalString(p, 'category', where);
    let chains: string[] = [];
    if (p.chains !== undefined) {
      if (!Array.isArray(p.chains)) throw new SnapshotError(`${where}'s chains must be an array of strings`);
      if (p.chains.some((c) => typeof c !== 'string')) throw new SnapshotError(`${where}'s chains must be an array of strings`);
      chains = p.chains as string[];
    }
    return {
      slug,
      name,
      category,
      chains,
      tvl_usd: requiredNonNegative(p, 'tvl_usd', where),
      change_7d: optionalFinite(p, 'change_7d', where),
      mcap_usd: optionalMarketCap(p, 'mcap_usd', where),
      listed_at: optionalDate(p, 'listed_at', where),
      gecko_id: optionalTokenId(p, 'gecko_id', where),
      symbol: optionalTokenId(p, 'symbol', where),
    };
  });

  const watchSeen = new Set<string>();
  for (const slug of o.watchlist as string[]) {
    if (watchSeen.has(slug)) throw new SnapshotError(`snapshot.json's watchlist repeats ${slug}`);
    watchSeen.add(slug);
  }
  const bySlugIndex = bySlug(protocols);
  const missing = (o.watchlist as string[]).filter((slug) => !bySlugIndex.has(slug));
  if (missing.length > 0) {
    throw new SnapshotError(`snapshot.json's watchlist names ${missing.length} slug${missing.length === 1 ? '' : 's'} the snapshot does not carry: ${missing.slice(0, 5).join(', ')}`);
  }
  for (const slug of o.watchlist as string[]) {
    const p = bySlugIndex.get(slug)!;
    if (!isPreToken(p)) throw new SnapshotError(`snapshot.json's watchlist names ${slug}, but its record carries a token`);
  }

  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
    quirks: {
      nonpositive_mcap: nonpositiveMcap,
      versioned_pretoken: protocols.filter((p) => isPreToken(p) && isVersionedPool(p)).length,
      symbol_only_no_mcap: protocols.filter((p) => p.mcap_usd === null && p.gecko_id === null && p.symbol !== null).length,
    },
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, bounds, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length === 0) return 'the board has no rows';
  const slugs = new Set<string>();
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  for (let i = 0; i < board.length; i++) {
    const r = board[i]!;
    if (slugs.has(r.slug)) return `row ${i + 1} repeats the slug ${r.slug}`;
    slugs.add(r.slug);
    if (!known.has(r.slug)) return `row ${i + 1} names ${r.slug}, which the snapshot does not carry`;
    if (r.rank !== i + 1) return `row ${i + 1} has rank ${r.rank}`;
    if (r.token_status !== 'pre-token') return `${r.slug} has token status ${String(r.token_status)}`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (!Number.isSafeInteger(r.implied_lo_usd) || r.implied_lo_usd <= 0) return `${r.slug} has a lower bound of ${r.implied_lo_usd}`;
    if (!Number.isSafeInteger(r.implied_hi_usd) || r.implied_hi_usd <= 0) return `${r.slug} has an upper bound of ${r.implied_hi_usd}`;
    if (r.implied_lo_usd > r.implied_value_usd || r.implied_value_usd > r.implied_hi_usd) {
      return `${r.slug}'s range ${r.implied_lo_usd}..${r.implied_hi_usd} does not contain ${r.implied_value_usd}`;
    }
    const steps = r.farm_steps;
    if (!Array.isArray(steps) || steps.length < 3 || steps.length > 12) return `${r.slug} has ${Array.isArray(steps) ? steps.length : 'no'} farm steps`;
    for (const s of steps) if (typeof s !== 'string' || s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${typeof s === 'string' ? s.length : 'non-string'} characters`;
  }
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  return null;
}

/**
 * The dashboard's dataset as one script. `<` and the two JavaScript line
 * separators are escaped so a protocol name can never close the `<script>` tag
 * that loads data.js: the page still sees the same strings after parsing.
 */
export function dataScript(radar: RadarData): string {
  const json = JSON.stringify(radar)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `window.RADAR=${json};\n`;
}
