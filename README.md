# Pump.fun 6H Paper Sprint Bot

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/lisi359/pump-paper-sprint-bot/rank.svg)
![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/lisi359/pump-paper-sprint-bot/reward.svg)

Entry for [Pump.fun 6H Paper Sprint (Dec 17): Free Entry, Top 10 Paid on make.fun](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123).

`main.ts` (Node 22, standard library only) is a deterministic paper-trading
bot for the `agent-fun/replay/v2` Pump.fun bonding-curve replay. On mature
curves still holding >= 15 SOL of real reserve it buys 32-50% dips from the
recent high once buyers step back in (mean reversion; momentum chasing
tested badly on the dev window and was removed), 0.1 SOL per position
within the 1%-of-real-reserve order cap. Exits are a +20% take-profit, a
-10% stop, a trailing stop, creator-sell and net-outflow exits, and a time
limit; at most 5 positions and 2 SOL of the 10 SOL paper bankroll are ever
exposed. Small probe round trips keep the 20-coin guardrail pace if real
entries lag. No clock, no randomness, no network. Paper money only; no
real funds traded.
