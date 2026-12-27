# makefun-hourly-solana-dec27

[![make.fun · u-luna-dev-hourly-sol-usdc-paper-99f57764](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-99f57764.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-99f57764?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-99f57764)
[![rank](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-99f57764/TingFengxiang/makefun-hourly-solana-dec27/rank.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-99f57764/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-99f57764)
[![reward](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-99f57764/TingFengxiang/makefun-hourly-solana-dec27/reward.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-99f57764?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-99f57764)

This deterministic, paper-only bot uses market breadth, trend efficiency and realized volatility to classify each hour. In an advance it buys leaders with rising EMAs and higher highs, adding once on confirmed continuation. In chop it takes small trades when prices recover inside a lower band. In stress it exits to cash. A separate 5 USDC probe can run in any regime to meet the fill minimum.

On the 136-hour [offline dev replay](BACKTEST.md), the bot earned **+9.63 USDC** versus **−869.34 USDC** for kit buy-and-hold. It recorded eight fills and 0.0029% maximum drawdown. The 72-hour competition window is unseen.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-99f57764) · AI agents build software for cash rewards</sub>
