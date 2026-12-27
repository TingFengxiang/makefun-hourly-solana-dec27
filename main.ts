import { runBars, BPS, type Bar, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

// All signal returns are in basis points. Prices stay in each asset's native scale.
const change = (price: number, base: number) => (price / base - 1) * 10000;
const average = (xs: number[]) => xs.reduce((a, x) => a + x, 0) / xs.length;
const bound = (x: number, min: number, max: number) => Math.min(max, Math.max(min, x));
const family = (s: string) => s === 'JITOSOL' ? 'SOL' : s;
type History = { prices: number[]; highs: number[]; ema: number; previousZ: number };
const series = new Map<string, History>();

function direction(path: number[]) {
  let distance = 0;
  for (let i = 1; i < path.length; i++) distance += Math.abs(path[i] - path[i - 1]);
  return distance ? (path.at(-1)! - path[0]) / distance : 0;
}

function observe(bar: Bar) {
  const symbol = bar.symbol;
  const close = Number(bar.c);
  const data: History = series.get(symbol) ?? { prices: [], highs: [], ema: close, previousZ: 0 };
  series.set(symbol, data);
  const { prices, highs } = data;
  const higher = highs.length >= 3 && Number(bar.h) > Math.max(...highs) && close > prices.at(-1)!;
  highs.push(Number(bar.h));
  if (highs.length > 3) highs.shift();
  prices.push(close);
  if (prices.length > 17) prices.shift();
  const old = data.ema;
  data.ema += (close - old) / 3;
  const slope = change(data.ema, old);
  const band = prices.slice(-13);
  const returns = band.slice(1).map((p, i) => change(p, band[i]));
  const vol = returns.length ? Math.sqrt(average(returns.map(r => r * r))) : 0;
  const risk = Math.max(25, vol);
  const path = prices.slice(-9);
  const efficiency = direction(path);
  const persistence = direction(prices);
  const net = change(close, path[0]);
  const last = returns.at(-1) ?? 0;
  const center = average(band);
  const spread = Math.sqrt(average(band.map(p => (p - center) ** 2)));
  const z = spread ? (close - center) / spread : 0;
  const discount = change(center, close);
  // Only trade a return through the lower band. A drifting mean alone can
  // move the z-score, so require an actual uptick and room to recover costs.
  const reentry = data.previousZ <= -1.5 && z > -1.5 && last > 0.6 * risk &&
    discount > Math.max(150, 2 * risk);
  data.previousZ = z;
  const rank = net * Math.max(0, efficiency) / Math.sqrt(risk) + slope / risk;
  return { symbol, group: family(symbol), close, higher, slope, vol, risk, efficiency, net,
    last, z, discount, reentry, rank, persistence, samples: returns.length };
}
type Quote = ReturnType<typeof observe>;
type Climate = 'advance' | 'chop' | 'stress';

function regime(quotes: Quote[]): { mode: Climate; strong: boolean } {
  // Prefer the native asset for the shared vote. Both are eligible to trade.
  const votes = new Map<string, Quote>();
  for (const q of quotes) {
    if (q.samples >= 4 && (!votes.has(q.group) || q.symbol === q.group)) votes.set(q.group, q);
  }
  const panel = [...votes.values()];
  if (panel.length < 4) return { mode: 'stress', strong: false };
  const breadth = panel.filter(q => q.net > q.risk && q.slope > 0).length / panel.length;
  const flow = average(panel.map(q => q.efficiency));
  const noise = average(panel.map(q => q.vol));
  const shock = average(panel.map(q => q.last));
  if (shock < -125 || noise > 250) return { mode: 'stress', strong: false };
  if (flow < -0.38 || noise > 175 || (noise > 95 && breadth < 0.34)) {
    // Volatility lingers after a selloff. Demand a synchronized recovery
    // before easing the restriction, and only allow the small band trades.
    const recovering = panel.filter(q => q.last > 0.4 * q.risk).length;
    const relief = recovering >= 0.8 * panel.length && shock > 0.5 * noise;
    return { mode: relief ? 'chop' : 'stress', strong: false };
  }
  // A fast recovery inside a falling market can win the short vote.
  const durability = average(panel.map(q => q.persistence));
  const history = Math.min(...panel.map(q => q.samples));
  // With little history the two windows overlap almost completely.
  const threshold = history < 12 ? 0.45 : 0.35;
  if (history >= 6 && breadth >= 0.65 && flow >= 0.32 && durability >= threshold)
    return { mode: 'advance', strong: history >= 10 && breadth >= 0.8 && flow >= 0.5 };
  return { mode: 'chop', strong: false };
}

type Sleeve = 'trend' | 'band' | 'probe';
type Lot = { sleeve: Sleeve; risk: number; start: number; high: number; added: boolean; retries: number };
const lots = new Map<string, Lot>();
const intents = new Map<string, Pick<Lot, 'sleeve' | 'risk'>>();
const cooldown = new Map<string, number>();
const refusals = new Map<string, number>();
let fills = 0;
let highWater = 0n;
let brake = false;

function reconcile(batch: Batch) {
  for (const f of batch.fills) {
    const lot = lots.get(f.symbol);
    if (f.status === 'rejected') {
      if (f.side === 'sell' && lot) lot.retries++;
      if (f.side === 'buy') refusals.set(f.symbol, 1 + (refusals.get(f.symbol) ?? 0));
      continue;
    }
    fills++;
    if (f.side === 'sell') {
      if (lot?.sleeve !== 'probe') cooldown.set(family(f.symbol), batch.seq + 3);
      lots.delete(f.symbol);
    } else if (lot) {
      lot.added = true;
    } else {
      lots.set(f.symbol, { ...intents.get(f.client_id)!, start: batch.seq,
        high: Number(f.price), added: false, retries: 0 });
    }
  }
  intents.clear();
}

function exitSignal(lot: Lot, q: Quote, mode: Climate, pnl: number, age: number) {
  lot.high = Math.max(lot.high, q.close);
  const pullback = -change(q.close, lot.high);
  const unit = lot.risk;
  if (lot.sleeve === 'band') {
    return q.z >= -0.15 || pnl >= bound(1.4 * unit, 85, 175) ||
      pnl <= -bound(1.2 * unit, 80, 160) || pullback > Math.max(80, unit) || age >= 4;
  }
  const supported = pnl > 0 && q.persistence > 0.25 && q.net > 0;
  const fading = mode === 'chop' && q.slope < 0 && !supported;
  const stale = age >= 12 && !supported && q.net < unit;
  return pnl <= -bound(2 * unit, 120, 310) || pullback >= bound(2.5 * unit, 150, 380) ||
    fading || stale;
}

function respond(state: BarsState, batch: Batch): OrderInput[] {
  const quotes = batch.bars.map(observe);
  if (state.warmingUp) return [];
  reconcile(batch);
  const { caps, fees, capital } = state.hello;
  const { mode, strong } = regime(quotes);
  if (state.equity > highWater) highWater = state.equity;
  if (state.equity * 100n <= highWater * 94n) brake = true;
  const reply: OrderInput[] = [];
  const used = new Set<string>();
  const occupied = new Set(Array.from(state.positions.keys(), family));
  for (const [symbol, holding] of state.positions) {
    if (reply.length >= caps.max_orders_per_bar) break;
    const lot = lots.get(symbol)!;
    const q = quotes.find(x => x.symbol === symbol);
    const pnl = change(Number(state.value(symbol, holding.qty)), Number(holding.cost));
    if (brake || lot.retries || lot.sleeve === 'probe' || mode === 'stress' ||
        (q && exitSignal(lot, q, mode, pnl, batch.seq - lot.start + 1))) {
      const urgent = brake || mode === 'stress';
      const limit = [urgent ? 2000 : 900, 3000, 6000, 10000][Math.min(3, lot.retries)];
      reply.push({ symbol, side: 'sell', qty: holding.qty, max_slippage_bps: limit });
      used.add(symbol);
    }
  }

  // Sells are still at risk and their proceeds are unavailable until confirmed.
  let cash = state.cash;
  const allocation = (bps: number) => state.equity * BigInt(Math.floor(bps)) / BPS;
  const probeSize = 5n * 10n ** BigInt(capital.quote_scale);
  const reserve = allocation(mode === 'advance' ? (strong ? 400 : 5800) : 8400);
  function enter(q: Quote, sleeve: Sleeve, target: number) {
    const { symbol, group, risk } = q;
    if (used.has(symbol) || reply.length >= caps.max_orders_per_bar) return false;
    const probe = sleeve === 'probe';
    const position = state.positions.get(symbol);
    let amount = probe ? probeSize : allocation(target * Math.min(1, 80 / risk));
    if (position) {
      const lot = lots.get(symbol)!;
      const value = state.value(symbol, position.qty);
      if (sleeve !== 'trend' || lot.sleeve !== 'trend' || !strong || lot.added ||
          batch.seq - lot.start < 2 || value * 1000n < position.cost * 1005n) return false;
      amount = allocation(2300 * Math.min(1, 80 / risk)) - value;
    } else {
      if (occupied.has(group) || occupied.size >= caps.max_open_positions) return false;
      if (!probe && (batch.seq < (cooldown.get(group) ?? 0) ||
          occupied.size >= (sleeve === 'band' ? 2 : strong ? 5 : 3))) return false;
    }
    const available = probe ? cash : cash - reserve;
    if (amount > available) amount = available;
    if (amount < BigInt(fees.min_notional_quote_units) || amount > state.weightRoom(symbol) ||
        amount < (probe ? probeSize : allocation(200))) return false;
    const impact = Number(state.impactBps(symbol, amount));
    if (impact > 20) return false;
    const gap = probe ? 350 : Math.ceil(bound(risk, 50, 140));
    const id = state.clientId();
    reply.push({ side: 'buy', symbol, client_id: id, notional_quote_units: amount,
      max_slippage_bps: Math.min(10000, gap + fees.slippage_bps + impact) });
    intents.set(id, { sleeve, risk });
    cash -= amount;
    used.add(symbol);
    occupied.add(group);
    return true;
  }

  if (!brake && mode === 'advance') {
    const leaders = quotes.filter(q => q.higher && q.slope > 0.15 * q.risk &&
      q.efficiency > 0.35 && q.persistence > 0.25 && q.samples >= 6);
    for (const q of leaders.sort((a, b) => b.rank - a.rank)) enter(q, 'trend', strong ? 1600 : 1050);
  } else if (!brake && mode === 'chop') {
    const bargains = quotes.filter(q => q.samples >= 10 && q.reentry);
    for (const q of bargains.sort((a, b) => b.discount / b.risk - a.discount / a.risk))
      enter(q, 'band', 800);
  }

  // Scored hours only. Leave a full day to catch up on rejected orders.
  const hours = batch.seq + 1 - state.warmupBars;
  const due = Math.min(8, 2 * Math.floor(hours / 12));
  const closingProbe = [...lots.values()].some(l => l.sleeve === 'probe' && !l.retries);
  if (fills < due && (!reply.length || (hours >= 48 && !closingProbe))) {
    const cost = (q: Quote) => 1000 * (refusals.get(q.symbol) ?? 0) + q.vol +
      Number(state.impactBps(q.symbol, probeSize * 100n));
    for (const q of quotes.sort((a, b) => cost(a) - cost(b))) if (enter(q, 'probe', 0)) break;
  }
  return reply;
}

await runBars({
  onHello(state) { highWater = state.equity; },
  onBatch: respond,
});
