import { writeFile, mkdir } from "node:fs/promises";
import parquet from "parquetjs-lite";
const { ParquetReader } = parquet;
import { normalizeNflversePlayerWeek, normalizeNbaPlayerGame, validateHistoricalRows } from "../src/historical-data.js";

const OUT = process.env.OUT_DIR || "data/historical";
const FIRST_NFL_SEASON = Number(process.env.FIRST_NFL_SEASON || 2010);
const LAST_NFL_SEASON = Number(process.env.LAST_NFL_SEASON || 2025);
const FIRST_NBA_SEASON = process.env.FIRST_NBA_SEASON || "2010-11";
const LAST_NBA_SEASON = process.env.LAST_NBA_SEASON || "2025-26";

function parseCsv(text) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n") { row.push(field.replace(/\r$/, "")); rows.push(row); row = []; field = ""; }
    else field += c;
  }
  if (field.length || row.length) { row.push(field.replace(/\r$/, "")); rows.push(row); }
  if (!rows.length) return [];
  const headers = rows.shift();
  return rows.filter(r => r.length === headers.length).map(r =>
    Object.fromEntries(headers.map((h, i) => [h, r[i]]))
  );
}

async function get(url, headers = {}) {
  let last;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const response = await fetch(url, { headers });
      if (response.ok) return response;
      last = new Error(`HTTP ${response.status} for ${url}`);
      if (response.status !== 429 && response.status < 500) break;
      const retry = Number(response.headers.get("retry-after"));
      await new Promise(resolve => setTimeout(resolve, Number.isFinite(retry) && retry > 0 ? retry * 1000 : 1500 * (attempt + 1)));
    } catch (error) {
      last = error;
      await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
    }
  }
  throw last || new Error("Download failed");
}

async function loadNfl() {
  const rows = [];
  const sources = [];
  for (let season = FIRST_NFL_SEASON; season <= LAST_NFL_SEASON; season++) {
    const url = `https://github.com/nflverse/nflverse-data/releases/download/stats_player/stats_player_week_${season}.csv`;
    try {
      const response = await get(url);
      const csv = await response.text();
      const parsed = parseCsv(csv);
      if (!parsed.length) throw new Error("CSV was empty or schema was unavailable");
      const normalized = parsed.map(normalizeNflversePlayerWeek).filter(Boolean);
      rows.push(...normalized);
      sources.push({ season, url, downloadedRows: parsed.length, normalizedRows: normalized.length, headers: Object.keys(parsed[0]) });
      console.log(`NFL ${season}: ${normalized.length} normalized rows`);
    } catch (error) {
      console.warn(`NFL ${season} skipped: ${error.message}`);
      sources.push({ season, url, error: error.message });
    }
  }
  return { rows, sources };
}

async function loadNbaFallback(season) {
  const url = `https://huggingface.co/datasets/cbratkovics/nba-game-logs/resolve/main/game_logs/game_logs_${season}.parquet`;
  const response = await get(url, { "User-Agent": "Mozilla/5.0 historical-research/1.0" });
  const buffer = Buffer.from(await response.arrayBuffer());
  const reader = await ParquetReader.openBuffer(buffer);
  const rows = [];
  try {
    const cursor = reader.getCursor();
    let row;
    while ((row = await cursor.next())) {
      const normalized = normalizeNbaPlayerGame(row);
      if (normalized) rows.push(normalized);
    }
  } finally {
    await reader.close();
  }
  return { rows, url };
}

async function loadNba() {
  const rows = [];
  const sources = [];
  const seasons = [];
  const first = Number(FIRST_NBA_SEASON.slice(0, 4));
  const last = Number(LAST_NBA_SEASON.slice(0, 4));
  for (let y = first; y <= last; y++) seasons.push(`${y}-${String(y + 1).slice(-2)}`);

  for (const season of seasons) {
    const params = new URLSearchParams({
      LeagueID: "00",
      Season: season,
      SeasonType: "Regular Season",
      PerMode: "Totals",
    });
    const url = `https://stats.nba.com/stats/playergamelogs?${params.toString()}`;
    try {
      const response = await get(url, {
        "User-Agent": "Mozilla/5.0 (compatible; historical-research/1.0)",
        "Referer": "https://www.nba.com/",
        "Origin": "https://www.nba.com",
        "Accept": "application/json, text/plain, */*",
      });
      const payload = await response.json();
      const set = (payload.resultSets || []).find(x => x.name === "PlayerGameLogs") || payload.resultSets?.[0];
      if (!set?.headers || !set?.rowSet) throw new Error("NBA Stats response did not contain PlayerGameLogs");
      const parsed = set.rowSet.map(values => Object.fromEntries(set.headers.map((h, i) => [h, values[i]])));
      const normalized = parsed.map(normalizeNbaPlayerGame).filter(Boolean);
      rows.push(...normalized);
      sources.push({ season, url, downloadedRows: parsed.length, normalizedRows: normalized.length, headers: set.headers });
      console.log(`NBA ${season}: ${normalized.length} normalized rows`);
    } catch (error) {
      console.warn(`NBA Stats API ${season} unavailable: ${error.message}; trying parquet mirror`);
      try {
        const fallback = await loadNbaFallback(season);
        rows.push(...fallback.rows);
        sources.push({ season, url: fallback.url, downloadedRows: fallback.rows.length, normalizedRows: fallback.rows.length, source: "Hugging Face parquet mirror" });
        console.log(`NBA ${season} fallback: ${fallback.rows.length} normalized rows`);
      } catch (fallbackError) {
        console.warn(`NBA ${season} fallback failed: ${fallbackError.message}`);
        sources.push({ season, url, error: error.message, fallbackError: fallbackError.message });
      }
    }
    await new Promise(resolve => setTimeout(resolve, 1200));
  }
  return { rows, sources };
}

await mkdir(OUT, { recursive: true });
const [nfl, nba] = await Promise.all([loadNfl(), loadNba()]);
const nflCheck = validateHistoricalRows(nfl.rows, "NFL");
const nbaCheck = validateHistoricalRows(nba.rows, "NBA");

await writeFile(`${OUT}/nfl-player-week.json`, JSON.stringify(nflCheck.valid));
await writeFile(`${OUT}/nba-player-game.json`, JSON.stringify(nbaCheck.valid));
const manifest = {
  generatedAt: new Date().toISOString(),
  policy: "Completed seasons only are eligible for training; current/incomplete season is excluded by configured end season.",
  nfl: { ...nflCheck, valid: undefined, sources: nfl.sources },
  nba: { ...nbaCheck, valid: undefined, sources: nba.sources },
};
await writeFile(`${OUT}/manifest.json`, JSON.stringify(manifest, null, 2));
console.log(JSON.stringify({
  output: OUT,
  nfl: { rows: nflCheck.valid.length, rejected: nflCheck.rejected, sources: nfl.sources.length },
  nba: { rows: nbaCheck.valid.length, rejected: nbaCheck.rejected, sources: nba.sources.length },
}, null, 2));
if (!nflCheck.valid.length || !nbaCheck.valid.length) process.exitCode = 1;
