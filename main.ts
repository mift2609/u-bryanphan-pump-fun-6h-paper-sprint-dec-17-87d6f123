// SPDX-License-Identifier: MIT
// Selective Flow Sprint Bot — Pump.fun 6H Paper Sprint (make.fun).
//
// Most fresh bonding curves die and every round trip pays ~2.5% curve
// fees plus a fixed tx fee, so spraying hundreds of minimum-size buys
// bleeds fees. This bot trades far fewer coins with a larger stake:
// it only enters a coin that has already proved demand (real SOL in
// the reserve, many trades, price lifted off its birth level but not
// yet vertical, and recent flow still buy-heavy), then exits on
// take-profit, stop-loss, a trailing stop, or a time box. Capital
// keeps rotating so the 20-coin guardrail is cleared with room, but
// the total number of entries is capped to bound fee bleed.
//
// Deterministic: no clock, no environment, no randomness. Decisions
// are a pure function of the hello message and the batches seen.

import { LAMPORTS_PER_SOL, runBot, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = LAMPORTS_PER_SOL;
const STAKE = (SOL * 8n) / 100n; // 0.12 SOL per entry
const MIN_BUY = SOL / 100n; // 0.01 SOL guardrail minimum
const MIN_REAL = SOL * 6n; // demand proof: >= 6 SOL real reserve
const MAX_REAL = SOL * 60n; // not so mature the move is over
const MIN_TRADES = 3;
const MIN_LIFT_BPS = 0n; // +25% above birth price
const MAX_LIFT_BPS = 8000n; // not above +200%
const FLOW_WINDOW = 12; // recent trades weighed for buy pressure
const MIN_BUY_SHARE_BPS = 5000n; // >=60% of recent volume is buys
const TAKE_PROFIT_BPS = 3000n; // +50%
const STOP_LOSS_BPS = -1500n; // -20%
const TRAIL_ARM_BPS = 2000n; // trailing arms at +30%
const TRAIL_DROP_BPS = 1000n; // sell on 18% pullback from peak
const MAX_HOLD_SLOTS = 2000;
const MAX_ENTRIES = 40;
const BUY_SLIPPAGE_BPS = 3000;
const SELL_SLIPPAGE_BPS = 5000;

interface Watch {
  birthNum: bigint; // birth price numerator (virtual quote)
  birthDen: bigint; // birth price denominator (virtual token)
  peakNum: bigint;
  peakDen: bigint;
  flow: { buy: bigint; total: bigint }[];
  buyVol: bigint;
  totalVol: bigint;
}
interface Held {
  entryNum: bigint;
  entryDen: bigint;
  entrySlot: number;
}

const watch = new Map<string, Watch>();
const held = new Map<string, Held>();
const decided = new Set<string>();
let entries = 0;
let firstSlot = -1;

function priceBps(num: bigint, den: bigint, refNum: bigint, refDen: bigint): bigint {
  // (num/den) / (refNum/refDen) - 1, in bps
  return (num * refDen * 10000n) / (den * refNum) - 10000n;
}

await runBot({
  onBatch(state, batch) {
    if (firstSlot < 0) firstSlot = state.slot;
    const orders: OrderInput[] = [];
    // Track birth/peak prices and recent flow from events.
    for (const e of batch.events) {
      const curve = state.curves.get(e.mint);
      if (!curve || curve.virtual_token_reserves === 0n) continue;
      let w = watch.get(e.mint);
      if (!w) {
        w = {
          birthNum: curve.virtual_quote_reserves,
          birthDen: curve.virtual_token_reserves,
          peakNum: curve.virtual_quote_reserves,
          peakDen: curve.virtual_token_reserves,
          flow: [],
          buyVol: 0n,
          totalVol: 0n,
        };
        watch.set(e.mint, w);
      }
      if (curve.virtual_quote_reserves * w.peakDen > w.peakNum * curve.virtual_token_reserves) {
        w.peakNum = curve.virtual_quote_reserves;
        w.peakDen = curve.virtual_token_reserves;
      }
      if (e.event === 'TradeEvent') {
        const amt = BigInt(e.quote_amount);
        const rec = { buy: e.is_buy ? amt : 0n, total: amt };
        w.flow.push(rec);
        w.buyVol += rec.buy;
        w.totalVol += rec.total;
        if (w.flow.length > FLOW_WINDOW) {
          const old = w.flow.shift()!;
          w.buyVol -= old.buy;
          w.totalVol -= old.total;
        }
      }
    }
    // Record entry prices for newly filled positions.
    for (const mint of state.positions.keys()) {
      if (!held.has(mint)) {
        const curve = state.curves.get(mint);
        if (curve && curve.virtual_token_reserves > 0n) {
          held.set(mint, {
            entryNum: curve.virtual_quote_reserves,
            entryDen: curve.virtual_token_reserves,
            entrySlot: state.slot,
          });
        }
      }
    }
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint) && ![...state.pending.values()].some((p) => p.order.mint === mint)) {
        held.delete(mint);
      }
    }
    // Exits first.
    for (const mint of [...state.positions.keys()].sort()) {
      if (orders.length >= state.hello.caps.max_orders_per_batch) break;
      const pos = state.positions.get(mint)!;
      const curve = state.curves.get(mint);
      const h = held.get(mint);
      const w = watch.get(mint);
      if (!curve || curve.complete || !h || curve.virtual_token_reserves === 0n) continue;
      if ([...state.pending.values()].some((p) => p.order.mint === mint && p.order.side === 'sell')) continue;
      const change = priceBps(curve.virtual_quote_reserves, curve.virtual_token_reserves, h.entryNum, h.entryDen);
      const drop = w ? -priceBps(curve.virtual_quote_reserves, curve.virtual_token_reserves, w.peakNum, w.peakDen) : 0n;
      const aged = state.slot - h.entrySlot >= MAX_HOLD_SLOTS;
      if (
        change >= TAKE_PROFIT_BPS ||
        change <= STOP_LOSS_BPS ||
        (change >= TRAIL_ARM_BPS && drop >= TRAIL_DROP_BPS) ||
        aged
      ) {
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: SELL_SLIPPAGE_BPS });
      }
    }
    // Entries.
    let slots = state.hello.caps.max_open_positions - state.committedPositionCount();
    let free = state.freeCashLamports();
    const tx = state.txFeeLamports();
    const candidates: { mint: string; score: bigint }[] = [];
    for (const e of batch.events) {
      const mint = e.mint;
      if (decided.has(mint) || state.positions.has(mint)) continue;
      const curve = state.curves.get(mint);
      const w = watch.get(mint);
      if (!curve || !w || curve.complete) continue;
      const filler = state.slot - firstSlot > 15000 && entries < 30;
      const lift = priceBps(curve.virtual_quote_reserves, curve.virtual_token_reserves, w.birthNum, w.birthDen);
      if (filler) {
        if (curve.real_quote_reserves < SOL || curve.trades < 2) continue;
        if (lift < -2000n || lift > 8000n) continue;
      } else {
        if (curve.real_quote_reserves < MIN_REAL || curve.real_quote_reserves > MAX_REAL) continue;
        if (curve.trades < MIN_TRADES) continue;
        if (lift < MIN_LIFT_BPS || lift > MAX_LIFT_BPS) continue;
        if (w.totalVol === 0n || (w.buyVol * 10000n) / w.totalVol < MIN_BUY_SHARE_BPS) continue;
      }
      candidates.push({ mint, score: curve.real_quote_reserves });
    }
    candidates.sort((a, b) => (a.score === b.score ? (a.mint < b.mint ? -1 : 1) : a.score > b.score ? -1 : 1));
    const seen = new Set<string>();
    for (const c of candidates) {
      if (seen.has(c.mint)) continue;
      seen.add(c.mint);
      if (slots <= 0 || entries >= MAX_ENTRIES) break;
      if (orders.length >= state.hello.caps.max_orders_per_batch) break;
      const cap = state.maxBuyLamports(c.mint);
      const amount = cap < STAKE ? cap : STAKE;
      if (amount < MIN_BUY || free < amount + tx) continue;
      orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: BUY_SLIPPAGE_BPS });
      decided.add(c.mint);
      entries += 1;
      slots -= 1;
      free -= amount + tx;
    }
    return orders;
  },
});
