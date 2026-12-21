import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeNflversePlayerWeek,
  normalizeNbaPlayerGame,
  validateHistoricalRows,
} from "../src/historical-data.js";

test("NFL weekly rows normalize with deterministic chronology fallback", () => {
  const row = normalizeNflversePlayerWeek({
    player_id: "00-123", player_display_name: "Test QB", position: "QB",
    season: "2024", week: "2", recent_team: "AAA", opponent_team: "BBB",
    passing_yards: "250", passing_tds: "2", interceptions: "1",
    rushing_yards: "10", rushing_tds: "0", carries: "3",
    receptions: "0", receiving_yards: "0", receiving_tds: "0", targets: "0",
  });
  assert.equal(row.sport, "NFL");
  assert.equal(row.gameId, "2024_2_AAA_BBB");
  assert.match(row.eventDate, /^2024-/);
  assert.equal(row.stats.passingYards, 250);
});

test("NBA game logs normalize core box score stats", () => {
  const row = normalizeNbaPlayerGame({
    PLAYER_ID: 123, PLAYER_NAME: "Test Player", GAME_ID: "0022400001",
    GAME_DATE: "2024-10-22", SEASON_YEAR: "2024-25",
    TEAM_ABBREVIATION: "AAA", MIN: "34", PTS: 25, REB: 8, AST: 6,
    FG3M: 3, STL: 1, BLK: 0, TOV: 2, PF: 2, FGM: 9, FTM: 4,
  });
  assert.equal(row.sport, "NBA");
  assert.equal(row.stats.points, 25);
  assert.equal(row.stats.rebounds, 8);
  assert.equal(row.stats.threesMade, 3);
});

test("validation reports row and stat coverage without inventing missing values", () => {
  const rows = [
    normalizeNflversePlayerWeek({
      player_id: "1", season: 2023, week: 1, passing_yards: 100,
      rushing_yards: "", receiving_yards: "", receptions: "",
    }),
    null,
  ];
  const result = validateHistoricalRows(rows, "NFL");
  assert.equal(result.valid.length, 1);
  assert.equal(result.statCoverage.passingYards, 1);
  assert.equal(result.statCoverage.receivingYards, 0);
});
