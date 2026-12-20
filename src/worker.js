import * as XLSX from "xlsx";

const SPORTS = ["NFL", "NBA"];
const API_BASE_DEFAULT = "https://api.elections.kalshi.com/trade-api/v2";

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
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

function seriesPriority(s) {
  const text = [s.ticker, s.title, s.category, ...(Array.isArray(s.tags) ? s.tags : [])]
    .filter(Boolean).join(" ").toUpperCase();
  let score = 0;
  if (/PLAYER|PASSING|RUSHING|RECEIVING|REBOUNDS?|ASSISTS?|POINTS|THREES|3PT|STEALS|BLOCKS|TURNOVERS|PRA|P\+R|P\+A|R\+A/.test(text)) score += 100;
  if (/GAME|MATCHUP|MONEYLINE|SPREAD|TOTAL|TEAMPTS|TEAM.?TOTAL|QUARTER|HALF|1Q|2Q|3Q|4Q|1H|2H/.test(text)) score += 60;
  if (/ALT|ALTERNATE|MARGIN|WINNER|TO.?SCORE/.test(text)) score += 25;
  if (/ALL.?STAR|MVP|AWARD|DRAFT|CHAMPION|SEASON.?WINS|PLAYOFF/.test(text)) score -= 80;
  if (/TIE|HIGHEST.?SCORING.?TEAM/.test(text)) score -= 30;
  return score;
}

function selectSportsSeries(series) {
  return (Array.isArray(series) ? series : [])
    .filter(s => sportFromTicker(s.ticker))
    .map(s => ({
      ticker: s.ticker,
      title: s.title ?? "",
      sport: sportFromTicker(s.ticker),
      priority: seriesPriority(s),
    }))
    .sort((a, b) => b.priority - a.priority || a.ticker.localeCompare(b.ticker));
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
  const maxAttempts = 6;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let response;
    try {
      response = await fetch(url, { headers: { accept: "application/json" } });
    } catch (error) {
      if (attempt === maxAttempts - 1) throw new Error(`Kalshi network request failed: ${error.message}`);
      await sleep(Math.min(1000 * (2 ** attempt), 10000));
      continue;
    }
    if (response.ok) return response.json();
    const retryAfter = response.headers.get("Retry-After");
    if (response.status === 429 && attempt < maxAttempts - 1) {
      const seconds = Number(retryAfter);
      const dateDelay = Number.isNaN(seconds) && retryAfter ? Date.parse(retryAfter) - Date.now() : NaN;
      const requestedDelay = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : dateDelay;
      const backoff = Math.min(1000 * (2 ** attempt), 10000);
      await sleep(Math.min(15000, Math.max(backoff, Number.isFinite(requestedDelay) && requestedDelay > 0 ? requestedDelay : 0)));
      continue;
    }
    throw new Error(`Kalshi returned HTTP ${response.status} for ${new URL(String(url), "https://api.elections.kalshi.com").pathname}${retryAfter ? ` (Retry-After: ${retryAfter})` : ""} after ${attempt + 1} attempt(s)`);
  }
  throw new Error("Kalshi request failed after six attempts");
}

async function fetchSeriesMarkets(base, seriesTicker) {
  let cursor;
  const rows = [];
  let pagesFetched = 0;
  for (let page = 0; page < 2; page++) {
    const url = new URL(base + "/markets");
    url.searchParams.set("status", "open");
    url.searchParams.set("limit", "1000");
    url.searchParams.set("series_ticker", seriesTicker);
    if (cursor) url.searchParams.set("cursor", cursor);
    const payload = await getJson(url);
    const markets = Array.isArray(payload.markets) ? payload.markets : [];
    rows.push(...markets);
    pagesFetched++;
    cursor = payload.cursor || null;
    if (!cursor || markets.length === 0) break;
  }
  return { rows, pagesFetched, hasMore: Boolean(cursor) };
}

async function fetchMarkets(env, batch = 0) {
  const base = (env.KALSHI_API_BASE || API_BASE_DEFAULT).replace(/\/$/, "");
  const seriesPayload = await getJson(base + "/series?category=Sports");
  const series = selectSportsSeries(seriesPayload.series);
  if (!series.length) {
    const sample = (Array.isArray(seriesPayload.series) ? seriesPayload.series : [])
      .slice(0, 12).map(s => ({ ticker: s.ticker, title: s.title, category: s.category }));
    throw new Error("Sports series discovery returned no KXNFL/KXNBA series. Series sample: " + JSON.stringify(sample));
  }

  // Each request processes 20 series and up to two market pages per series.
  // The refresh page calls batches sequentially to stay below Worker subrequest limits.
  const batchSize = 20;
  const batchCount = Math.ceil(series.length / batchSize);
  const selectedSeries = series.slice(batch * batchSize, (batch + 1) * batchSize);
  const all = [];
  const seriesCounts = {};
  const pagination = {};
  for (let i = 0; i < selectedSeries.length; i++) {
    const item = selectedSeries[i];
    if (i > 0) await sleep(400);
    const result = await fetchSeriesMarkets(base, item.ticker);
    seriesCounts[item.ticker] = result.rows.length;
    pagination[item.ticker] = { pages_fetched: result.pagesFetched, more_available: result.hasMore };
    all.push(...result.rows);
  }
  const unique = new Map();
  for (const market of all) if (market.ticker) unique.set(market.ticker, market);
  return {
    markets: [...unique.values()].map(normalize).filter(m => SPORTS.includes(m.sport)),
    diagnostics: {
      sports_series_found: series.length,
      sports_series_fetched: selectedSeries.length,
      sports_series_deferred: Math.max(0, series.length - ((batch + 1) * batchSize)),
      batch,
      batch_size: batchSize,
      batch_count: batchCount,
      series_tickers: selectedSeries.map(s => s.ticker),
      markets_by_series: seriesCounts,
      pagination,
      raw_market_count: all.length,
    },
  };
}

async function cachedFetchMarkets(env, origin, batch = 0) {
  const cache = caches.default;
  const cacheKey = new Request(origin + "/__internal/kalshi-markets-cache-v4?batch=" + batch);
  const cached = await cache.match(cacheKey);
  if (cached) return cached.json();

  const result = await fetchMarkets(env, batch);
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
    ["Sport", "Market", "Ticker", "Kalshi link", "YES bid", "YES ask", "NO bid", "NO ask", "Last", "Volume", "Open interest", "Close time", "Model YES", "Model NO", "Net EV YES", "Net EV NO", "Model status"]
  ];
  for (const m of markets) dashboard.push([
    m.sport, m.title, m.ticker, { t: "s", v: "Open on Kalshi", l: { Target: `https://kalshi.com/markets/${m.ticker}` } },
    m.yes_bid, m.yes_ask, m.no_bid, m.no_ask, m.last_price, m.volume, m.open_interest, m.close_time, null, null, null, null, m.model_status
  ]);
  const ws = XLSX.utils.aoa_to_sheet(dashboard);
  ws["!cols"] = [ {wch:8},{wch:55},{wch:32},{wch:18}, ...Array.from({length:7},()=>({wch:12})), {wch:22}, ...Array.from({length:5},()=>({wch:14})), {wch:48} ];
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
    if (url.pathname === "/refresh" && request.method === "GET") return new Response("<!doctype html><html><head><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>NFL + NBA Kalshi Excel</title><style>body{font:16px -apple-system,Arial;margin:24px;line-height:1.45}button{font-size:18px;padding:14px 20px;border:0;border-radius:10px;background:#1769aa;color:white}button:disabled{opacity:.6}#status{margin-top:18px;white-space:pre-wrap}</style></head><body><h2>NFL + NBA Kalshi Excel</h2><p>Collects all available market batches and builds one Excel workbook. Keep this page open until the download starts.</p><button id=\"go\">Refresh and download Excel</button><div id=\"status\">Ready.</div><script>const b=document.getElementById(\"go\"),s=document.getElementById(\"status\");const wait=ms=>new Promise(r=>setTimeout(r,ms));async function getBatch(i){let last;for(let attempt=0;attempt<4;attempt++){try{const r=await fetch(new URL(\"/api/markets?batch=\"+i+\"&attempt=\"+attempt,location.href).toString(),{cache:\"no-store\"});const raw=await r.text();let d;try{d=JSON.parse(raw)}catch(e){throw Error(\"Batch \"+(i+1)+\": server returned an unreadable response (HTTP \"+r.status+\")\")}if(!r.ok||d.error)throw Error(d.detail||d.error||(\"HTTP \"+r.status));if(!d.diagnostics||!Array.isArray(d.markets))throw Error(\"Batch \"+(i+1)+\": response was missing market data\");return d}catch(e){last=e;if(attempt<3){s.textContent=\"Batch \"+(i+1)+\" had a temporary error. Retrying (\"+(attempt+1)+\"/3)...\";await wait(1200*Math.pow(2,attempt));}}}throw Error(\"Batch \"+(i+1)+\" failed after 4 attempts: \"+(last?.stack||last?.message||String(last)))}b.onclick=async()=>{b.disabled=true;let all=[];try{s.textContent=\"Discovering batches...\";const first=await getBatch(0);const total=first.diagnostics.batch_count;if(!Number.isInteger(total)||total<1)throw Error(\"Server returned an invalid batch count\");for(let i=0;i<total;i++){s.textContent=\"Downloading batch \"+(i+1)+\" of \"+total+\"...\";const d=i===0?first:await getBatch(i);all.push(...d.markets);}const map=new Map();for(const m of all)if(m.ticker)map.set(m.ticker,m);all=[...map.values()];s.textContent=\"Building Excel from \"+all.length.toLocaleString()+\" unique markets...\";s.textContent=\"Sending \"+all.length.toLocaleString()+\" markets to Excel exporter...\";const form=document.createElement(\"form\");form.method=\"POST\";form.action=new URL(\"/export.xlsx\",location.href).href;form.style.display=\"none\";const field=document.createElement(\"input\");field.type=\"hidden\";field.name=\"markets\";field.value=JSON.stringify(all);form.appendChild(field);document.body.appendChild(form);form.submit();s.textContent=\"Excel export submitted. Safari should open or download NFL-NBA-Kalshi-Live.xlsx.\";}catch(e){s.textContent=\"Refresh failed: \"+(e?.message||String(e))+\" — tap refresh to try again.\";}finally{b.disabled=false;}};</script></body></html>"", { headers: { "content-type": "text/html; charset=utf-8", ...corsHeaders() } });
    if (url.pathname === "/export.xlsx" && request.method === "POST") {
      try {
        let body;
        const contentType = request.headers.get("content-type") || "";
        if (contentType.includes("application/x-www-form-urlencoded") || contentType.includes("multipart/form-data")) {
          const form = await request.formData();
          body = { markets: JSON.parse(String(form.get("markets") || "[]")) };
        } else {
          body = await request.json();
        }
        if (!Array.isArray(body.markets)) return json({ error: "Invalid export", detail: "Expected markets array" }, 400);
        const markets = body.markets.filter(m => m && m.ticker && SPORTS.includes(m.sport));
        const data = workbookBuffer(markets, new Date().toISOString());
        return new Response(data, { headers: { ...corsHeaders(), "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": "attachment; filename=NFL-NBA-Kalshi-Live.xlsx", "cache-control": "no-store" } });
      } catch (error) { return json({ error: "Export failed", detail: error.message }, 400); }
    }

    if (url.pathname === "/" || url.pathname === "/health") {
      return json({ service: "NFL + NBA Kalshi refresh", build: "location-origin-export-fix", status: "online", endpoints: ["/refresh", "/api/markets", "/download.xlsx"], note: "Market quotes only; probability and EV model is not yet validated." });
    }
    if (url.pathname === "/api/markets" || url.pathname === "/download.xlsx") {
      try {
        const requestedBatch = Number.parseInt(url.searchParams.get("batch") || "0", 10);
        const batch = Number.isFinite(requestedBatch) ? Math.max(0, Math.min(999, requestedBatch)) : 0;
        const result = await cachedFetchMarkets(env, url.origin, batch);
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

export { classifyMarket, normalize, selectSportsSeries, sportFromTicker, seriesPriority };
