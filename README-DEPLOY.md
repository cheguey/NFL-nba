# Deploy the live market-data refresh service

This is the first deployable slice: it reads currently open Kalshi markets, filters NFL/NBA-labelled contracts, and serves JSON plus an Excel download. It deliberately does not invent model probabilities or EV.

## Deploy through Cloudflare

1. In Cloudflare, open **Workers & Pages**.
2. Choose **Create application** → **Connect to Git**.
3. Authorize GitHub and select `cheguey/NFL-nba`.
4. Set the production branch to `main`.
5. Set the build command to `npm install`.
6. Set the deploy command to `npx wrangler deploy`.
7. Save and deploy.

The repository includes `wrangler.toml`; no Kalshi secret is required for public market reads.

## Smoke tests after deployment

Open the deployed Worker URL with:
- `/health` — service status
- `/api/markets` — JSON market feed
- `/download.xlsx` — current Excel workbook download

A successful response from `/health` alone does not prove Kalshi connectivity. Verify that `/api/markets` returns a JSON count and that `/download.xlsx` downloads a valid workbook.

## Current limitations

- Kalshi contract discovery is based on labels in market metadata; confirm returned coverage before relying on it.
- Player/game projections, correlated Monte Carlo, exact fee-aware EV, and injury/stat adapters are not included yet.
- If Kalshi's API schema or host changes, update `KALSHI_API_BASE` in Worker variables.
- No orders are placed.
