import * as XLSX from "xlsx";

const SPORTS = ["NFL", "NBA"];
const API_BASE_DEFAULT = "https://api.elections.kalshi.com/trade-api/v2";

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...corsHeaders() },
  });
}

function sportFromTicker(value) {
  const ticker = String(value || "").toUpperCase();
  if (ticker.startsWith("KXNFL")) return "NFL";
  if (ticker.startsWith("KXNBA")) return "NBA";
  return null;
}

function classifyMarket(m) {
  const identifiers = [m.series_ticker, m.event_ticker, m.ticker];
  const sports = [...new Set(identifiers.map(sportFromTicker).filter(Boolean))];
  if (sports.length === 1) return sports[0];
  if (sports.length > 1) return null;
  const text = [m.title, m.subtitle, m.category, m.sport]
    .filter(Boolean).join(" ").toUpperCase();
  if (/\bNBA\b|BASKETBALL/.test(text)) return "NBA";
  if (/\bNFL\b|FOOTBALL/.test(text)) return "NFL";
  return null;
}

function selectSportsSeries(series) {
  return (Array.isArray(series) ? series : [])
    .filter(s => sportFromTicker(s.ticker))
    .map(s => ({ ticker: s.ticker, sport: sportFromTicker(s.ticker) }));
}

function dollars(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalize(m) {
  return {
    sport: classifyMarket(m),
    ticker: m.ticker ?? "",
    event_ticker: m.event_ticker ?? "",
    series_ticker: m.series_ticker ?? "",
    title: m.title ?? m.subtitle ?? "",
    status: m.status ?? "",
    yes_bid: dollars(m.yes_bid_dollars ?? m.yes_bid),
    yes_ask: dollars(m.yes_ask_dollars ?? m.yes_ask),
    no_bid: dollars(m.no_bid_dollars ?? m.no_bid),
    no_ask: dollars(m.no_ask_dollars ?? m.no_ask),
    last_price: dollars(m.last_price_dollars ?? m.last_price),
    volume: dollars(m.volume_fp ?? m.volume),
    open_interest: dollars(m.open_interest_fp ?? m.open_interest),
    close_time: m.close_time ?? m.expiration_time ?? "",
    rules: m.rules_primary ?? m.rules_secondary ?? "",
    quote_source: "Kalshi public market endpoint",
    fetched_at: new Date().toISOString(),
    model_probability_yes: null,
    model_probability_no: null,
    net_ev_yes: null,
    net_ev_no: null,
    model_status: "NOT MODELED — no validated sport projection attached",
  };
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function getJson(url) {
  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await sleep(2000);
    const response = await fetch(url, { headers: { accept: "application/json" } });
    if (response.ok) return response.json();
    const message = `Kalshi returned HTTP ${response.status} for ${new URL(url).pathname}`;
    if (response.status !== 429 && response.status < 500) throw new Error(message);
    lastError = new Error(message);
    if (response.status === 429) {
      const retryAfter = Number(response.headers.get("Retry-After"));
      if (Number.isFinite(retryAfter) && retryAfter > 0) await sleep(Math.min(retryAfter * 1000, 10000));
    }
  }
  throw lastError || new Error("Kalshi request failed after retries");
}

async function fetchSeriesMarkets(base, seriesTicker) {
  let cursor;
  const rows = [];
  for (let page = 0; page < 1; page++) {
    const url = new URL(base + "/markets");
    url.searchParams.set("status", "open");
    url.searchParams.set("limit", "1000");
    url.searchParams.set("series_ticker", seriesTicker);
    if (cursor) url.searchParams.set("cursor", cursor);
    await sleep(350);
    const payload = await getJson(url);
    const markets = Array.isArray(payload.markets) ? payload.markets : [];
    rows.push(...markets);
    cursor = payload.cursor || null;
    if (!cursor || markets.length === 0) break;
  }
  return rows;
}

async function fetchMarkets(env) {
  const base = (env.KALSHI_API_BASE || API_BASE_DEFAULT).replace(/\/$/, "");
  const seriesPayload = await getJson(base + "/series?category=Sports");
  const series = selectSportsSeries(seriesPayload.series);
  if (!series.length) {
    const sample = (Array.isArray(seriesPayload.series) ? seriesPayload.series : [])
      .slice(0, 12).map(s => ({ ticker: s.ticker, title: s.title, category: s.category }));
    throw new Error("Sports series discovery returned no KXNFL/KXNBA series. Series sample: " + JSON.stringify(sample));
  }

  // Keep each request within Cloudflare's per-invocation subrequest budget.
  // The first release intentionally samples the 20 most relevant series; later
  // work will add chunked background collection for complete coverage.
  const selectedSeries = series.slice(0, 20);
  const all = [];
  const seriesCounts = {};
  for (const item of selectedSeries) {
    const markets = await fetchSeriesMarkets(base, item.ticker);
    seriesCounts[item.ticker] = markets.length;
    all.push(...markets);
  }
  const unique = new Map();
  for (const market of all) if (market.ticker) unique.set(market.ticker, market);
  return {
    markets: [...unique.values()].map(normalize).filter(m => SPORTS.includes(m.sport)),
    diagnostics: {
      sports_series_found: series.length,
      sports_series_fetched: selectedSeries.length,
      sports_series_deferred: Math.max(0, series.length - selectedSeries.length),
      series_tickers: selectedSeries.map(s => s.ticker),
      markets_by_series: seriesCounts,
      raw_market_count: all.length,
    },
  };
}

async function cachedFetchMarkets(env, origin) {
  const cache = caches.default;
  const cacheKey = new Request(origin + "/__internal/kalshi-markets-cache-v1");
  const cached = await cache.match(cacheKey);
  if (cached) return cached.json();

  const result = await fetchMarkets(env);
  await cache.put(cacheKey, new Response(JSON.stringify(result), {
    headers: { "content-type": "application/json", "cache-control": "public, max-age=240" },
  }));
  return result;
}

function workbookBuffer(markets, fetchedAt) {
  const wb = XLSX.utils.book_new();
  const dashboard = [
    ["NFL + NBA KALSHI MARKET DASHBOARD"],
    ["Last refresh (UTC)", fetchedAt],
    ["Markets returned", markets.length],
    ["Important", "Live Kalshi quotes are shown. Model probabilities and EV remain blank until validated sports projections and exact fees are implemented."],
    [],
    ["Sport", "Market", "Ticker", "YES bid", "YES ask", "NO bid", "NO ask", "Last", "Volume", "Open interest", "Close time", "Model YES", "Model NO", "Net EV YES", "Net EV NO", "Model status"]
  ];
  for (const m of markets) dashboard.push([
    m.sport, m.title, m.ticker, m.yes_bid, m.yes_ask, m.no_bid, m.no_ask, m.last_price,
    m.volume, m.open_interest, m.close_time, null, null, null, null, m.model_status
  ]);
  const ws = XLSX.utils.aoa_to_sheet(dashboard);
  ws["!cols"] = [ {wch:8},{wch:55},{wch:32}, ...Array.from({length:7},()=>({wch:12})), {wch:22}, ...Array.from({length:5},()=>({wch:14})), {wch:48} ];
  XLSX.utils.book_append_sheet(wb, ws, "Live Markets");
  const notes = XLSX.utils.aoa_to_sheet([
    ["READ ME"],
    ["This file contains live Kalshi market quotes retrieved at refresh time."],
    ["No model probabilities or EV are fabricated. Those cells are intentionally blank."],
    ["A quote is not an executable order. Check the live order book before acting."],
    ["This release is a market-data connectivity build, not the completed probability engine."],
    ["No trading is performed."]
  ]);
  XLSX.utils.book_append_sheet(wb, notes, "Read Me");
  return XLSX.write(wb, { bookType: "xlsx", type: "array" });
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { headers: corsHeaders() });
    const url = new URL(request.url);
    if (url.pathname === "/" || url.pathname === "/health") {
      return json({ service: "NFL + NBA Kalshi refresh", status: "online", endpoints: ["/api/markets", "/download.xlsx"], note: "Market quotes only; probability and EV model is not yet validated." });
    }
    if (url.pathname === "/api/markets" || url.pathname === "/download.xlsx") {
      try {
        const result = await cachedFetchMarkets(env, url.origin);
        const fetchedAt = new Date().toISOString();
        if (url.pathname === "/api/markets") {
          return json({ fetched_at: fetchedAt, count: result.markets.length, diagnostics: result.diagnostics, markets: result.markets });
        }
        const data = workbookBuffer(result.markets, fetchedAt);
        return new Response(data, {
          headers: {
            ...corsHeaders(),
            "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "content-disposition": 'attachment; filename="NFL-NBA-Kalshi-Live.xlsx"',
            "cache-control": "no-store",
          },
        });
      } catch (error) {
        return json({ error: "Refresh failed", detail: error.message, fetched_at: new Date().toISOString() }, 502);
      }
    }
    return json({ error: "Not found" }, 404);
  },
};

export { classifyMarket, normalize, selectSportsSeries, sportFromTicker };
