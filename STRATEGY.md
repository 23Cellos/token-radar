# Strategy: Token Launch Radar

## What the radar does

It reads the sealed DefiLlama snapshot (758 protocols), takes the house watchlist
(40 protocols at or above the TVL floor that record no token, are not versioned
copies and are not wrapped, staked, bridged or CEX products), and adds the 160
pre-token protocols below the floor with the most TVL, for a 200-row board. The 24
live-token protocols with the most TVL are set aside as the peer set that calibrates
value: they are shown separately, never ranked as launch candidates.

## Implied value (starter model, radar-1)

For each pre-token protocol the implied launch value is
TVL x 0.25 x growth multiplier x maturity multiplier, where the growth multiplier
rises with the protocol's seven-day TVL change (floored at -60%, capped at +120%)
and the maturity multiplier rises with the days the protocol has run with no token
(up to 1,095 days). The 0.25 base multiple, the growth weight and the maturity range
are stated constants in lib/model.ts, not fitted to any protocol's name: no hardcoded
list of names enters the ranking. Live-token protocols are excluded from the board
and used only as the peer set.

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
