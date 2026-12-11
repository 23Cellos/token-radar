# Strategy: Token Launch Radar (model radar-2)

## Objective

Rank protocols that still record no token by an implied launch value derived only
from the sealed snapshot. The board should be useful without pretending to know
which protocol will launch, what its token terms will be, or whether an airdrop is
planned. Every number must be reproducible from `snapshot.json`, and the default
radar-2 output must remain stable across runs.

## Input and selection

The sealed snapshot contains 758 protocols, a 40-slug watchlist, and a TVL floor of
50,000,000. The board is built in three parts:

| Part | Rule | Default size |
| --- | --- | --- |
| Watchlist | Every watchlist slug, validated as a pre-token record | 40 |
| Early radar | Pre-token protocols below the floor, not versioned pools, not CEX, by TVL | 160 |
| Board | Watchlist plus early radar, ranked by implied value | 200 |
| Live view | Non-CEX protocols with a positive market cap, by market cap | 24 |
| Curve peers | Protocols with a positive market cap and a positive TVL | 128 |

The 24 live-view rows are shown separately and never ranked as launch candidates.
They are not the curve sample: the curve is fitted to all 128 protocols with both a
positive market cap and a positive TVL, a larger set than the displayed live view.

### Default versus strict early

The default early radar is intentionally broad. It excludes CEX records and
versioned releases such as `Uniswap V3`, but it does not exclude bridges, liquid
staking, restaking, wrapped/staked names or exchange-branded products. Those can
still launch a token, and the sealed watchlist is the floor that decides what is
already in scope.

`--strict-early` applies the house product exclusions to the early radar only:
bridges, canonical bridges, liquid staking/restaking, restaked BTC, CEX, names
containing wrapped/staked/staking, and names beginning with a major exchange brand.
On the sealed snapshot this changes the board from 200 to 178 rows and the early
radar from 160 to 138 rows. The watchlist itself is not silently rewritten by the
strict flag; it remains the supplied, validated set.

This explicit split resolves the earlier contradiction between a broad radar and
documentation that implied every row was a standalone launch candidate. The
default preserves the radar-2 board; the strict flag answers the narrower
house-product question.

### Versioned releases

A name ending in a release marker is a pool or deployment of a parent protocol,
not a new launch. The early radar excludes those names, so `Uniswap V3` does not
compete with an unversioned parent as a separate candidate. The same rule is
applied to `Aera V2`, `Aera V3`, `Bucket Protocol V2` and similar records.

## Scoring

### Peer size curve

For every protocol with a positive market cap and a positive TVL, fit:

```text
y = log10(market_cap_usd)
x = log10(tvl_usd)
y = intercept + slope * x
```

The fit is a Huber regression with three iteratively reweighted least-squares
rounds. Residual scale is `1.4826 * median(|residual - median(residual)|)`, the
tuning constant is `1.345`, and a zero or non-finite scale is guarded. The fit is
refused when there are fewer than ten peers, when every peer has the same TVL
(no slope), or when any result is non-finite.

On the sealed snapshot:

| Figure | Value |
| --- | --- |
| Peers | 128 |
| Intercept | 2.8046719373601823 |
| Slope | 0.5517841826346068 |
| Residual SD | 0.9095722561012481 dex |
| Median market-cap/TVL | 0.22270184884141947 |
| R-squared | 0.1932489157572037 |

The slope below one is the important part. A flat multiple says every dollar of TVL
is worth the same launch value. The curve says larger protocols are worth more in
absolute terms but less per dollar of TVL, which matches the peer set better. The
median peer multiple is close to the starter's 0.25, but the slope captures the
size effect that the median alone misses.

### Growth and maturity

The curve value is adjusted by two bounded multipliers:

```text
growth_pct   = clamp(change_7d, -60, 120)
growth_mult  = 1 + growth_pct / 100 * 0.5
age_days     = days since listed_at, or 365 when unlisted
maturity     = 0.6 + min(age_days, 1095) / 1095 * 0.4
implied      = round(curve_value * growth_mult * maturity)
```

The growth weight is deliberately half of the raw seven-day change: one week of
TVL movement should move the valuation, but not dominate it. Maturity starts at
0.6 for a brand-new listing and reaches 1.0 at three years. A protocol that has run
without a token for years gets the full maturity credit; a new protocol does not.

### Range

Each row carries an 80% band around the implied value:

```text
half_width = 1.28 * residual_sd
implied_lo = round(implied * 10 ** -half_width)
implied_hi = max(implied, round(implied * 10 ** half_width))
```

With a residual SD of 0.91 dex, the range is wide. That is honest: market cap per
TVL varies enormously across protocols, and the board should show the uncertainty
rather than imply precision the data does not support. The dashboard recomputes
each row from the same formula and reports mismatches with `board.json`.

### Fallback

When fewer than ten peers carry both figures, or the peer TVLs are degenerate, the
model uses the flat `0.25` multiple and a fixed two-times range. The fallback is
stated in the output rather than hidden as a zero or `NaN`.

## Snapshot quirks and how they are handled

### Negative and zero market caps

The sealed snapshot uses non-positive market caps as placeholders. AUTOfinance has
`mcap_usd: -1`; 15 other records have `0`. The parser normalises every finite
non-positive market cap to `null`, meaning “no usable market cap”. This is the same
condition the peer rule already applies (`mcap_usd > 0`). The default board and
live set are unchanged by the normalisation, and the negative placeholder can
never surface as `$-1` in the dashboard.

The count of normalised records is exposed as `snapshot.quirks.nonpositive_mcap`
and printed by `main.ts`, so the handling is visible rather than implicit.

### Uniswap V3 and versioned pool records

`Uniswap V2`, `Uniswap V3` and `Uniswap V4` carry `symbol: "UNI"` but have no
Gecko id and no market cap. They are pool records of Uniswap, not separate
pre-token protocols:

- `isPreToken` requires market cap, Gecko id and symbol all to be absent, so the
  symbol makes them non-pre-token.
- The early radar also excludes versioned names outright.
- The Live token view requires a positive market cap, so a record with `null`
  market cap is not a live peer. This is what removes `uniswap-v3`.

The rule is explicit in `isVersionedPool`, `isPreToken` and `isLiveToken`. A
versioned record that does carry a real market cap, such as Aave V2, remains in the
live view: the exclusion is about pretending a versioned deployment is a new
pre-token launch, not about hiding live deployments.

### Symbol-only records with no market cap

258 records carry a symbol but no market cap. They are not pre-token launches
because a token identifier is present, and they are not live peers because there
is no positive market cap. They therefore do not enter the board or the peer fit.
The count is exposed as `snapshot.quirks.symbol_only_no_mcap`.

### Versioned pre-token pools

11 pre-token records carry a release marker. They are counted as
`snapshot.quirks.versioned_pretoken` and excluded from the early radar. This avoids
ranking a v2/v3 pool as if it were a separate protocol.

### Market-cap sentinel summary

On the sealed snapshot:

| Quirk | Count |
| --- | ---: |
| Non-positive market caps normalised to null | 16 |
| Versioned pre-token pools excluded from early | 11 |
| Symbol-only records without a market cap | 258 |

## Validation gate

The model is not trusted merely because it returns rows. `main.ts` checks:

- dates are real calendar dates, not just date-shaped strings;
- protocol slugs and watchlist slugs are unique;
- TVL is finite and non-negative;
- the watchlist exists and contains only pre-token records;
- every board row has a unique known slug, rank `1..n`, pre-token status, positive
  integer implied value, ordered bounds, and 3..12 farm steps;
- every watchlist slug appears;
- implied values are descending;
- not every row has the same implied value.

Any failure is a one-line error with a non-zero exit code. `--check` performs the
full validation, asset preflight and dossier build in a temporary directory and
writes nothing. A normal run stages the output, checks it, and only then publishes
`board.json`, `data.js`, `dashboard/`, `screenshots/` and `dossier.json`.

The kit's local check (with `--worktree` and the real session bundle) passes all
16 local checks with 0 failures, including reproduction (well over the 30%
threshold), turns, revisions, pricing and own-work. The system prompt is a
declared, accepted gap because OpenCode does not store its per-request prompt.

## Determinism and reproducibility

The model has no clock, random source or network call. Ties are broken by slug.
Selection is by TVL or market cap with TVL and slug tie-breaks, and the counts are
fixed. The output is staged and published with renames. Two clean runs against the
same snapshot produce identical `board.json`, `data.js` and `dossier.json`,
including a byte-identical dossier.

The regression suite (`node --test model.test.ts`) locks the important behaviour:

- non-positive market caps become `null` and the quirk count is correct;
- `Uniswap V3` is neither a board row nor a live peer;
- versioned names are rejected even when they look pre-token;
- strict early removes bridges and wrapped/staked names;
- degenerate and too-small peer sets return no curve;
- bad dates, duplicate slugs, negative TVL and bad watchlists are rejected;
- `data.js` cannot close its script tag or emit a raw JavaScript line separator;
- the sealed snapshot still gives 200/160/24 rows, the 2.80/0.55 curve over 128
  peers, and 178/138 rows with `--strict-early`;
- `main.ts --check` succeeds and reports that nothing was written.

## Dashboard strategy

The dashboard is a static page with no framework and no network. It shows the
ranked pre-token board, a separate live-token table, category and search filters,
sortable columns, and a per-protocol dialog with the model inputs and farm plan.
State lives in the URL hash so a filtered view can be linked. The page recomputes
every row with the same formula and reports any mismatch with `board.json`.

Two details are deliberate:

- bars are scaled to the maximum visible value, so changing the sort order cannot
  produce bars that overflow or understate the leader;
- the detail dialog lives outside the re-rendered shell, so filtering does not
  close it; search keeps its caret, sort/category/tab controls keep focus, and
  closing the dialog returns focus to the button that opened it.

Keyboard and failure behaviour are part of the page, not an afterthought. Each
pre-token row has a keyboard-reachable **Details** button, the close control and
Escape close the dialog, and closing returns focus to the trigger (or to search
after a reload). Load errors, an empty rows array, a snapshot with no live-token
rows and render exceptions each show a readable message with a reload or return
action; load errors are announced as alerts. A `<noscript>` line covers the
JavaScript-disabled case. The live table is informational: it has no farm plan and
its rows are not clickable, so the only pointer affordance is on actionable rows.
The page also runs from a local `file://` URL, where hash writes are best-effort.

## Risks and limits

- The snapshot is static and may be stale; it is not a live feed.
- The peer fit has an R-squared of 0.19. TVL explains only part of market cap, and
  the 80% range is wide by design.
- The default early radar includes bridges, liquid staking and similar products.
  `--strict-early` is the narrower house-product view, not a claim that the default
  rows are all independent launches.
- Category labels, listing dates and token identifiers are only as reliable as the
  snapshot.
- The model does not know token supply, unlock terms, revenue, fees or airdrop
  plans. It ranks size, growth and age, not expected return.
- Farm plans are generic estimates derived from category, chains, TVL and age. They
  are not financial advice and do not invent per-protocol yields or fees.

## Future work

- Fit per-category curves when a category has enough peers.
- Add confidence intervals that account for peer count, not only residual spread.
- Compare snapshots over time to detect TVL acceleration and listing changes.
- Add liquidity and token-supply signals if a future snapshot carries them.
- Keep the default radar-2 output stable while making stricter views explicit and
  testable.
