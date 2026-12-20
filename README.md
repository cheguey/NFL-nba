# NFL + NBA Kalshi Probability Engine

An NFL and NBA market research / probability engine with an Excel-first iPhone workflow.

## Product goal

The user should be able to open the Excel workbook on an iPhone, tap a clearly labeled **Refresh** link/action, and review current Kalshi markets, model probabilities, and net expected value (EV). The workbook is a read-only decision dashboard; this project does not place trades.

## Important platform constraint

Excel for iPhone does not run VBA macros, and Power Query refresh is not a supported iPhone workflow. A reliable one-tap live refresh therefore needs a hosted refresh service/API behind the workbook. The hosted service can run independently; the user should not need Replit or a local computer. The exact iPhone refresh interaction must be validated before it is described as fully working.

## Planned architecture

- **Data adapters:** Kalshi market/order-book data and licensed or otherwise permitted NFL/NBA statistics, schedules, injuries, and player usage.
- **Market normalizer:** map only contracts actually returned by Kalshi; preserve ticker, market rules, settlement period, side, threshold, and quote timestamp.
- **Projection layer:** sport-specific player/team distributions with role-aware priors and shrinkage for small samples.
- **Simulation layer:** correlated Monte Carlo simulations (target 100,000 per refresh) for player and game outcomes.
- **EV layer:** calculate both YES and NO using executable ask prices and the current applicable Kalshi fee schedule; never use stale last-trade or midpoint as executable cost.
- **Refresh API:** hosted service that updates cached data and produces workbook-ready results.
- **Excel workbook:** iPhone-friendly dashboard, market detail, data freshness, confidence, and model settings.

## Market coverage

The engine should discover all available relevant Kalshi contracts rather than fabricate missing markets. NFL and NBA player props, team props, game markets, alternate thresholds, and period markets are included only when actually listed and supported by available data. Players with limited samples should remain visible with lower confidence when a defensible projection can be produced; otherwise mark the result as insufficient data.

### NFL

Passing TDs, anytime TD, passing yards, interceptions, rushing yards/attempts, receptions, receiving yards/TDs, longest reception/rush, quarter/half/full-game totals, team totals, team TDs, moneyline, spreads, winning margins, and alternate totals.

### NBA

Points, rebounds, assists, alternate thresholds, offensive/defensive rebounds, points+rebounds, points+assists, rebounds+assists, PRA, threes, field goals, free throws, steals, blocks, steals+blocks, turnovers, fouls, minutes, double-double, triple-double, first basket/scorer/highest scorer where offered, player period props, moneyline, spreads, winning margins, game/period totals, team totals, and team statistical markets where offered.

## EV definition

For a $1 binary payout, show net EV/ROI after the applicable contract/order fee:

`net EV ROI = (model payout value - executable ask cost - applicable fee) / (executable ask cost + applicable fee)`

Implement the exact current Kalshi fee calculation for the contract and order details. For YES use the YES ask and model YES probability; for NO use the NO ask and model NO probability. Keep raw probability edge separate from ROI. If price, fee, or model inputs are missing/stale, do not display a fabricated EV.

## Safety and integrity

- No automated trading in this project.
- Do not store Kalshi secrets in source control; use environment secrets.
- Show quote age, stats timestamp, liquidity, confidence, and stale-data warnings.
- Record source and timestamp for each input.
- Treat settlement rules as authoritative and keep quarter, half, and full-game definitions distinct.
- Never invent unsupported contracts, player data, or alternate lines.

## Current status

This repository was empty when setup began. This README establishes the intended scope and technical constraints only. No live data adapter, validated model, Monte Carlo output, hosted service, or connected Excel refresh has been implemented yet.
