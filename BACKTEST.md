# Hourly regime strategy · offline replay

The final bot ended with **10,009.632826 paper USDC**, ahead of the kit's buy-and-hold by **878.971222 USDC**. Both started with 10,000 USDC and saw the same 136 hourly batches of `solana-bars-1h-01-dev` without warmup. These are local replay estimates.

| Entry | Net USDC | Fills | Rejections | Max drawdown | At least 8 fills | Drawdown ≤25% |
|---|---:|---:|---:|---:|---|---|
| Final bot | +9.632826 | 8 | 0 | 0.0029177% | Pass | Pass |
| Kit buy-and-hold | −869.338396 | 7 | 0 | 10.9183089% | Fail | Pass |

The bot completed two 5 USDC probe round trips in WETH, then two band trades in SOL and WETH. Those trades opened at index 27 and closed at 29, earning about 9.73 USDC together. Peak exposure was 9.36%. No trend entry qualified on full dev. The profit came from one recovery, so the tiny drawdown here says little about risk in a fully invested portfolio.

## Reproduction

The sandbox blocked both official grades with `makefun grade-local: git init: spawnSync git EPERM` while the CLI was preparing its temporary repository. Approval requests for unrestricted retries failed. Run these commands from the entry directory with the original kit layout to reproduce the grading attempts.

```sh
BOT="$PWD"
SLUG=u-luna-dev-hourly-sol-usdc-paper-99f57764
KIT="$(cd "../../hard20261227/kit-$SLUG/$SLUG-kit" && pwd)"
export TMPDIR="$BOT"
(cd "$KIT" && node cli/makefun.mjs grade-local --kit . --bot "$BOT" --driver process --worktree --json)
(cd "$KIT" && node cli/makefun.mjs grade-local --kit . --bot "$KIT/baselines/buy-and-hold" --driver process --worktree --json)
```

The offline fallback used Node v24.22.1 and Python 3.12.3 with assertions enabled. With the same `KIT` variable, run the following from the entry directory.

```sh
python3 -u -B replay_dev.py "$KIT" --trace --twice --checks --omit
python3 -u -B replay_dev.py "$KIT" --checks --paths --slices
```

The helper checks the compressed bars against the manifest, reads each asset's price and quantity scales, and runs the real entry and kit baseline in separate Node processes. Each reply sees only bars through that close, the marked account and the preceding orders' resolutions. The fixed hello seed is unused by both programs.

Accounting uses integer micro-USDC. A buy spends the amount left after a 10 bps fee. A sale pays 10 bps on gross proceeds. For value A and depths D, the impact multiplier is `1 + sum(A / D)` over the hops. A is the post-fee spend for a buy or the quantity valued at the unadjusted open for a sell. Buy prices multiply the next open by 1.0005 and the impact multiplier. Sell prices multiply by 0.9995 and divide by the multiplier. Fractions stay exact until price truncation. The limit compares that price with the decision close.

Drawdown uses initial equity, scored closing marks and final cash, truncating the ratio to nine decimal places. Last-bar orders expire. Automatic sales at final closing prices and depths incur costs and add zero qualifying fills. The helper asserts valid sizes, caps, cash reservations, unique IDs, warmup silence and the entry's SOL/JITOSOL exclusion. It covers complete tapes with one order per symbol per reply, additions and full exits. Sparse feeds, partial sales, multiple fills sharing depth at one open, ranking and secondary competition metrics are outside its scope.

## Iterations

Each row was replayed after editing `main.ts`. All versions passed the two dev guardrails. The final column uses the same synthetic noisy rally throughout.

| Version | Dev net USDC | Fills | Dev max drawdown | Noisy rally USDC |
|---|---:|---:|---:|---:|
| V1 · short trend gate and immediate lower-band entries | −233.789609 | 75 | 3.1823699% | +2,183.95 |
| Revision 1 · confirm direction over two horizons | −24.056686 | 34 | 0.3570821% | +2,090.55 |
| Revision 2 · require a return inside the band | −31.311287 | 18 | 0.3947524% | +2,090.55 |
| Revision 3 · broad recovery and larger discount | −14.251662 | 18 | 0.3405241% | +2,090.55 |
| Revision 4 · wider margin to the mean and stricter cold start | +9.632826 | 8 | 0.0029177% | +1,884.38 |
| Revision 5 · earlier starters and more patient trend exits | +9.632826 | 8 | 0.0029177% | +2,050.18 |

1. V1's first five trend positions lost about 78 USDC together. Requiring longer directional efficiency and ten returns before large allocations reduced early crash-plus-gap drawdown from 22.44% to 7.52%.
2. Waiting for an upward band crossing reduced turnover. Modest upticks still led to losses after trading costs.
3. A synchronized bounce can move stress to chop while volatility remains elevated. Increasing the required recovery and discount helped on the first 72 hours but later marginal trades still lost money.
4. Requiring at least 150 bps and two hourly risk units of remaining discount removed the small opportunities. Raising the short-history efficiency threshold to 0.60 delayed entries on noisy rises.
5. A 0.45 initial threshold and more patient exits on profitable, supported trends raised average PnL on seven mixed rising paths from 1,628.94 to 1,965.51 USDC. The reversal average rose from 490.96 to 540.51 USDC, though the worst reversal drawdown rose from 1.62% to 2.25%. Stress exits now tolerate a 20% adverse move on the first attempt. This cleared the simulated 15% gap immediately.

## Selected rules

- **Regime.** SOL and JITOSOL share one vote and one slot. Signed efficiency divides the net price change by total absolute price movement over up to 8 and 16 hours. Risk uses the root mean square of up to 12 hourly returns with a 25 bps floor for sizing. Broad losses and high volatility favor stress. A recovery across at least 80% of groups can reopen chop under moderate stress. A severe shock still forces cash.
- **Advance.** At least 65% of groups must gain more than one risk unit with positive EMA slope. Mean short efficiency must reach 0.32 and longer efficiency 0.45 initially or 0.35 after 12 returns. Leaders need a rising five-period EMA, rising close and high above the previous three highs. Initial targets are 10.5%, or 16% with at least ten returns, 80% breadth and 0.50 short efficiency. One addition toward 23% requires another qualifying signal in a strong advance, two bars since entry and 0.5% profit over cost. Cash reserves for new buys fall from 58% to 4% in strong advances.
- **Chop.** Buy at most two 8% targets on a cross back above −1.5 standard deviations from the mean of up to 13 closes. Require a rise over 0.6 risk units and the discount described above. Exit near the mean, at an 85–175 bps profit target, at a stop or trail, or after four bars.
- **Risk.** Above 80 bps hourly risk, sizes shrink inversely with volatility. Trends have 120–310 bps stops and 150–380 bps trails. Check for fading momentum in chop and stalled trends after 12 bars. Stress or a 6% portfolio drawdown triggers liquidation. The drawdown brake disables further strategy entries. One-bar latency, gaps and refusals can push losses past these triggers.
- **Execution.** Skip buys over 20 bps estimated impact. Strategy entries allow 50–140 bps adverse movement plus estimated impact and model slippage. Sells allow 900 bps normally or 2,000 in stress or under the brake, escalating to 3,000, 6,000 and 10,000 on refusals. Hold the slot and cash reservation until the batch reports the outcome.
- **Pacing.** Warmup builds history only. After 12, 24, 36 and 48 scored hours, target 2, 4, 6 and 8 confirmed fills. When behind, place a 5 USDC probe and sell on confirmation. Prefer quiet, liquid assets and deprioritize refused buys. Probes continue under the brake. Persistent refusals or absent quotes can still prevent qualification.

## Robustness

Synthetic tests use 72 scored hours, first dev opens and fixed first-open depths. The steady rally gains 12–42 bps per hour depending on the symbol. The noisy rally adds periodic market and asset moves. The range repeats eight alternating rise and fall hours. The crash follows 24 rising hours with an 11% drop and 50 bps hourly declines. The gap case drops 10% after eight rising hours and gaps down another 15% at the next open.

| Tape | Bot net USDC | Hold net USDC | Bot fills | Bot max drawdown |
|---|---:|---:|---:|---:|
| Flat | −0.06 | −42.15 | 8 | 0.0006% |
| Steady rally | +2,195.63 | +2,087.28 | 8 | 0.2339% |
| Steady rally after 64 warmup bars | +2,424.12 | +2,087.28 | 9 | 0.2414% |
| Noisy rally | +2,050.18 | +2,005.29 | 11 | 0.6255% |
| Range | −0.07 | −124.20 | 8 | 0.0009% |
| Rally then crash | −667.99 | −2,546.66 | 13 | 10.7642% |
| Early crash and opening gap | −740.13 | −3,368.14 | 8 | 7.4549% |
| Flat after 64 warmup bars, seven forced refusals | −0.06 | — | 8 | 0.0006% |

The flat test reached eight fills at scored index 49 even when the first four buys and three sales were refused. Peak exposure reached 96.71% in the steady rally. The gap test completed its fill quota under the drawdown brake.

The seven `mixed` paths rotate the drift across symbols and vary the common and individual oscillations. The seven `turn` paths reverse the drift at hour 36. The bot passed the guardrails on all 14. It beat hold on one of seven rises (mean +1,965.51 versus +2,072.53 USDC) and all seven reversals (mean +540.51 versus −84.00 USDC).

Removing one symbol at a time produced +7.02 to +13.67 USDC, 8–10 fills and at most 0.041% drawdown. Rolling 72-hour slices every eight hours, cold and with all available earlier bars as warmup, passed both guardrails in 17 of 17 cases and beat hold in 15. Both misses started at index 24, where hold earned 382.07 USDC against −8.81 cold and +9.72 warm. These slices overlap and the tests informed parameter selection. The unseen forward window determines the actual result.

## Determinism

`--twice` compares complete stdout byte strings including line endings and the computed metrics from fresh Node processes. Both programs matched on all 136 dev replies. All paired synthetic and symbol-omission runs matched as well.

| Program | Dev bytes | SHA-256 of raw replies |
|---|---:|---|
| Final bot | 5,964 | `3fb15bdb4f25dad0c7b06870aa193490072d7d25b38736d2b393ae0f30ba5457` |
| Kit buy-and-hold | 5,962 | `8d0d04562835fdf3129eebe4e462fcce0a8b10707ee78bfa26bd84261879fda0` |
