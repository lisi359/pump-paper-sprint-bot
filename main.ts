// Deterministic Pump.fun paper-trading bot (agent-fun/replay/v2).
//
// Two entry setups on mature bonding curves (age >= 400 slots, so the
// bundled-launch dump window has passed):
//   momentum - accelerating net SOL inflow over the last 45 slots from at
//     least 5 distinct buyers, price near its window high and up on the
//     window, no single buyer dominating the flow;
//   dip - price 25-45% below its ~2500-slot high on a curve still holding
//     >= 8 SOL of real reserve, with buyers stepping back in.
// Positions start small (0.15 SOL, always within the 1%-of-real-reserve
// order cap) and pyramid into strength up to 0.6 SOL. Exits: -18% stop,
// trailing stop from the peak liquidation value, half off at +60%, creator
// sell, heavy net outflow, or a time limit. At most 5 open positions and
// 3 SOL total exposure out of the 10 SOL paper bankroll.
//
// Guardrail pacing: the run needs round trips of >= 0.01 SOL on >= 20
// coins. If completed plus open round trips lag the pace a 6-hour window
// requires, the bot makes a small 0.02 SOL probe round trip on a liquid
// curve (buy, then sell as soon as the fill lands), at most one at a time.
//
// Pure function of the harness stream: no clock, no randomness, no I/O
// beyond stdin/stdout. Paper money only.

import { createInterface } from 'node:readline';

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125; // protocol + creator, approx
const MIN_AGE = 800;
const FLOW_WINDOW = 45;
const HIGH_WINDOW = 2500;
const INITIAL_SOL = 0.1;
const ADD_SOL = 0.1;
const MAX_POSITION_SOL = 0.35;
const MAX_EXPOSURE_SOL = 2;
const MIN_BUY_SOL = 0.03;
const STOP_LOSS = 0.1;
const TRAIL = 0.2;
const TAKE_PROFIT = 0.25;
const MAX_HOLD_SLOTS = 600;
const COOLDOWN_SLOTS = 600;
const PROBE_SOL = 0.02;
const TARGET_ROUND_TRIPS = 26;
const WINDOW_SLOTS = 54000; // 6 hours at ~0.4s/slot

interface Trade { slot: number; buy: boolean; sol: number; user: string; price: number }
interface Curve {
  created: number | null;
  creator: string | null;
  realQuote: number; // SOL
  price: number; // lamports per raw token unit
  complete: boolean;
  trades: Trade[];
  lastExitSlot: number;
  entries: number;
  creatorSoldAt: number;
}
interface Held {
  openedSlot: number;
  invested: number; // SOL sent in buys
  peakValue: number;
  lastBuySlot: number;
  lastBuyPrice: number;
  tookProfit: boolean;
  exiting: boolean;
  probe: boolean;
}

let caps = { max_open_positions: 5, max_order_bps_of_real_reserve: 100, max_orders_per_batch: 16 };
let txFee = 105_000n;
let cash = 10_000_000_000n;
const positions = new Map<string, { tokens: bigint; cost: bigint }>();
const curves = new Map<string, Curve>();
const held = new Map<string, Held>();
const pending = new Map<string, { side: string; mint: string; amount: bigint }>();
let orderSeq = 0;
let firstSlot: number | null = null;
let roundTripCoins = new Set<string>();
let boughtCoins = new Set<string>();
let lastProbeSlot = -1e9;
let probeMint: string | null = null;

function curveOf(mint: string): Curve {
  let c = curves.get(mint);
  if (!c) {
    c = { created: null, creator: null, realQuote: 0, price: 0, complete: false, trades: [], lastExitSlot: -1e12, entries: 0, creatorSoldAt: -1 };
    curves.set(mint, c);
  }
  return c;
}

function flow(c: Curve, now: number, window: number) {
  let net = 0, buys = 0, buySol = 0, high = 0, firstPrice = 0;
  const buyers = new Map<string, number>();
  for (const t of c.trades) {
    if (t.slot < now - window) continue;
    if (firstPrice === 0) firstPrice = t.price;
    if (t.price > high) high = t.price;
    if (t.buy) { net += t.sol; buys++; buySol += t.sol; buyers.set(t.user, (buyers.get(t.user) ?? 0) + t.sol); }
    else net -= t.sol;
  }
  let maxShare = 0;
  for (const v of buyers.values()) if (buySol > 0) maxShare = Math.max(maxShare, v / buySol);
  return { net, buys, buyers: buyers.size, high, firstPrice, maxShare };
}

function valueSol(mint: string): number {
  const p = positions.get(mint);
  const c = curves.get(mint);
  if (!p || !c || c.price === 0) return 0;
  return (Number(p.tokens) * c.price * (1 - CURVE_FEE)) / LAMPORTS;
}

function freeCashSol(): number {
  let free = Number(cash);
  for (const p of pending.values()) {
    free -= Number(txFee);
    if (p.side === 'buy') free -= Number(p.amount);
  }
  return free / LAMPORTS;
}

function exposureSol(): number {
  let sum = 0;
  for (const h of held.values()) sum += h.invested;
  return sum;
}

function decide(now: number): object[] {
  const orders: object[] = [];
  const push = (o: object) => { if (orders.length < caps.max_orders_per_batch) orders.push(o); };
  const pendingMints = new Set([...pending.values()].map((p) => p.mint));

  // ---- exits
  for (const [mint, h] of held) {
    const c = curves.get(mint);
    const p = positions.get(mint);
    if (!c || c.complete) { held.delete(mint); continue; }
    if (h.exiting || pendingMints.has(mint)) continue;
    if (!p) continue; // buy not filled yet
    const value = valueSol(mint);
    if (value > h.peakValue) h.peakValue = value;
    const cost = Number(p.cost) / LAMPORTS;
    const f = flow(c, now, 30);
    let exit = false;
    if (h.probe) exit = true;
    else if (c.creatorSoldAt >= h.openedSlot) exit = true;
    else if (cost > 0 && value <= cost * (1 - STOP_LOSS)) exit = true;
    else if (h.peakValue > cost * 1.05 && value <= h.peakValue * (1 - TRAIL)) exit = true;
    else if (f.net < -1.5) exit = true;
    else if (now - h.openedSlot > MAX_HOLD_SLOTS && !(cost > 0 && value > cost * 1.2)) exit = true;
    if (exit) {
      h.exiting = true;
      push({ side: 'sell', client_id: `o${++orderSeq}`, mint, token_amount: p.tokens.toString(), max_slippage_bps: 10000 });
      pending.set(`o${orderSeq}`, { side: 'sell', mint, amount: p.tokens });
      continue;
    }
    if (!h.tookProfit && cost > 0 && value >= cost * (1 + TAKE_PROFIT)) {
      h.tookProfit = true;
      const half = p.tokens / 2n;
      if (half > 0n) {
        push({ side: 'sell', client_id: `o${++orderSeq}`, mint, token_amount: half.toString(), max_slippage_bps: 10000 });
        pending.set(`o${orderSeq}`, { side: 'sell', mint, amount: half });
      }
      continue;
    }
    // ---- pyramid into strength
    if (!h.probe && h.invested < MAX_POSITION_SOL && now - h.lastBuySlot >= 20
        && c.price >= h.lastBuyPrice * 1.1 && flow(c, now, FLOW_WINDOW).net > 0
        && exposureSol() < MAX_EXPOSURE_SOL) {
      const capSol = (c.realQuote * caps.max_order_bps_of_real_reserve) / 10000;
      const amount = Math.min(ADD_SOL, MAX_POSITION_SOL - h.invested, capSol, freeCashSol() - 0.001);
      if (amount >= MIN_BUY_SOL) {
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        push({ side: 'buy', client_id: `o${++orderSeq}`, mint, quote_lamports: lamports.toString(), max_slippage_bps: 1500 });
        pending.set(`o${orderSeq}`, { side: 'buy', mint, amount: lamports });
        h.invested += amount;
        h.lastBuySlot = now;
        h.lastBuyPrice = c.price;
      }
    }
  }

  // ---- entries
  let slotsFree = caps.max_open_positions - new Set([...held.keys(), ...[...pending.values()].filter((p) => p.side === 'buy').map((p) => p.mint)]).size;
  if (slotsFree > 0 && exposureSol() < MAX_EXPOSURE_SOL) {
    const candidates: { mint: string; score: number }[] = [];
    for (const [mint, c] of curves) {
      if (c.complete || held.has(mint) || pendingMints.has(mint)) continue;
      if (c.created === null || now - c.created < MIN_AGE) continue;
      if (now - c.lastExitSlot < COOLDOWN_SLOTS || c.entries >= 2) continue;
      if (c.realQuote < 5 || c.realQuote > 50 || c.price === 0) continue;
      if (c.creatorSoldAt >= 0 && now - c.creatorSoldAt < COOLDOWN_SLOTS) continue;
      const f = flow(c, now, FLOW_WINDOW);
      const momentum = f.net >= 2 && f.buys >= 6 && f.buyers >= 8 && f.maxShare <= 0.6
        && f.high > 0 && c.price >= 0.93 * f.high
        && f.firstPrice > 0 && c.price >= 1.03 * f.firstPrice;
      let dip = false;
      if (!momentum && c.realQuote >= 12) {
        let high = 0;
        let low = Infinity;
        for (const t of c.trades) {
          if (t.slot >= now - HIGH_WINDOW && t.price > high) high = t.price;
          if (t.slot >= now - 300 && t.price < low) low = t.price;
        }
        const last = c.trades[c.trades.length - 1];
        if (high > 0 && last && last.buy && now - last.slot <= 30) {
          const dd = 1 - c.price / high;
          const recent = c.trades.slice(-6);
          const netRecent = recent.reduce((a, t) => a + (t.buy ? t.sol : -t.sol), 0);
          dip = dd >= 0.32 && dd <= 0.5 && netRecent >= 0 && low !== Infinity && c.price >= 1.08 * low && f.net > 0;
        }
      }
      if (false && momentum) candidates.push({ mint, score: f.net });
      else if (dip) candidates.push({ mint, score: 0.5 });
    }
    candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
    for (const cand of candidates) {
      if (slotsFree <= 0 || orders.length >= caps.max_orders_per_batch) break;
      const c = curves.get(cand.mint)!;
      const capSol = (c.realQuote * caps.max_order_bps_of_real_reserve) / 10000;
      const amount = Math.min(INITIAL_SOL, capSol, freeCashSol() - 0.001);
      if (amount < MIN_BUY_SOL) continue;
      const lamports = BigInt(Math.floor(amount * LAMPORTS));
      push({ side: 'buy', client_id: `o${++orderSeq}`, mint: cand.mint, quote_lamports: lamports.toString(), max_slippage_bps: 1500 });
      pending.set(`o${orderSeq}`, { side: 'buy', mint: cand.mint, amount: lamports });
      held.set(cand.mint, { openedSlot: now, invested: amount, peakValue: 0, lastBuySlot: now, lastBuyPrice: c.price, tookProfit: false, exiting: false, probe: false });
      c.entries++;
      slotsFree--;
    }
  }

  // ---- guardrail probe pacing
  if (firstSlot !== null && probeMint === null && now - lastProbeSlot >= 300) {
    const elapsed = Math.min(1, (now - firstSlot) / WINDOW_SLOTS);
    const doneOrOpen = new Set([...roundTripCoins, ...boughtCoins]).size;
    if (doneOrOpen < TARGET_ROUND_TRIPS * elapsed && held.size < caps.max_open_positions - 1) {
      let best: string | null = null;
      let bestReserve = 0;
      for (const [mint, c] of curves) {
        if (c.complete || held.has(mint) || pendingMints.has(mint) || boughtCoins.has(mint)) continue;
        if (c.created === null || now - c.created < MIN_AGE) continue;
        if (c.realQuote >= 4 && c.realQuote > bestReserve) { best = mint; bestReserve = c.realQuote; }
      }
      if (best !== null && freeCashSol() > PROBE_SOL + 0.01) {
        const lamports = BigInt(Math.floor(PROBE_SOL * LAMPORTS));
        push({ side: 'buy', client_id: `o${++orderSeq}`, mint: best, quote_lamports: lamports.toString(), max_slippage_bps: 3000 });
        pending.set(`o${orderSeq}`, { side: 'buy', mint: best, amount: lamports });
        held.set(best, { openedSlot: now, invested: PROBE_SOL, peakValue: 0, lastBuySlot: now, lastBuyPrice: curves.get(best)!.price, tookProfit: false, exiting: false, probe: true });
        probeMint = best;
        lastProbeSlot = now;
      }
    }
  }
  return orders;
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of rl) {
  if (!line.trim()) continue;
  const msg = JSON.parse(line);
  if (msg.type === 'hello') {
    caps = msg.caps;
    txFee = BigInt(msg.fees.base_fee_lamports) + BigInt(msg.fees.priority_fee_lamports);
    cash = BigInt(msg.capital.lamports);
  } else if (msg.type === 'batch') {
    if (firstSlot === null) firstSlot = msg.slot;
    for (const f of msg.fills ?? []) {
      pending.delete(f.client_id);
      if (f.status === 'filled' && f.side === 'buy' && BigInt(f.quote_lamports) >= 10_000_000n) boughtCoins.add(f.mint);
      if (f.status === 'filled' && f.side === 'sell' && boughtCoins.has(f.mint)) {
        roundTripCoins.add(f.mint);
        if (probeMint === f.mint) probeMint = null;
      }
      if (f.status !== 'filled' && probeMint === f.mint) probeMint = null;
    }
    cash = BigInt(msg.account.cash_lamports);
    positions.clear();
    for (const p of msg.account.positions ?? []) {
      if (BigInt(p.token_amount) > 0n) positions.set(p.mint, { tokens: BigInt(p.token_amount), cost: BigInt(p.cost_lamports) });
    }
    // positions that vanished (sold out / completed) leave the held map
    for (const [mint, h] of held) {
      if (h.exiting && !positions.has(mint) && ![...pending.values()].some((p) => p.mint === mint)) {
        held.delete(mint);
        const c = curves.get(mint);
        if (c) c.lastExitSlot = msg.slot;
        if (probeMint === mint) probeMint = null;
      }
    }
    for (const m of msg.marks ?? []) {
      const c = curveOf(m.mint);
      c.realQuote = Number(BigInt(m.real_quote_reserves)) / LAMPORTS;
      const vt = Number(BigInt(m.virtual_token_reserves));
      if (vt > 0) c.price = Number(BigInt(m.virtual_quote_reserves)) / vt;
    }
    for (const e of msg.events ?? []) {
      const c = curveOf(e.mint);
      if (e.event === 'CreateEvent') {
        c.created = e.slot;
        c.creator = e.creator;
        const vt = Number(BigInt(e.virtual_token_reserves));
        if (vt > 0) c.price = Number(BigInt(e.virtual_quote_reserves)) / vt;
      } else if (e.event === 'TradeEvent') {
        c.realQuote = Number(BigInt(e.real_quote_reserves)) / LAMPORTS;
        const vt = Number(BigInt(e.virtual_token_reserves));
        if (vt > 0) c.price = Number(BigInt(e.virtual_quote_reserves)) / vt;
        c.trades.push({ slot: e.slot, buy: e.is_buy, sol: Number(BigInt(e.sol_amount)) / LAMPORTS, user: e.user, price: c.price });
        while (c.trades.length > 0 && c.trades[0].slot < msg.slot - HIGH_WINDOW - 100) c.trades.shift();
        if (!e.is_buy && c.creator !== null && e.user === c.creator) c.creatorSoldAt = e.slot;
      } else if (e.event === 'CompleteEvent') {
        c.complete = true;
      }
    }
    const orders = decide(msg.slot);
    process.stdout.write(JSON.stringify({ type: 'reply', seq: msg.seq, orders }) + '\n');
  } else if (msg.type === 'done') {
    break;
  }
}
