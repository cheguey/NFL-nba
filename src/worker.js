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
  const maxAttempts = 3;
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
  throw new Error("Kalshi request failed after three attempts");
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

  // Keep each Worker invocation safely below Cloudflare's subrequest ceiling,
  // including bounded retries and up to two market pages per series.
  const batchSize = 6;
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
  const cacheKey = new Request(origin + "/__internal/kalshi-markets-cache-v5?batch=" + batch);
  const cached = await cache.match(cacheKey);
  if (cached) return cached.json();

  const result = await fetchMarkets(env, batch);
  await cache.put(cacheKey, new Response(JSON.stringify(result), {
    headers: { "content-type": "application/json", "cache-control": "public, max-age=240" },
  }));
  return result;
}


async function ensureD1(db) {
  await db.prepare("CREATE TABLE IF NOT EXISTS kalshi_refresh_meta (id INTEGER PRIMARY KEY CHECK (id = 1), series_json TEXT NOT NULL, batch_size INTEGER NOT NULL, batch_count INTEGER NOT NULL, completed_json TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS kalshi_markets (ticker TEXT PRIMARY KEY, sport TEXT NOT NULL, payload TEXT NOT NULL, fetched_at TEXT NOT NULL)").run();
}

async function readRefreshMeta(db) {
  const row = await db.prepare("SELECT * FROM kalshi_refresh_meta WHERE id = 1").first();
  if (!row) return null;
  return { ...row, series: JSON.parse(row.series_json), completed: JSON.parse(row.completed_json || "[]") };
}

async function startD1Refresh(env) {
  const db = env.KALSHI_DB;
  if (!db) throw new Error("D1 binding KALSHI_DB is missing. Check Worker bindings and wrangler.toml.");
  await ensureD1(db);
  const existing = await readRefreshMeta(db);
  if (existing && existing.completed.length < existing.batch_count) {
    return { resumed: true, batch_size: existing.batch_size, batch_count: existing.batch_count, completed: existing.completed.length, remaining: existing.batch_count - existing.completed.length };
  }
  const base = (env.KALSHI_API_BASE || API_BASE_DEFAULT).replace(/\/$/, "");
  const payload = await getJson(base + "/series?category=Sports");
  const series = selectSportsSeries(payload.series);
  if (!series.length) throw new Error("No NFL/NBA series were found in the Kalshi catalog.");
  const batchSize = 1;
  const batchCount = Math.ceil(series.length / batchSize);
  await db.prepare("DELETE FROM kalshi_markets").run();
  await db.prepare("INSERT INTO kalshi_refresh_meta (id, series_json, batch_size, batch_count, completed_json, updated_at) VALUES (1, ?, ?, ?, '[]', ?) ON CONFLICT(id) DO UPDATE SET series_json=excluded.series_json, batch_size=excluded.batch_size, batch_count=excluded.batch_count, completed_json='[]', updated_at=excluded.updated_at")
    .bind(JSON.stringify(series), batchSize, batchCount, new Date().toISOString()).run();
  return { resumed: false, batch_size: batchSize, batch_count: batchCount, completed: 0, remaining: batchCount };
}

async function processD1Batch(env, batch) {
  const db = env.KALSHI_DB;
  if (!db) throw new Error("D1 binding KALSHI_DB is missing.");
  await ensureD1(db);
  const meta = await readRefreshMeta(db);
  if (!meta) throw new Error("No refresh is initialized. Call /api/refresh/start first.");
  if (batch < 0 || batch >= meta.batch_count) throw new Error("Batch number is outside this refresh.");
  if (meta.completed.includes(batch)) return { batch, already_complete: true, completed: meta.completed.length, total: meta.batch_count, markets_saved: 0 };
  const item = meta.series[batch];
  const base = (env.KALSHI_API_BASE || API_BASE_DEFAULT).replace(/\/$/, "");
  const result = await fetchSeriesMarkets(base, item.ticker);
  const rows = result.rows.map(normalize).filter(m => SPORTS.includes(m.sport) && m.ticker);
  const stamp = new Date().toISOString();
  for (let offset = 0; offset < rows.length; offset += 40) {
    const slice = rows.slice(offset, offset + 40);
    const statements = slice.map(m => db.prepare("INSERT INTO kalshi_markets (ticker, sport, payload, fetched_at) VALUES (?, ?, ?, ?) ON CONFLICT(ticker) DO UPDATE SET sport=excluded.sport, payload=excluded.payload, fetched_at=excluded.fetched_at")
      .bind(m.ticker, m.sport, JSON.stringify(m), stamp));
    if (statements.length) await db.batch(statements);
  }
  const completed = [...new Set([...meta.completed, batch])].sort((a,b) => a-b);
  await db.prepare("UPDATE kalshi_refresh_meta SET completed_json = ?, updated_at = ? WHERE id = 1")
    .bind(JSON.stringify(completed), new Date().toISOString()).run();
  return { batch, series_ticker: item.ticker, pages_fetched: result.pagesFetched, more_available: result.hasMore, markets_saved: rows.length, completed: completed.length, total: meta.batch_count, remaining: meta.batch_count - completed.length };
}

async function d1RefreshStatus(env) {
  const db = env.KALSHI_DB;
  if (!db) throw new Error("D1 binding KALSHI_DB is missing.");
  await ensureD1(db);
  const meta = await readRefreshMeta(db);
  if (!meta) return { initialized: false, completed: 0, total: 0, markets_saved: 0 };
  const count = await db.prepare("SELECT COUNT(*) AS n FROM kalshi_markets").first();
  return { initialized: true, completed: meta.completed.length, total: meta.batch_count, remaining: meta.batch_count - meta.completed.length, batch_size: meta.batch_size, markets_saved: count?.n || 0, updated_at: meta.updated_at, finished: meta.completed.length === meta.batch_count };
}

async function d1Markets(env, limit = 5000, offset = 0) {
  const db = env.KALSHI_DB;
  await ensureD1(db);
  const rows = await db.prepare("SELECT payload FROM kalshi_markets ORDER BY sport, ticker LIMIT ? OFFSET ?").bind(limit, offset).all();
  return (rows.results || []).map(row => JSON.parse(row.payload));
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
    if (url.pathname === "/manifest.webmanifest" && request.method === "GET") return new Response(JSON.stringify({name:"NFL + NBA Kalshi Refresh",short_name:"NFL NBA",start_url:"/refresh",display:"standalone",background_color:"#ffffff",theme_color:"#1769aa"}), {headers:{"content-type":"application/manifest+json; charset=utf-8","cache-control":"public, max-age=3600",...corsHeaders()}});
    if (url.pathname === "/refresh" && request.method === "GET") return new Response("<!doctype html><html><head><meta name=\"viewport\" content=\"width=device-width,initial-scale=1,viewport-fit=cover\"><meta name=\"apple-mobile-web-app-capable\" content=\"yes\"><meta name=\"apple-mobile-web-app-status-bar-style\" content=\"default\"><meta name=\"apple-mobile-web-app-title\" content=\"NFL NBA Kalshi\"><meta name=\"theme-color\" content=\"#1769aa\"><link rel=\"manifest\" href=\"/manifest.webmanifest\"><title>NFL + NBA Kalshi Excel</title><style>body{font:16px -apple-system,Arial;margin:24px;line-height:1.45}button{font-size:18px;padding:14px 20px;border:0;border-radius:10px;background:#1769aa;color:white;margin:6px 0}button:disabled{opacity:.5}#status{margin-top:18px;white-space:pre-wrap}</style></head><body><h2>NFL + NBA Kalshi Excel</h2><p>Refresh progress is saved on the server. You can leave and return; completed series are retained.</p><button id=\"go\">Start / Resume Refresh</button><div id=\"status\">Checking saved progress...</div><script>const b=document.getElementById(\"go\"),s=document.getElementById(\"status\"),wait=ms=>new Promise(r=>setTimeout(r,ms));async function call(path,method=\"GET\"){const r=await fetch(path,{method,cache:\"no-store\"});const t=await r.text();let d;try{d=JSON.parse(t)}catch(e){throw Error(\"Server returned unreadable response (HTTP \"+r.status+\")\")}if(!r.ok||d.error)throw Error(d.detail||d.error||(\"HTTP \"+r.status));return d}async function status(){return call(\"/api/refresh/status\")}async function run(){b.disabled=true;try{let st=await status();if(!st.initialized||st.finished){s.textContent=\"Preparing a fresh refresh...\";await call(\"/api/refresh/start\",\"POST\");st=await status()}s.textContent=\"Resuming: \"+st.completed+\" of \"+st.total+\" batches complete. \"+st.markets_saved+\" markets saved.\";while(st.remaining>0){let next=st.completed;for(let i=0;i<st.total;i++){if(i>=next){try{const d=await call(\"/api/refresh/batch?batch=\"+i,\"POST\");s.textContent=\"Saved \"+d.completed+\" of \"+d.total+\" series; \"+d.markets_saved+\" markets in latest series.\";break}catch(e){s.textContent=\"Series \"+(i+1)+\" paused: \"+e.message+\". Retrying in 3 seconds...\";await wait(3000);break}}}st=await status()}s.textContent=\"All series saved. Preparing Excel download...\";location.href=\"/download\";}catch(e){s.textContent=\"Refresh paused safely: \"+e.message+\". Tap Start / Resume Refresh to continue.\";}finally{b.disabled=false;}}b.onclick=run;status().then(st=>{s.textContent=st.initialized?\"Saved progress: \"+st.completed+\" of \"+st.total+\" series; \"+st.markets_saved+\" markets.\":\"Ready to start.\"}).catch(e=>s.textContent=\"Status check: \"+e.message);</script></body></html>", { headers: { "content-type": "text/html; charset=utf-8", ...corsHeaders() } });
    if (url.pathname === "/api/refresh/start" && request.method === "POST") {
      try { return json(await startD1Refresh(env)); }
      catch (error) { return json({ error: "Could not start refresh", detail: error.message }, 502); }
    }
    if (url.pathname === "/api/refresh/status" && request.method === "GET") {
      try { return json(await d1RefreshStatus(env)); }
      catch (error) { return json({ error: "Could not read refresh status", detail: error.message }, 502); }
    }
    if (url.pathname === "/api/refresh/batch" && request.method === "POST") {
      try {
        const batch = Number.parseInt(url.searchParams.get("batch") || "-1", 10);
        if (!Number.isInteger(batch) || batch < 0) return json({ error: "Invalid batch number" }, 400);
        return json(await processD1Batch(env, batch));
      } catch (error) { return json({ error: "Batch failed", detail: error.message }, 502); }
    }
    if (url.pathname === "/download" && request.method === "GET") {
      try {
        const status = await d1RefreshStatus(env);
        if (!status.initialized || !status.finished) return json({ error: "Refresh is not complete", detail: "Complete all batches before downloading.", progress: status }, 409);
        return new Response('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>NFL + NBA Kalshi Excel download</title></head><body style="font:17px -apple-system,Arial;margin:24px;line-height:1.5"><h2>Your NFL + NBA Kalshi data is ready</h2><p>' + status.markets_saved + ' saved markets.</p><p><a style="display:inline-block;padding:14px 18px;background:#1769aa;color:white;border-radius:10px;text-decoration:none" href="/download.csv">Download all markets — one Excel-compatible file</a></p><p>Open the downloaded CSV in Microsoft Excel. It contains the full saved market list and Kalshi links. Model probability and EV are intentionally blank until validated.</p></body></html>', {headers:{"content-type":"text/html; charset=utf-8",...corsHeaders()}});
      } catch (error) { return json({error:"Could not prepare download links",detail:error.message},502); }
    }
    if (url.pathname === "/download.csv" && request.method === "GET") {
      try {
        const status = await d1RefreshStatus(env);
        if (!status.initialized || !status.finished) return json({ error: "Refresh is not complete", progress: status }, 409);
        const columns = ["Sport","Market","Ticker","Kalshi link","YES bid","YES ask","NO bid","NO ask","Last","Volume","Open interest","Close time","Model YES (input)","Model NO (input)","Net EV YES / contract","Net EV NO / contract","Model status","Quote fetched at","YES ask implied probability","NO ask implied probability","YES taker fee estimate / contract","NO taker fee estimate / contract","YES break-even probability incl fee","NO break-even probability incl fee","EV rank YES","EV rank NO"];
        const csvCell = value => {
          const s = value === null || value === undefined ? "" : String(value);
          return '"' + s.replace(/"/g, '""') + '"';
        };
        const encoder = new TextEncoder();
        let offset = 0;
        let pending = columns.map(csvCell).join(",") + "\r\n";
        let finished = false;
        const stream = new ReadableStream({
          async pull(controller) {
            try {
              if (pending) {
                controller.enqueue(encoder.encode(pending));
                pending = "";
                return;
              }
              if (finished) { controller.close(); return; }
              const rows = await d1Markets(env, 1000, offset);
              if (!rows.length) { finished = true; controller.close(); return; }
              offset += rows.length;
              pending = rows.map(m => [
                m.sport, m.title, m.ticker,
                '=HYPERLINK("https://kalshi.com/markets/' + String(m.ticker || "").replace(/"/g, '""') + '","Open on Kalshi")',
                m.yes_bid, m.yes_ask, m.no_bid, m.no_ask, m.last_price, m.volume, m.open_interest, m.close_time,
                "", "", "", "", m.model_status, m.fetched_at,
                m.yes_ask == null ? "" : "=F" + (offset - rows.length + rows.indexOf(m) + 2),
                m.no_ask == null ? "" : "=H" + (offset - rows.length + rows.indexOf(m) + 2),
                m.yes_ask == null ? "" : "=ROUNDUP(0.07*F" + (offset - rows.length + rows.indexOf(m) + 2) + "*(1-F" + (offset - rows.length + rows.indexOf(m) + 2) + "),4)",
                m.no_ask == null ? "" : "=ROUNDUP(0.07*H" + (offset - rows.length + rows.indexOf(m) + 2) + "*(1-H" + (offset - rows.length + rows.indexOf(m) + 2) + "),4)",
                m.yes_ask == null ? "" : "=IF(F" + (offset - rows.length + rows.indexOf(m) + 2) + "=\\\"\\\",\\\"\\\",F" + (offset - rows.length + rows.indexOf(m) + 2) + "+U" + (offset - rows.length + rows.indexOf(m) + 2) + ")",
                m.no_ask == null ? "" : "=IF(H" + (offset - rows.length + rows.indexOf(m) + 2) + "=\\\"\\\",\\\"\\\",H" + (offset - rows.length + rows.indexOf(m) + 2) + "+V" + (offset - rows.length + rows.indexOf(m) + 2) + ")",
                "=IF(OR(M" + (offset - rows.length + rows.indexOf(m) + 2) + "=\\\"\\\",F" + (offset - rows.length + rows.indexOf(m) + 2) + "=\\\"\\\"),\\\"\\\",M" + (offset - rows.length + rows.indexOf(m) + 2) + "*(1-F" + (offset - rows.length + rows.indexOf(m) + 2) + ")-(1-M" + (offset - rows.length + rows.indexOf(m) + 2) + ")*F" + (offset - rows.length + rows.indexOf(m) + 2) + "-U" + (offset - rows.length + rows.indexOf(m) + 2) + ")",
                "=IF(OR(N" + (offset - rows.length + rows.indexOf(m) + 2) + "=\\\"\\\",H" + (offset - rows.length + rows.indexOf(m) + 2) + "=\\\"\\\"),\\\"\\\",N" + (offset - rows.length + rows.indexOf(m) + 2) + "*(1-H" + (offset - rows.length + rows.indexOf(m) + 2) + ")-(1-N" + (offset - rows.length + rows.indexOf(m) + 2) + ")*H" + (offset - rows.length + rows.indexOf(m) + 2) + "-V" + (offset - rows.length + rows.indexOf(m) + 2) + ")",
                "=IF(O" + (offset - rows.length + rows.indexOf(m) + 2) + "=\\\"\\\",\\\"\\\",RANK.EQ(O" + (offset - rows.length + rows.indexOf(m) + 2) + ",O:O,0))",
                "=IF(P" + (offset - rows.length + rows.indexOf(m) + 2) + "=\\\"\\\",\\\"\\\",RANK.EQ(P" + (offset - rows.length + rows.indexOf(m) + 2) + ",P:P,0))"
              ].map(csvCell).join(",")).join("\\r\\n") + "\\r\\n";
              controller.enqueue(encoder.encode(pending));
              pending = "";
            } catch (error) {
              controller.error(error);
            }
          }
        });
        return new Response(stream, { headers: { ...corsHeaders(), "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="NFL-NBA-Kalshi-All-Markets.csv"', "cache-control": "no-store" } });
      } catch (error) { return json({ error: "CSV export failed", detail: error.message }, 502); }
    }
    if (url.pathname === "/download.xlsx" && request.method === "GET") {
      try {
        const status = await d1RefreshStatus(env);
        if (!status.initialized || !status.finished) return json({ error: "Refresh is not complete", detail: "Complete all batches before downloading.", progress: status }, 409);
        const partRaw = Number.parseInt(url.searchParams.get("part") || "0", 10);
        const parts = Math.max(1, Math.ceil(status.markets_saved / 1000));
        if (!Number.isInteger(partRaw) || partRaw < 0 || partRaw >= parts) return json({error:"Invalid file part",parts},400);
        const markets = await d1Markets(env, 1000, partRaw * 1000);
        const data = workbookBuffer(markets, new Date().toISOString());
        return new Response(data, { headers: { ...corsHeaders(), "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": 'attachment; filename="NFL-NBA-Kalshi-Live-Part-' + (partRaw + 1) + '.xlsx"', "cache-control": "no-store" } });
      } catch (error) { return json({ error: "Excel generation failed", detail: error.message }, 502); }
    }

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
      return json({ service: "NFL + NBA Kalshi refresh", build: "d1-ev-columns-v5", status: "online", endpoints: ["/refresh", "/api/markets", "/download.xlsx"], note: "Market quotes only; probability and EV model is not yet validated." });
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
