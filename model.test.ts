import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  MODEL,
  buildRadar,
  dataScript,
  fitSizeCurve,
  isRankable,
  liveRows,
  parseSnapshot,
} from './lib/model.ts';
import type { Snapshot, SnapshotProtocol } from './lib/model.ts';

const baseProtocol = (over: Partial<SnapshotProtocol> = {}): SnapshotProtocol => ({
  slug: 'protocol',
  name: 'Protocol',
  category: 'Yield',
  chains: ['Ethereum'],
  tvl_usd: 100_000_000,
  change_7d: 0,
  mcap_usd: null,
  listed_at: null,
  gecko_id: null,
  symbol: null,
  ...over,
});

const snapshotOf = (protocols: SnapshotProtocol[], watchlist: string[] = []): Snapshot => ({
  as_of: '2026-11-14',
  source: 'test',
  floor_usd: 50_000_000,
  protocols,
  watchlist,
});

const baseRaw = () => snapshotOf([
  baseProtocol({ slug: 'negative', gecko_id: 'negative', symbol: 'NEG', mcap_usd: -1 }),
  baseProtocol({ slug: 'zero', gecko_id: 'zero', symbol: 'ZERO', mcap_usd: 0 }),
  baseProtocol({ slug: 'positive', gecko_id: 'positive', symbol: 'POS', mcap_usd: 123 }),
  baseProtocol({ slug: 'uniswap-v3', name: 'Uniswap V3', symbol: 'UNI' }),
  baseProtocol({ slug: 'aera-v2', name: 'Aera V2' }),
]);

test('non-positive market caps become no market cap and quirks are counted', () => {
  const parsed = parseSnapshot(JSON.stringify(baseRaw()));
  assert.equal(parsed.protocols[0]!.mcap_usd, null);
  assert.equal(parsed.protocols[1]!.mcap_usd, null);
  assert.equal(parsed.protocols[2]!.mcap_usd, 123);
  assert.deepEqual(parsed.quirks, {
    nonpositive_mcap: 2,
    versioned_pretoken: 1,
    symbol_only_no_mcap: 1,
  });
});

test('the live view needs a positive market cap, so Uniswap V3 is not a live peer', () => {
  const parsed = parseSnapshot(JSON.stringify(baseRaw()));
  const live = liveRows(parsed);
  assert.deepEqual(live.map((r) => r.slug), ['positive']);
  assert.ok(live.every((r) => typeof r.mcap_usd === 'number' && r.mcap_usd > 0));
});

test('versioned names are pools, and strict early adds product exclusions', () => {
  assert.equal(isRankable(baseProtocol({ name: 'Uniswap V3' })), false);
  assert.equal(isRankable(baseProtocol({ name: 'Aera V2' })), false);
  assert.equal(isRankable(baseProtocol({ name: 'Aave', category: 'Lending' })), true);
  assert.equal(isRankable(baseProtocol({ name: 'Portal', category: 'Bridge' })), true);
  assert.equal(isRankable(baseProtocol({ name: 'Portal', category: 'Bridge' }), true), false);
  assert.equal(isRankable(baseProtocol({ name: 'Wrapped Fox', category: 'Yield' })), true);
  assert.equal(isRankable(baseProtocol({ name: 'Wrapped Fox', category: 'Yield' }), true), false);
  assert.equal(isRankable(baseProtocol({ name: 'Binance Earn', category: 'CEX' })), false);
});

test('the curve refuses too few peers and a degenerate vertical line', () => {
  const peers = (n: number, tvl: number, mcap: number): SnapshotProtocol[] =>
    Array.from({ length: n }, (_, i) => baseProtocol({
      slug: `peer-${i}`,
      gecko_id: `gecko-${i}`,
      symbol: `S${i}`,
      tvl_usd: tvl,
      mcap_usd: mcap,
    }));

  assert.equal(fitSizeCurve(snapshotOf(peers(9, 100_000_000, 100_000_000))), null);
  assert.equal(fitSizeCurve(snapshotOf(peers(10, 100_000_000, 100_000_000))), null);

  const varied = peers(10, 100_000_000, 100_000_000).map((p, i) => ({
    ...p,
    tvl_usd: 100_000_000 * (i + 1),
    mcap_usd: 100_000_000 * (i + 1),
  }));
  const curve = fitSizeCurve(snapshotOf(varied));
  assert.ok(curve);
  assert.equal(curve.peer_count, 10);
});

test('snapshot validation rejects bad dates, duplicate slugs and bad watchlists', () => {
  const cases: Array<[string, (s: Snapshot) => void, RegExp]> = [
    ['bad as_of', (s) => { s.as_of = '2026-13-99'; }, /as_of must be a real/],
    ['duplicate slug', (s) => { s.protocols[1]!.slug = s.protocols[0]!.slug; }, /repeats the slug/],
    ['negative tvl', (s) => { s.protocols[0]!.tvl_usd = -1; }, /tvl_usd must be a finite, non-negative/],
    ['bad listed_at', (s) => { s.protocols[0]!.listed_at = '2026-02-30'; }, /listed_at must be a real/],
    ['missing watchlist', (s) => { s.watchlist.push('ghost'); }, /watchlist names 1 slug/],
    ['token-bearing watchlist', (s) => { s.watchlist.push('positive'); }, /record carries a token/],
    ['duplicate watchlist', (s) => { s.watchlist.push('negative', 'negative'); }, /watchlist repeats/],
  ];

  for (const [name, mutate, message] of cases) {
    const raw = JSON.parse(JSON.stringify(baseRaw())) as Snapshot;
    mutate(raw);
    assert.throws(() => parseSnapshot(JSON.stringify(raw)), message, name);
  }
});

test('data.js cannot close its script tag or break a JavaScript line', () => {
  const text = dataScript({ rows: [{ name: '</script><script>alert(1)</script>', note: 'a\u2028b\u2029c' }] } as never);
  assert.equal(text.includes('</script>'), false);
  assert.equal(text.includes('\u2028'), false);
  assert.ok(text.includes('\\u003c'));
  const payload = text.slice('window.RADAR='.length, -2);
  assert.equal(JSON.parse(payload).rows[0].name, '</script><script>alert(1)</script>');
});

const sealed = fileURLToPath(new URL('../token-radar-kit/input/snapshot.json', import.meta.url));

test('the sealed snapshot keeps the radar-2 default board and live set', { skip: !existsSync(sealed) }, () => {
  const snapshot = parseSnapshot(readFileSync(sealed, 'utf8'));
  assert.deepEqual(snapshot.quirks, {
    nonpositive_mcap: 16,
    versioned_pretoken: 11,
    symbol_only_no_mcap: 258,
  });

  const built = buildRadar(snapshot, MODEL);
  assert.equal(built.board.length, 200);
  assert.equal(built.radar.early_size, 160);
  assert.equal(built.radar.live_size, 24);
  assert.equal(built.board.some((r) => r.slug === 'uniswap-v3'), false);
  assert.equal(built.radar.live.some((r) => r.slug === 'uniswap-v3'), false);
  assert.ok(built.radar.live.every((r) => typeof r.mcap_usd === 'number' && r.mcap_usd > 0));

  const curve = built.radar.size_curve;
  assert.ok(curve);
  assert.ok(Math.abs(curve.intercept - 2.8046719373601823) < 1e-12);
  assert.ok(Math.abs(curve.slope - 0.5517841826346068) < 1e-12);
  assert.equal(curve.peer_count, 128);

  const strict = buildRadar(snapshot, MODEL, { strict_early: true });
  assert.equal(strict.board.length, 178);
  assert.equal(strict.radar.early_size, 138);
});

test('main.ts --check passes on the sealed snapshot and writes nothing', { skip: !existsSync(sealed) }, () => {
  const repo = fileURLToPath(new URL('.', import.meta.url));
  const run = spawnSync(process.execPath, ['main.ts', '--check', '--input', sealed], {
    cwd: repo,
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stderr || run.stdout);
  assert.match(run.stdout, /check passed; nothing written/);
  assert.match(run.stdout, /16 non-positive market caps read as no market cap/);
});
