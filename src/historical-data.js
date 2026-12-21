/**
 * Canonical historical game-log adapters.
 * Source fields are retained in source metadata so upstream schema changes
 * can be detected rather than silently producing misleading training rows.
 */

const finite = value => {
  if (value === null || value === undefined || value === "" || value === "NA") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

export function normalizeNflversePlayerWeek(row) {
  const playerId = row.player_id;
  const season = finite(row.season);
  const week = finite(row.week);
  if (!playerId || season === null || week === null) return null;
  const weekAnchor = new Date(Date.UTC(season, 0, 1) + (week - 1) * 7 * 86400000).toISOString().slice(0, 10);
  const team = row.recent_team || row.team || null;
  const opponent = row.opponent_team || null;
  return {
    sport: "NFL",
    // When source has no kickoff date, this deterministic season/week anchor
    // preserves chronology without pretending it is the actual game date.
    eventDate: row.week_date || row.game_date || weekAnchor,
    season,
    week,
    gameId: row.game_id || [season, week, team, opponent].join("_"),
    playerId: String(playerId),
    playerName: row.player_display_name || row.player_name || null,
    team,
    opponent,
    position: row.position || null,
    stats: {
      passingYards: finite(row.passing_yards),
      passingTds: finite(row.passing_tds),
      interceptions: finite(row.interceptions),
      rushingYards: finite(row.rushing_yards),
      rushingTds: finite(row.rushing_tds),
      carries: finite(row.rushing_attempts ?? row.carries),
      receptions: finite(row.receptions),
      receivingYards: finite(row.receiving_yards),
      receivingTds: finite(row.receiving_tds),
      targets: finite(row.targets),
    },
    source: "nflverse stats_player_week",
  };
}

export function normalizeNbaPlayerGame(row) {
  const playerId = row.PLAYER_ID ?? row.Player_ID ?? row.player_id;
  const gameId = row.GAME_ID ?? row.Game_ID ?? row.game_id;
  const eventDate = row.GAME_DATE ?? row.game_date;
  if (playerId === null || playerId === undefined || !gameId || !eventDate) return null;
  return {
    sport: "NBA",
    eventDate,
    season: row.SEASON_YEAR ?? row.SEASON_ID ?? row.season ?? null,
    gameId: String(gameId),
    playerId: String(playerId),
    playerName: row.PLAYER_NAME || row.player_name || null,
    team: row.TEAM_ABBREVIATION || row.team || null,
    opponent: null,
    position: null,
    stats: {
      minutes: finite(row.MIN ?? row.minutes),
      points: finite(row.PTS ?? row.pts),
      rebounds: finite(row.REB ?? row.reb),
      assists: finite(row.AST ?? row.ast),
      threesMade: finite(row.FG3M ?? row.fg3m),
      steals: finite(row.STL ?? row.stl),
      blocks: finite(row.BLK ?? row.blk),
      turnovers: finite(row.TOV ?? row.tov),
      fouls: finite(row.PF ?? row.pf),
      fieldGoalsMade: finite(row.FGM ?? row.fgm),
      freeThrowsMade: finite(row.FTM ?? row.ftm),
    },
    source: row.source || "NBA player game logs",
  };
}

export function validateHistoricalRows(rows, sport) {
  const required = sport === "NFL"
    ? ["passingYards", "rushingYards", "receivingYards", "receptions"]
    : ["points", "rebounds", "assists", "threesMade"];
  const valid = rows.filter(row => row && row.sport === sport &&
    row.eventDate && row.playerId && row.gameId &&
    required.some(key => row.stats?.[key] !== null && row.stats?.[key] !== undefined));
  return {
    valid,
    rejected: rows.length - valid.length,
    rowCount: rows.length,
    sport,
    statCoverage: Object.fromEntries(required.map(key => [
      key,
      valid.filter(row => Number.isFinite(row.stats[key])).length,
    ])),
  };
}
