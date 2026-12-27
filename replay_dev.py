"""Offline bars-replay/v1 subset for this entry and the kit's buy-and-hold."""
import argparse
import gzip
import hashlib
import json
import subprocess
from fractions import Fraction
from pathlib import Path

UNIT = 1_000_000
START = 10_000 * UNIT
HOUR = 3_600_000
CAPS = dict(max_open_positions=10, max_orders_per_bar=16, max_weight_bps=2500,
            shorts=False, leverage=False)
FEES = dict(fee_bps=10, slippage_bps=5, min_notional_quote_units=str(UNIT))


def read_kit(folder):
    manifest = json.loads((folder / "manifest.json").read_bytes())
    symbols, columns = {}, {}
    for record in manifest["symbols"]:
        name = record["symbol"]
        symbols[name] = {k: record[k] for k in ("symbol", "mint", "price_scale", "qty_scale")}
        raw = (folder / record["file"]).read_bytes()
        assert hashlib.sha256(raw).hexdigest() == record["sha256"]
        bars = [json.loads(line) for line in gzip.decompress(raw).splitlines()]
        assert len(bars) == manifest["window"]["bars"]
        columns[name] = [dict(symbol=name, **{k: b[k] for k in
                         ("t", "o", "h", "l", "c", "v", "o_depth", "c_depth")}) for b in bars]
    return symbols, [dict(zip(columns, row)) for row in zip(*columns.values(), strict=True)]


def execution(order, bar, scale, flatten=False):
    """One trade against untouched depth. Truncate once when converting to price."""
    key = "c" if flatten else "o"
    price = int(bar[key])
    buy = order["side"] == "buy"
    if buy:
        cash = int(order["notional_quote_units"])
        volume = cash * (10000 - FEES["fee_bps"]) // 10000
    else:
        qty = int(order["qty"])
        volume = price * qty // scale
    factor = 1 + sum(Fraction(volume, int(d)) for d in bar[key + "_depth"])
    if buy:
        paid = price * (10000 + FEES["slippage_bps"]) * factor // 10000
        return paid, volume * scale // paid, cash, cash - volume
    paid = max(1, price * (10000 - FEES["slippage_bps"]) // (10000 * factor))
    gross = paid * qty // scale
    net = gross * (10000 - FEES["fee_bps"]) // 10000
    return paid, qty, net, gross - net


def replay(program, symbols, rows, warm=0, inject=False, trace=False, entry=True):
    names = sorted(rows[0])
    scale = {s: 10 ** (symbols[s]["price_scale"] + symbols[s]["qty_scale"] - 6) for s in names}
    wallet = peak = START
    equity = START
    worst = exposure = trades = rejects = 0
    eighth = None
    pending, held, ids = [], {}, set()
    log = bytearray()
    failures = dict(buy=4, sell=3) if inject else dict(buy=0, sell=0)

    def account(row):
        nonlocal equity, peak, worst, exposure
        positions = [dict(symbol=s, qty=str(held[s][0]), cost_quote_units=str(held[s][1]))
                     for s in names if s in held]
        equity = wallet + sum(q * int(row[s]["c"]) // scale[s] for s, (q, _) in held.items())
        peak = max(peak, equity)
        worst = max(worst, (peak - equity) * 10**9 // peak)
        exposure = max(exposure, 100 * (equity - wallet) / equity)
        return dict(positions=positions, cash_quote_units=str(wallet), equity_quote_units=str(equity))

    def check_orders(orders, row):
        assert len(orders) <= CAPS["max_orders_per_bar"]
        assert len({o["symbol"] for o in orders}) == len(orders)
        remaining = wallet
        reserved = set(held)
        for o in orders:
            s = o["symbol"]
            assert s in names and o["client_id"] not in ids
            ids.add(o["client_id"])
            if o["side"] == "buy":
                n = int(o["notional_quote_units"])
                assert UNIT <= n <= remaining
                remaining -= n
                reserved.add(s)
                mark = held.get(s, (0, 0))[0] * int(row[s]["c"]) // scale[s]
                assert 10000 * (mark + n) <= CAPS["max_weight_bps"] * equity
            else:
                assert o["side"] == "sell" and int(o["qty"]) == held[s][0]
        assert len(reserved) <= CAPS["max_open_positions"]
        if entry:
            assert not {"SOL", "JITOSOL"} <= reserved

    def resolve(o, index, flatten=False):
        nonlocal wallet, trades, rejects, eighth
        s, side = o["symbol"], o["side"]
        bar = rows[index][s]
        p, qty, value, fee = execution(o, bar, scale[s], flatten)
        report = dict(symbol=s, side=side, client_id=o.get("client_id"), decided_bar=bar["t"] - HOUR,
                      fill_bar=bar["t"], status="rejected", reason="max_slippage",
                      price="0", qty="0", notional_quote_units="0", fee_quote_units="0")
        if not flatten:
            prior = int(rows[index - 1][s]["c"])
            adverse = (p - prior) if side == "buy" else (prior - p)
            if failures[side] or adverse * 10000 > prior * o["max_slippage_bps"]:
                failures[side] = max(0, failures[side] - 1)
                rejects += 1
                if trace:
                    print(index, side, s, "rejected", o["max_slippage_bps"])
                return report
            trades += 1
            if trades == 8:
                eighth = index - warm
        assert qty > 0
        size, cost = held.get(s, (0, 0))
        if side == "buy":
            held[s] = size + qty, cost + value
            wallet -= value
        else:
            assert size == qty
            del held[s]
            wallet += value
        if trace:
            print(f"{index:3} {'flat' if flatten else side:4} {s:9} {value/UNIT:9.3f}",
                  f"pnl={(value-cost)/UNIT:+.3f}" if side == "sell" else "")
        report.update(price=str(p), qty=str(qty), notional_quote_units=str(value),
                      fee_quote_units=str(fee), reason=None, status="filled")
        return report

    first = rows[0][names[0]]["t"]
    with subprocess.Popen(["node", str(program)], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as bot:
        def send(**message):
            bot.stdin.write(json.dumps(message).encode() + b"\n")
            bot.stdin.flush()

        send(type="hello", symbols=[symbols[s] for s in names], seed="1", bar_interval="1h",
             protocol="agent-fun/bars-replay/v1", latency_bars=1, fees=FEES, caps=CAPS,
             capital=dict(quote="USDC", quote_units=str(START), quote_scale=6),
             first_close_ms=first, **({"warmup_bars": warm} if warm else {}))
        for i, row in enumerate(rows):
            t = first + i * HOUR
            assert all(row[s]["t"] == t for s in names)
            fills = [resolve(o, i) for o in pending]
            send(type="batch", t=t, seq=i, bars=[row[s] for s in names], fills=fills, account=account(row))
            line = bot.stdout.readline()
            log.extend(line)
            reply = json.loads(line)
            assert reply["seq"] == i and reply["type"] == "reply"
            pending = reply["orders"]
            assert i >= warm or not pending
            check_orders(pending, row)
        rejects += len(pending)
        for s in sorted(held):
            resolve(dict(side="sell", symbol=s, qty=str(held[s][0])), len(rows) - 1, True)
        send(type="done", seq=len(rows), reason="end_of_data", account=account(rows[-1]))
        assert bot.wait(timeout=10) == 0 and bot.stdout.read() == b""
    return bytes(log), ((wallet - START) / UNIT, trades, worst / 10**7, rejects, eighth, exposure)


def scenario(initial, kind, warm, phase=0):
    prices = {s: int(b["o"]) for s, b in initial.items()}
    output = []
    for i in range(72 + warm):
        hour = i - warm
        row = {}
        for j, (s, bar) in enumerate(initial.items()):
            rate = 12 + j * 5
            if kind == "flat":
                rate = 0
            elif kind == "crash" and hour >= 24:
                rate = -1100 if hour == 24 else -50
            elif kind == "gap" and hour >= 8:
                rate = -1000 if hour == 8 else -25
            elif kind == "noisy":
                rate += (55, -75, -40, 65, -55, 50)[i % 6] + ((j * 11 + i * 19) % 41) - 20
            elif kind == "range":
                rate = (70, 55, 60, 50, -80, -70, -45, -40)[i % 8]
            elif kind in ("mixed", "turn"):
                # Rotate leadership and change the phase of common and individual swings.
                drift = 12 + 5 * ((j + phase) % len(initial))
                common = (i * 73 + phase * 37) % 169 - 84
                residual = (i * (13 + j * 2) + 17 * phase + j) % 71 - 35
                rate = common + residual + (-drift if kind == "turn" and hour >= 36 else drift)
            start = prices[s]
            if kind == "gap" and hour == 9:
                start = start * 85 // 100
            end = prices[s] = start * (10000 + rate) // 10000
            row[s] = dict(symbol=s, t=bar["t"] + i * HOUR, o=str(start), c=str(end),
                          l=str(min(start, end)), h=str(max(start, end)), v=None,
                          o_depth=bar["o_depth"], c_depth=bar["o_depth"])
        output.append(row)
    return output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kit", type=Path)
    for flag in ("twice", "trace", "checks", "slices", "omit", "paths"):
        parser.add_argument("--" + flag, action="store_true")
    args = parser.parse_args()
    symbols, dev = read_kit(args.kit / "dataset")
    programs = {"bot": Path(__file__).with_name("main.ts"),
                "hold": args.kit / "baselines/buy-and-hold/main.ts"}

    def run(label, rows, warm=0, inject=False):
        for name, program in programs.items():
            if inject and name == "hold":
                continue
            params = (program, symbols, rows, warm, inject)
            entry = name == "bot"
            log, stats = replay(*params, trace=args.trace and entry and label == "dev", entry=entry)
            if args.twice:
                assert (log, stats) == replay(*params, entry=entry), "non-identical runs"
            pnl, n, dd, rejected, eighth, peak = stats
            status = "PASS" if n >= 8 and dd <= 25 else "FAIL"
            print(f"{label:16} {name:4} {pnl:+12.6f} {n:3} dd={dd:10.7f}% rejects={rejected:2}",
                  f"8th={str(eighth):4} peak={peak:6.2f}% {status}")
            if label == "dev":
                print(len(log), "bytes", hashlib.sha256(log).hexdigest())

    run("dev", dev)
    if args.checks:
        for kind in ("flat", "rally", "noisy", "range", "crash", "gap"):
            run(kind, scenario(dev[0], kind, 0))
        run("warm rally", scenario(dev[0], "rally", 64), 64)
        run("warm refusals", scenario(dev[0], "flat", 64), 64, True)
    if args.slices:
        for offset in range(0, len(dev) - 71, 8):
            run(f"cold {offset}", dev[offset:offset + 72])
            if offset:
                run(f"warm {offset}", dev[:offset + 72], offset)
    if args.omit:
        for omitted in symbols:
            run("no " + omitted, [{s: b for s, b in row.items() if s != omitted} for row in dev])
    if args.paths:
        for kind in ("mixed", "turn"):
            for phase in range(len(symbols)):
                run(f"{kind} {phase}", scenario(dev[0], kind, 0, phase))
    if args.twice:
        print("All stdout bytes and metrics matched across independent processes.")


if __name__ == "__main__":
    main()
