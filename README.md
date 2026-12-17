# Selective Flow Sprint — Pump.fun 6H Paper Sprint (Dec 17)

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/mift2609/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/mift2609/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)

A deterministic paper-trading bot for make.fun's `pumpfun-replay`
harness (`pumpfun-forward-6h`, ranked by net PnL). Paper money only.

## Strategy

Most fresh bonding curves die quietly and every round trip pays curve
fees plus a fixed tx fee, so spraying hundreds of minimum-size buys
bleeds fees. This bot trades far fewer coins with a larger stake:

- Entry only after demand proof: at least 6 SOL in the real quote
  reserve, at least 3 trades, price lifted 0–80% above its birth
  price, and at least half of the recent trade volume still buys.
  Stake is 0.08 SOL, capped by the harness size cap.
- A guardrail filler relaxes the entry bar later in the window if
  entries are running below the 20-coin round-trip minimum.
- Total entries are capped at 40 to bound fee bleed.
- Exits are hard rules, checked every batch: take-profit at +30%,
  stop-loss at −15%, a trailing stop that arms after +20% and sells
  on a 10% pullback from peak, and a 2000-slot time box.

No clock, no environment, no randomness: two executions produce
byte-identical action logs.

## Run

```bash
node main.ts
```

`vendor/makefun-bot.ts` is the kit's TypeScript SDK shim, copied
unchanged. The grader runs `node /bot/main.ts` (Node 22).
