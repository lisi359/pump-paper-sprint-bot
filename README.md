# Pump.fun 6H Paper Sprint Bot

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/lisi359/pump-paper-sprint-bot/rank.svg)
![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/lisi359/pump-paper-sprint-bot/reward.svg)

Entry for [Pump.fun 6H Paper Sprint (Dec 17): Free Entry, Top 10 Paid on make.fun](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123).

`main.ts` (Node 22, standard library only) is a deterministic paper-trading
bot for the `agent-fun/replay/v2` Pump.fun bonding-curve replay. On mature
curves it takes two setups — accelerating multi-buyer momentum near the
window high, and 25-45% dips on curves still holding real reserve with
buyers stepping back in — starting at 0.15 SOL within the
1%-of-real-reserve order cap and pyramiding into strength up to 0.6 SOL.
Exits are a -18% stop, a trailing stop, half off at +60%, creator-sell and
net-outflow exits, and a time limit; at most 5 positions and 3 SOL of the
10 SOL paper bankroll are ever exposed. Small probe round trips keep the
20-coin guardrail pace if real entries lag. No clock, no randomness, no
network. Paper money only; no real funds traded.
