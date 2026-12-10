# Strategy: Token Launch Radar (model radar-2)

## What the radar does

It reads the sealed DefiLlama snapshot (758 protocols), takes the house watchlist
(40 protocols at or above the TVL floor that record no token, are not versioned
copies and are not wrapped, staked, bridged or CEX products), and adds the 160
pre-token protocols below the floor with the most TVL, for a 200-row board. The 24
live-token protocols with the most market cap are set aside as the peer set that
calibrates value: they are shown separately, never ranked as launch candidates.

## Implied value (radar-2): a peer size curve, not a fixed multiple

The implied launch value of a pre-token protocol is read off a size curve fitted
to the protocols whose tokens already trade: a robust (Huber) regression of
log10(market cap) on log10(TVL) over the 128 live-token peers that carry both
figures. On this snapshot the fit is intercept 2.80, slope 0.55, residual SD 0.91
dex, R-squared 0.19, peer median market-cap/TVL 0.22. The curve says a token is
worth roughly TVL to the power 0.55 scaled by the fit, so bigger protocols are
worth more in absolute terms but less per dollar of TVL than small ones; the flat
0.25 multiple the starter used is close to the peer median (0.22) but misses that
size slope.

The curve value is then adjusted exactly as the starter adjusted its multiple:
a growth multiplier from the protocol's seven-day TVL change (floored at -60%,
capped at +120%, weight 0.5) and a maturity multiplier from the days the protocol
has run with no token (0.6 at listing, rising to 1.0 at 1,095 days; 365 days when
unlisted). No hardcoded list of names enters the ranking: every input is a figure
from the snapshot.

Each row also carries the 80% range of the peer fit (implied value times 10 to the
power of plus/minus 1.28 residual SDs). The range is wide on purpose: market
cap per TVL varies enormously across peers, and the board says so instead of
pretending to a precision the data cannot support. The dashboard recomputes every
row from the same function and says whether its number matches board.json.

## Farm plans

Every board row carries a farm plan: concrete steps to use the protocol, with an
estimated cost and time for each step, derived from the protocol's category and
chains. The steps are generic to the category (for example swap and provide
liquidity on a DEX, supply and borrow on a lending market) and are labelled as
estimates; the snapshot carries no per-protocol fee or airdrop data, and the plans
do not invent any.

## What the snapshot does not say

The snapshot carries no ranking, no score, no yield and no airdrop flag. It does not
say which protocol will issue a token, what that token may be worth, or what to do
about any of it. The board is a reading of size, growth and age, not a promise.
