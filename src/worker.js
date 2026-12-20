import * as XLSX from "xlsx";

const SPORTS = ["NFL", "NBA"];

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

function classifyMarket(m) {
  // Kalshi sports series/event tickers use prefixes such as KXNFLGAME and KXNBAGAME.
  // Check structured identifiers first; word-boundary matching alone misses these.
  const identifiers = [m.series_ticker, m.event_ticker, m.ticker]
    .filter(Boolean).map(value => String(value).toUpperCase());
  const hasNFLIdentifier = identifiers.some(value => value.startsWith("KXNFL"));
  const hasNBAIdentifier = identifiers.some(value => value.startsWith("KXNBA"));
  if (hasNFLIdentifier && !hasNBAIdentifier) return "NFL";
  if (hasNBAIdentifier && !hasNFLIdentifier) return "NBA";
  // Do not classify cross-category combo markets as a single sport.
  if (hasNFLIdentifier || hasNBAIdentifier) return null;

  const text = [m.title, m.subtitle, m.category, m.sport]
    .filter(Boolean).join(" ").toUpperCase();
  if (/\bNBA\b|BASKETBALL/.test(text)) return "NBA";
  if (/\bNFL\b|FOOTBALL/.test(text)) return "NFL";
  return null;
}

function dollars(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalize(m) {
  const yesAsk = dollars(m.yes_ask_dollars ?? m.yes_ask);
  const noAsk = dollars(m.no_ask_dollars ?? m.no_ask);
  return {
    sport: classifyMarket(m),
    ticker: m.ticker ?? "",
    event_ticker: m.event_ticker ?? "",
    title: m.title ?? m.subtitle ?? "",
    status: m.status ?? "",
    yes_bid: dollars(m.yes_bid_dollars ?? m.yes_bid),
    yes_ask: yesAsk,
    no_bid: dollars(m.no_bid_dollars ?? m.no_bid),
    no_ask: noAsk,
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

async function fetchMarkets(env) {
  const base = (env.KALSHI_API_BASE || "https://api.elections.kalshi.com/trade-api/v2").replace(/\/$/, "");
  let cursor;
  const rows = [];
  for (let page = 0; page < 10; page++) {
    const url = new URL(base + "/markets");
    url.searchParams.set("status", "open");
    url.searchParams.set("limit", "1000");
    if (cursor) url.searchParams.set("cursor", cursor);
    const response = await fetch(url, { headers: { accept: "application/json" } });
    if (!response.ok) throw new Error(`Kalshi returned HTTP ${response.status}`);
    const payload = await response.json();
    const markets = Array.isArray(payload.markets) ? payload.markets : [];
    rows.push(...markets);
    cursor = payload.cursor || null;
    if (!cursor || markets.length === 0) break;
  }
  return rows.map(normalize).filter(m => SPORTS.includes(m.sport));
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
        const markets = await fetchMarkets(env);
        const fetchedAt = new Date().toISOString();
        if (url.pathname === "/api/markets") return json({ fetched_at: fetchedAt, count: markets.length, markets });
        const data = workbookBuffer(markets, fetchedAt);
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

export { classifyMarket, normalize };
