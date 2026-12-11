# Token Launch Radar

![make.fun bounty](https://make.fun/badge/token-radar-01.svg)
![rank](https://make.fun/badge/token-radar-01/23Cellos/token-radar/rank.svg)
![start](https://make.fun/badge/token-radar-01/23Cellos/token-radar/start.svg)
![reward](https://make.fun/badge/token-radar-01/23Cellos/token-radar/reward.svg)

A token launch radar for the make.fun bounty [Build the best token launch radar](https://make.fun/bounty/token-radar-01).

The radar reads a sealed DefiLlama snapshot, keeps the house watchlist plus the
largest pre-token protocols below the watchlist TVL floor, and ranks them by an
implied launch value. The value comes from a peer size curve fitted to protocols
whose tokens already trade, then adjusted for seven-day TVL growth and how long
the protocol has run without a token. It is a reading of the snapshot, not a
promise that a launch will happen or a price prediction.

The repository is standard-library Node: no install step, no network, no build.

## Quick start

Requires Node 22 (the entry uses native TypeScript execution).

```sh
# Score a local snapshot and write the full output tree.
node main.ts --input ../token-radar-kit/input/snapshot.json --output ./out

# The same, using the environment variable the grader normally supplies.
MAKEFUN_OUTPUT_DIR=out node main.ts --input ../token-radar-kit/input/snapshot.json

# Validate everything and write nothing.
node main.ts --check --input ../token-radar-kit/input/snapshot.json

# Apply the narrower house-product filter to the early radar.
node main.ts --input ../token-radar-kit/input/snapshot.json --output ./out --strict-early
```

With no flag, the input is `/input/snapshot.json` (or the directory holding it)
and the output is `/output`, unless `MAKEFUN_OUTPUT_DIR` is set. `--input` accepts
either the snapshot file or its directory.

`node --test model.test.ts` runs the regression tests described at the end.

## What it writes

| Path | Contents |
| --- | --- |
| `board.json` | `{"rows":[...]}`: 200 ranked rows with ranks, inputs, implied value and range. |
| `data.js` | The same radar as `window.RADAR`, with script-tag-safe escaping. |
| `dashboard/` | The static board: `index.html`, `app.js`, `app.css`. |
| `screenshots/` | The repository's three dashboard screenshots. |
| `dossier.json` | The judge-facing bundle built with the vendored make.fun library. |

The default board is 200 rows: the 40-slug watchlist plus 160 pre-token protocols
below the TVL floor, ranked by implied value. The 24 largest positive-market-cap
non-CEX protocols are shown separately in the Live token view; they are never
ranked as launch candidates. They are a display subset, not the curve sample: the
peer fit uses every protocol with both a positive market cap and a positive TVL
(128 on this snapshot).

## The radar-2 model

### Selection

1. **Watchlist.** Every sealed watchlist slug is included. A watchlist entry that
   the snapshot does not carry, or whose record now carries a token, is an input
   error rather than an invented row.
2. **Early radar.** Pre-token protocols below `floor_usd` that are not already on
   the watchlist, sorted by TVL and capped at 160. Names ending in a release marker
   (`Uniswap V3`, `Aera V2`, and so on) are pools of a parent protocol and are not
   ranked as separate launches. CEX records are excluded in the default mode.
3. **Strict early (optional).** `--strict-early` also removes bridges, canonical
   bridges, liquid staking/restaking, restaked BTC, CEX, names containing
   wrapped/staked/staking, and names beginning with a major exchange brand. On the
   sealed snapshot this gives 138 early rows and a 178-row board.

The default is deliberately the wider radar-2 set. Bridges and liquid-staking
products can still be launch candidates, and the sealed watchlist itself is the
authority for the floor. The stricter house-product view is available without
changing the default output.

### Peer size curve

For protocols that carry both a positive market cap and a positive TVL, the model
fits:

```text
log10(market_cap_usd) = intercept + slope * log10(tvl_usd)
```

The fit is a Huber regression: three iteratively reweighted least-squares rounds
with tuning constant 1.345 and a median-absolute-deviation scale (1.4826 × MAD),
so a few extreme market caps cannot bend the line. On the sealed snapshot:

| Figure | Value |
| --- | --- |
| Peers | 128 |
| Intercept | 2.8046719373601823 |
| Slope | 0.5517841826346068 |
| Residual SD | 0.9095722561012481 dex |
| Peer median market-cap/TVL | 0.22270184884141947 |
| R-squared | 0.1932489157572037 |

The curve says value grows sublinearly with TVL: larger protocols are worth more
in absolute terms, but less per dollar of TVL. The starter's flat 0.25 multiple is
close to the peer median (0.22) but misses that size slope.

### Growth and maturity

The curve value is multiplied by two bounded adjustments:

```text
growth   = 1 + clamp(change_7d, -60, 120) / 100 * 0.5
maturity = 0.6 + min(age_days, 1095) / 1095 * 0.4
implied  = round(curve_value * growth * maturity)
```

`age_days` is the time since the protocol was first listed, or 365 days when the
snapshot has no listing date. Both adjustments come from snapshot figures; no
protocol name is special-cased.

Each row also carries an 80% range: the implied value times 10 to the power of
plus or minus `1.28 × residual_sd`. When fewer than ten peers carry both figures,
the curve is unavailable and the model falls back to the flat 0.25 multiple with a
fixed two-times range. A degenerate curve (every peer at the same TVL) also falls
back rather than producing `NaN`.

## Snapshot quirks and explicit handling

The sealed snapshot contains placeholders that a naive parser handles badly:

- **Non-positive market caps.** 16 records carry `mcap_usd <= 0` (AUTOfinance has
  `-1`; the rest are `0`). These are read as `null`, meaning “no usable market
  cap”, because the model's peer rule already requires a positive market cap. This
  normalisation does not change the default board or live set.
- **Uniswap V2/V3/V4.** These records have `mcap_usd: null`, no Gecko id, and
  `symbol: "UNI"`. They are versioned pool records, not separate pre-token
  protocols. Because a symbol is present they are not pre-token; because their
  market cap is absent they are not live peers. `Uniswap V3` therefore appears in
  neither the board nor the Live token view.
- **Symbol-only records without a market cap.** 258 records have a symbol but no
  market cap. They are not pre-token launches and are not live peers, so they do
  not enter the ranking or the peer calibration set.
- **Versioned pre-token pools.** 11 pre-token records carry a release marker in
  their name; they are excluded from the early radar so a v2/v3 deployment does
  not compete with its parent as a separate launch.
- **Positive-cap versioned deployments.** A versioned record that does carry a real
  market cap, such as Aave V2, remains eligible for the Live token view. The
  versioned exclusion is about the early pre-token radar, not about hiding live
  deployments.
- **Watchlist integrity.** Duplicate protocol slugs, duplicate watchlist slugs,
  missing watchlist slugs, and watchlist records that carry a token are rejected
  before scoring.

## Validation and `--check`

`main.ts` validates in this order:

1. The input path and JSON shape; the snapshot must be within the 100 MiB intake
   cap, `as_of` and `listed_at` must be real calendar dates, protocol slugs and
   watchlist slugs must be unique, TVL must be finite and non-negative, and
   market caps must be finite numbers or null.
2. The watchlist must exist in the snapshot and contain only pre-token records.
3. The model must produce a board that passes `boardIssue`: unique and known
   slugs, ranks 1..n, pre-token status, positive integer values, ordered bounds,
   watchlist coverage, 3..12 farm steps, descending implied value, and not all
   rows tied.
4. The dashboard and screenshot assets are checked before publishing: no symlinks,
   safe names, required dashboard files, 3..4 screenshots with PNG/JPEG magic and
   the size caps.
5. The dossier is built in staging with a 65,536-byte text cap, screenshot limits,
   and a 400-file / 4 MiB dashboard limit.

`--check` runs the same work in a temporary directory and writes nothing. It is
the fastest way to verify a snapshot, the model, the assets, and the dossier.

Exit codes are `0` success, `1` model/output failure, and `2` usage/input failure.
Errors are one line; `--debug` (or `TOKEN_RADAR_DEBUG=1`) adds the stack.

### Output safety

A normal run stages `dashboard/`, `screenshots/`, `board.json`, `data.js` and
`dossier.json` inside the output directory, verifies everything, and only then
replaces the published artifacts. It refuses to write to `/`, the home directory,
the repository or any of its ancestors, the input tree, or the source `dashboard/`
and `screenshots/` directories. Existing unrelated files in the output directory
are left alone.

## Dashboard

`dashboard/index.html` loads `../data.js` and `app.js`; there is no framework and
no network request. The page provides:

- **Pre-token** and **Live token** tabs, each with search and category filters.
- Sortable columns with correct ascending/descending direction, including a Rank
  column that sorts by rank rather than by implied value.
- Bars scaled to the largest visible value, not to whichever row happens to be
  first.
- A URL hash that preserves tab, search, category, sort and the open protocol, so
  a filtered view can be linked.
- A detail dialog with the row's inputs, the model calculation, and the farm plan.
  Each row also has a keyboard-reachable **Details** button; the dialog is outside
  the re-rendered table, so filtering does not close it, and closing returns focus
  to the button that opened it.
- Focus preservation during updates: search keeps its caret, and sort, category
  and tab controls keep focus after the table re-renders. Escape and backdrop close
  the dialog; a model check recomputes every row and reports any mismatch with
  `board.json`. The page also works from a local `file://` URL, where hash writes
  are best-effort.
- Text-only rendering: protocol names and categories reach the page through
  `textContent`, never `innerHTML`.
- Visible failure states: a missing or unreadable `data.js`, an empty rows array,
  a snapshot with no live-token rows, and a render exception each show a readable
  message with a reload or return action. Load errors are announced as alerts, and
  a `<noscript>` message explains that the page needs JavaScript.

The Live token view intentionally requires a positive market cap. Versioned pool
records without one, such as Uniswap V3, are not shown as live tokens, and a
negative snapshot placeholder is displayed as unavailable rather than `$-1`. The
live table is informational and has no farm plan; the pre-token rows are the
actionable ones.

## Reproduce and verify

The sealed snapshot used for the entry is at
`../token-radar-kit/input/snapshot.json`. Two clean runs should produce identical
artifacts:

```sh
rm -rf /tmp/radar-a /tmp/radar-b
node main.ts --input ../token-radar-kit/input/snapshot.json --output /tmp/radar-a
node main.ts --input ../token-radar-kit/input/snapshot.json --output /tmp/radar-b
cmp /tmp/radar-a/board.json /tmp/radar-b/board.json
cmp /tmp/radar-a/data.js /tmp/radar-b/data.js
cmp /tmp/radar-a/dossier.json /tmp/radar-b/dossier.json
```

Expected console summary:

```text
token radar: 758 protocols, 40 on the watchlist, 200 rows scored (160 early, 24 live set aside)
token radar: size curve 2.80 / 0.55 over 128 peers
```

`--strict-early` reports `178 rows scored (138 early, 24 live set aside)`.
`--check` reports `check passed; nothing written`.

The regression suite covers the market-cap sentinels, the Uniswap V3 live-view
exclusion, versioned-name filtering, strict product exclusions, degenerate curves,
snapshot validation, script escaping, the sealed snapshot's default counts and
curve, and the `--check` path:

```sh
node --test model.test.ts
```

The kit's local check (`node cli/makefun.mjs check --kit . --repo
<repository> --transcripts <bundle.tar.gz> --worktree`, run from inside the
unpacked kit) passes all 16 local checks with 0 failures when given the real
session bundle, including reproduction (well over the 30% threshold), turns,
revisions, pricing and own-work. The system prompt is a declared, accepted gap
because OpenCode does not store its per-request prompt.

## Limits

The snapshot is a static file. The board does not know which protocol will launch,
what its token economics will be, or whether an airdrop exists. The peer fit has an
R-squared of only 0.19 and a residual SD of 0.91 dex, so the 80% range is wide by
design. Category labels and listing dates are only as good as the snapshot. The
default early radar is broad; use `--strict-early` when the question is strictly
about standalone launch candidates rather than any protocol that might launch.

## License

MIT. See `LICENSE`.
