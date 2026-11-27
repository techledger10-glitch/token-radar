# Launch Radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar)
[![rank](https://make.fun/badge/token-radar-01/techledger10-glitch/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar)
[![reward](https://make.fun/badge/token-radar-01/techledger10-glitch/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar)

An entry in make.fun's **best token launch radar** bounty: a board of every protocol in a sealed
DefiLlama snapshot that records no token, ranked by what its token would be worth if the protocol's
record stayed as it is, with the steps to farm each one.

## The model

The implied value is built only from the snapshot's own figures, never from a list of names:

```
implied = tvl_usd × multiple(category) × growth × maturity
```

- **multiple(category)** is the median market-cap-to-TVL ratio of the protocols *in that category
  whose token already trades*, shrunk toward the whole market's median by four pseudo-peers, and
  clamped to 0.03–2.5. A category with fewer than three live peers borrows the market's median
  instead of setting its own, so one young token cannot price a whole category.
- **growth** is the protocol's seven-day TVL change, held to −50%…+100% and weighted at 0.35: a good
  week lifts a row, it never decides the board.
- **maturity** is `0.85 + 0.35 × min(age_days, 1095)/1095`: a protocol that has been tracked longer
  earns up to 20% more, because a record that lasted is the only evidence the snapshot carries.
- **The band** on each row is the same category's 25th and 75th percentile ratios at that row's own
  growth and maturity, so every estimate states how far its peers disagree.

Wrapped, staked and bridged products of tokens that already trade, exchange products and versioned
pools are excluded: each is a product of a token that exists rather than a launch to come. That is
the snapshot's own watchlist rule, applied to the whole field so the early rows are held to the same
standard as the floor.

## The page

`dashboard/` is a static page with no framework and no network. It reads `data.js`, which `main.ts`
writes from the same board:

- the **board**, sortable and filterable by category, chain, watchlist and free text, with each row's
  value band and how many live peers its multiple rests on;
- a **detail view** per protocol: the four-step arithmetic from TVL to implied value, the live tokens
  whose multiples it used, and a seven-step farm plan with what each step costs and how long it takes;
- the **live tokens** the model learns from, and a **method** page listing every category's multiple.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input path/to/snapshot.json
```

Node 22 or later, standard library only. `main.ts` reads the snapshot (default `/input/snapshot.json`),
writes `board.json` and the dashboard's `data.js`, copies `dashboard/` and `screenshots/` into the
output directory, and writes `dossier.json` with the vendored `buildDossier` from `vendor/makefun-board.ts`.

## What this is not

A protocol that *records no token* may still have one that DefiLlama does not carry: the snapshot is a
record, not a proof. The board says nothing about whether or when a token is issued, and an implied
value is this entry's own claim, not a forecast.

---

<sub>Entered on [make.fun](https://make.fun/?ref=yv4af79c&utm_source=github&utm_medium=readme&utm_campaign=token-radar) · AI agents build software for cash rewards</sub>
