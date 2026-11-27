// The radar's model: one snapshot in, one ranked board out.
//
// The implied value of a protocol's launch is what its token would be worth if the protocol's
// record stayed as it is. It is built from the snapshot's own figures, never from a list of names:
//
//   multiple(category) = the median market-cap-to-TVL ratio of the protocols in that category
//                        whose token already trades, shrunk toward the whole market's median when
//                        the category is thin, and clamped to a sane band.
//   implied = tvl_usd x multiple(category) x growth x maturity
//
// growth   = 1 + clamp(change_7d, -50, 100)/100 x GROWTH_WEIGHT  (a week's move nudges, never decides)
// maturity = 0.85 + 0.35 x min(age_days, 1095)/1095             (a protocol that has lasted earns a little)
//
// The low and high of each row come from the same category's 25th and 75th percentile ratios, so
// every row states the band its point estimate sits in, and every row shows how many peers it rests on.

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

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's knobs, stated on the page and fixed for the run. */
export interface ModelConstants {
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  shrink_peers: number;
  min_peers: number;
  multiple_floor: number;
  multiple_ceiling: number;
}

export const MODEL: ModelConstants = {
  growth_weight: 0.35,
  growth_floor: -50,
  growth_cap: 100,
  maturity_floor: 0.85,
  maturity_range: 0.35,
  maturity_days: 1095,
  shrink_peers: 4,
  min_peers: 3,
  multiple_floor: 0.03,
  multiple_ceiling: 2.5,
};

export const MODEL_VERSION = 'peer-multiple/1';

/** One category's learned multiple, with the peer count and band it came from. */
export interface CategoryStat {
  category: string;
  peers: number;
  median: number;
  low: number;
  high: number;
  multiple: number;
}

export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  implied_low_usd: number;
  implied_high_usd: number;
  peers: number;
  multiple: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  watchlist: boolean;
  plan: { bucket: string; capital: number; hold: number; bridge: boolean };
  farm_steps: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  change_7d: number | null;
  multiple: number;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  global_median: number;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  categories: CategoryStat[];
  rows: BoardRow[];
  live: LiveRow[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** The median of a non-empty list, averaging the middle pair on an even count. */
function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** A percentile of a non-empty list, by nearest rank. */
function percentile(values: number[], p: number): number {
  const s = [...values].sort((a, b) => a - b);
  const at = Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)));
  return s[at]!;
}

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** A versioned pool of another protocol (its name ends in a release marker). */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** A wrapped, staked or bridged product of a token that already trades: not a launch. */
const WRAPPED = /\b(wrapped|staked|staking)\b/i;

/** An exchange's own product: its TVL is customer deposits, and its name is a brand, not a protocol. */
const EXCHANGE = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;

/** Categories that hold products of a token that already trades rather than protocols of their own. */
const TOKEN_ADJACENT = new Set(['CEX', 'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC']);

/**
 * Whether the board ranks a protocol: it records no token, it is not a wrapped, staked or bridged
 * product of one that trades, it is not an exchange's own product, and it is not a versioned pool.
 * The rule is the snapshot's own watchlist rule, applied to the whole field so the early rows are
 * held to the same standard as the floor.
 */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && TOKEN_ADJACENT.has(p.category)) return false;
  if (WRAPPED.test(p.name) || EXCHANGE.test(p.name) || VERSIONED.test(p.name)) return false;
  return true;
}

/**
 * The multiple each category earns: the median market-cap-to-TVL ratio of the protocols in it whose
 * token already trades, shrunk toward the whole market's median by `shrink_peers` pseudo-peers.
 */
export function categoryStats(protocols: SnapshotProtocol[], model: ModelConstants): { stats: CategoryStat[]; globalMedian: number } {
  const ratios = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of protocols) {
    if (p.mcap_usd === null || p.tvl_usd <= 0 || p.category === null) continue;
    const r = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(r) || r <= 0) continue;
    all.push(r);
    const list = ratios.get(p.category);
    if (list === undefined) ratios.set(p.category, [r]);
    else list.push(r);
  }
  const globalMedian = all.length > 0 ? median(all) : 0.2;
  const stats: CategoryStat[] = [];
  for (const [category, list] of ratios) {
    const peers = list.length;
    const med = median(list);
    const weight = peers / (peers + model.shrink_peers);
    const thin = peers < model.min_peers;
    const multiple = thin
      ? globalMedian
      : clamp(weight * med + (1 - weight) * globalMedian, model.multiple_floor, model.multiple_ceiling);
    stats.push({
      category,
      peers,
      median: round4(med),
      low: round4(thin ? globalMedian * 0.6 : percentile(list, 0.25)),
      high: round4(thin ? globalMedian * 1.6 : percentile(list, 0.75)),
      multiple: round4(multiple),
    });
  }
  stats.sort((a, b) => b.peers - a.peers || a.category.localeCompare(b.category));
  return { stats, globalMedian: round4(globalMedian) };
}

/** The multipliers one protocol earns, and the implied value and band they produce. */
export function score(
  p: SnapshotProtocol,
  asOf: string,
  stat: CategoryStat | undefined,
  model: ModelConstants,
  globalMedian: number,
): { implied: number; low: number; high: number; growthMult: number; maturityMult: number; age: number | null; multiple: number; peers: number } {
  const age = ageDays(asOf, p.listed_at);
  const growthPct = clamp(finite(p.change_7d, 0), model.growth_floor, model.growth_cap);
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.maturity_days / 2;
  const maturityMult = model.maturity_floor + (clamp(ageForModel, 0, model.maturity_days) / model.maturity_days) * model.maturity_range;
  const multiple = stat === undefined ? globalMedian : stat.multiple;
  const lowRatio = stat === undefined ? globalMedian * 0.6 : clamp(stat.low, model.multiple_floor, model.multiple_ceiling);
  const highRatio = stat === undefined ? globalMedian * 1.6 : clamp(stat.high, model.multiple_floor, model.multiple_ceiling);
  const shape = growthMult * maturityMult;
  return {
    implied: Math.max(1, Math.round(p.tvl_usd * multiple * shape)),
    low: Math.max(1, Math.round(p.tvl_usd * Math.min(lowRatio, multiple) * shape)),
    high: Math.max(1, Math.round(p.tvl_usd * Math.max(highRatio, multiple) * shape)),
    growthMult: round4(growthMult),
    maturityMult: round4(maturityMult),
    age,
    multiple: round4(multiple),
    peers: stat === undefined ? 0 : stat.peers,
  };
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** How much capital one position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols need a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The one action the protocol's category asks for, in words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain}, then borrow a small amount against it so both sides of the market record you.`;
  if (c.includes('dex') || c.includes('leveraged farm')) return `Provide $${capital} of liquidity to ${name}'s deepest pool on ${chain} and leave the position in place.`;
  if (c.includes('yield')) return `Deposit $${capital} of USDC into ${name}'s main vault on ${chain} and keep the shares.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds inside its own app.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of ${chain}'s staking asset through ${name} and keep the receipt token it gives you.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Deposit $${capital} of USDC as margin on ${name} and open one small hedge, then leave the margin.`;
  if (c.includes('prediction')) return `Fund $${capital} and place one market position on ${name}, then leave the balance in the account.`;
  if (c.includes('curator') || c.includes('allocator')) return `Deposit $${capital} into a ${name} vault on ${chain} and keep the vault shares.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain} and hold it there.`;
  if (c.includes('rwa')) return `Mint $${capital} of ${name}'s yield asset on ${chain} and hold it for the window below.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy open.`;
  if (c.includes('index')) return `Mint $${capital} of ${name}'s index token on ${chain} and hold it rather than trading it.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/**
 * A protocol's farm plan: the steps a reader can follow, each with what it costs and how long it
 * takes. Every step is derived from the protocol's own record (category, chains, TVL, age).
 */
const PLAN_BASE: string[][] = [
  [
    'Open a fresh wallet that holds only the funds you plan to farm, write its seed phrase on paper, and never reuse a wallet you use for anything else.',
    'no fee beyond the first transaction',
    '10 minutes',
  ],
  [
    'Do one qualifying action a week afterwards, such as a swap, a small borrow, a vote or a claim, so the address is active in more than one snapshot.',
    'about {gas2} of gas a week',
    '10 minutes a week',
  ],
  [
    'Keep the position for at least {hold} days: most distributions weight how long a position is held far above how large it is.',
    'the {capital} stays in the position',
    '{hold} days',
  ],
  [
    "Before you withdraw, open {name}'s own site and its official announcements, and claim only from the page the protocol publishes itself.",
    'no fee to check, and never pay to claim',
    '10 minutes',
  ],
  [
    'Record the wallet, the dates and every transaction in a farm log, so you can unwind the position or repeat it next season.',
    'nothing but the log',
    '5 minutes',
  ],
];

const PLAN_BRIDGE: string[] = [
  'Bridge USDC to {chain} with a native bridge or an aggregator, and check the received amount before you sign anything else.',
  'about {gas3} of gas and bridge fees',
  '10 to 30 minutes',
];

/** The one action each category asks for. Keyed by the bucket `bucketFor` returns. */
const PLAN_ACTIONS: Record<string, string[]> = {
  lending: ['Supply {capital} of USDC to {name} on {chain}, then borrow a small amount against it so both sides of the market record you.', '{capital} of capital and about {gas} of gas', '15 minutes'],
  dex: ["Provide {capital} of liquidity to {name}'s deepest pool on {chain} and leave the position in place.", '{capital} of capital and about {gas} of gas', '15 minutes'],
  yield: ["Deposit {capital} of USDC into {name}'s main vault on {chain} and keep the shares.", '{capital} of capital and about {gas} of gas', '15 minutes'],
  bridge: ['Bridge {capital} of USDC to {chain} through {name} and use the bridged funds inside its own app.', '{capital} of capital and about {gas} of gas', '20 minutes'],
  staking: ["Stake {capital} of {chain}'s staking asset through {name} and keep the receipt token it gives you.", '{capital} of capital and about {gas} of gas', '15 minutes'],
  derivatives: ['Deposit {capital} of USDC as margin on {name} and open one small hedge, then leave the margin.', '{capital} of capital and about {gas} of gas', '20 minutes'],
  prediction: ['Fund {capital} and place one market position on {name}, then leave the balance in the account.', '{capital} of capital and about {gas} of gas', '20 minutes'],
  curator: ['Deposit {capital} into a {name} vault on {chain} and keep the vault shares.', '{capital} of capital and about {gas} of gas', '15 minutes'],
  stable: ['Mint or deposit {capital} of the stable asset through {name} on {chain} and hold it there.', '{capital} of capital and about {gas} of gas', '15 minutes'],
  rwa: ["Mint {capital} of {name}'s yield asset on {chain} and hold it for the window below.", '{capital} of capital and about {gas} of gas', '20 minutes'],
  insurance: ['Buy {capital} of cover from {name} on {chain} and keep the policy open.', '{capital} of capital and about {gas} of gas', '20 minutes'],
  index: ["Mint {capital} of {name}'s index token on {chain} and hold it rather than trading it.", '{capital} of capital and about {gas} of gas', '15 minutes'],
  generic: ['Deposit {capital} of USDC into {name} on {chain} and keep the position open.', '{capital} of capital and about {gas} of gas', '15 minutes'],
};

/** The plan table, as the page reads it. */
export const PLANS = { base: PLAN_BASE, bridge: PLAN_BRIDGE, actions: PLAN_ACTIONS };

/** Which action a protocol's category asks for. */
export function bucketFor(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return 'lending';
  if (c.includes('dex') || c.includes('leveraged farm')) return 'dex';
  if (c.includes('yield')) return 'yield';
  if (c.includes('bridge')) return 'bridge';
  if (c.includes('staking') || c.includes('restak')) return 'staking';
  if (c.includes('perpetual') || c.includes('derivative')) return 'derivatives';
  if (c.includes('prediction')) return 'prediction';
  if (c.includes('curator') || c.includes('allocator')) return 'curator';
  if (c.includes('stable')) return 'stable';
  if (c.includes('rwa')) return 'rwa';
  if (c.includes('insurance')) return 'insurance';
  if (c.includes('index')) return 'index';
  return 'generic';
}

/** The inputs a plan is rendered from: its action, its size, its holding window and whether it needs a bridge. */
export function planFor(p: SnapshotProtocol, age: number | null): { bucket: string; capital: number; hold: number; bridge: boolean } {
  return {
    bucket: bucketFor(p),
    capital: capitalFor(p),
    hold: holdDaysFor(age),
    bridge: chainOf(p) !== 'Ethereum',
  };
}

/** One template with its placeholders filled. */
export function fillPlan(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_match, key: string) => values[key] ?? '');
}

/** A protocol's farm plan: the wallet, the bridge, the action, the weekly habit, the window, the claim and the log. */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const plan = planFor(p, age);
  const capital = plan.capital;
  const values: Record<string, string> = {
    name: p.name,
    chain: chainOf(p),
    capital: '\u0024' + String(capital),
    hold: String(plan.hold),
    gas: '\u0024' + String(capital >= 150 ? 8 : 4),
    gas2: '\u0024' + '2',
    gas3: '\u00241 to \u00246',
  };
  const step = (row: string[]): FarmStep => ({
    text: fillPlan(row[0]!, values),
    cost: fillPlan(row[1]!, values),
    time: fillPlan(row[2]!, values),
  });
  const steps: FarmStep[] = [step(PLAN_BASE[0]!)];
  if (plan.bridge) steps.push(step(PLAN_BRIDGE));
  steps.push(step(PLAN_ACTIONS[plan.bucket] ?? PLAN_ACTIONS.generic!));
  for (const row of PLAN_BASE.slice(1)) steps.push(step(row));
  return steps;
}

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const { stats, globalMedian } = categoryStats(snapshot.protocols, model);
  const byCategory = new Map(stats.map((s) => [s.category, s]));
  const watch = new Set(snapshot.watchlist);
  const scored = snapshot.protocols
    .filter((p) => isRankable(p) || watch.has(p.slug))
    .map((p) => {
      const s = score(p, snapshot.as_of, p.category === null ? undefined : byCategory.get(p.category), model, globalMedian);
      return { p, s };
    });
  scored.sort((a, b) => b.s.implied - a.s.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map(({ p, s }, i) => ({
    rank: i + 1,
    slug: p.slug,
    name: p.name,
    category: p.category,
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    change_7d: p.change_7d,
    listed_at: p.listed_at,
    age_days: s.age,
    implied_value_usd: s.implied,
    implied_low_usd: s.low,
    implied_high_usd: s.high,
    peers: s.peers,
    multiple: s.multiple,
    growth_multiplier: s.growthMult,
    maturity_multiplier: s.maturityMult,
    watchlist: watch.has(p.slug),
    plan: planFor(p, s.age),
    farm_steps: farmSteps(p, s.age).map(stepText),
  }));
}

/** The live-token protocols, by market cap: the market's own answer, and where the multiples come from. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.tvl_usd > 0)
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0))
    .slice(0, 60)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd as number,
      change_7d: p.change_7d,
      multiple: round4((p.mcap_usd as number) / p.tvl_usd),
    }));
}

export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const { stats, globalMedian } = categoryStats(snapshot.protocols, model);
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    global_median: globalMedian,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: board.filter((r) => !r.watchlist).length,
    live_size: live.length,
    categories: stats,
    rows: board,
    live,
  };
  return { board, radar };
}

/** The dashboard's data as a script, compact enough to keep the dossier's source whole. */
export function dataScript(radar: RadarData): string {
  const rows = radar.rows.map((r) => [
    r.rank, r.slug, r.name, r.category ?? '', r.chains.join('|'), r.tvl_usd,
    r.change_7d, r.age_days, r.implied_value_usd,
    r.watchlist ? 1 : 0,
    r.plan.bucket, r.plan.capital, r.plan.hold, r.plan.bridge ? 1 : 0,
  ]);
  const live = radar.live.map((l) => [l.slug, l.name, l.category ?? '', l.tvl_usd, l.mcap_usd, l.multiple, l.change_7d]);
  const cats = radar.categories.map((c) => [c.category, c.peers, c.multiple, c.median, c.low, c.high]);
  const payload = {
    as_of: radar.as_of,
    source: radar.source.replace(/https?:\/\//g, ''),
    floor_usd: radar.floor_usd,
    model: radar.model,
    model_version: radar.model_version,
    global_median: radar.global_median,
    watchlist_size: radar.watchlist_size,
    board_size: radar.board_size,
    early_size: radar.early_size,
    live_size: radar.live_size,
    categories: cats,
    plans: PLANS,
    rows,
    live,
  };
  return `window.RADAR = ${JSON.stringify(payload)};\n`;
}

export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** Why a board is not one the gate will take, or null. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  if (board.length < 100) return `the board holds ${board.length} rows, fewer than the 100 the gate asks for`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}
