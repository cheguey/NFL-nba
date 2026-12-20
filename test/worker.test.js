import test from "node:test";
import assert from "node:assert/strict";
import { classifyMarket, normalize, selectSportsSeries, sportFromTicker, seriesPriority } from "../src/worker.js";

test("recognizes Kalshi NFL and NBA series prefixes", () => {
  assert.equal(sportFromTicker("KXNFLGAME"), "NFL");
  assert.equal(sportFromTicker("KXNBAGAME"), "NBA");
  assert.equal(sportFromTicker("KXHIGHNY"), null);
});

test("discovers NFL and NBA series from the sports catalog", () => {
  assert.deepEqual(selectSportsSeries([
    { ticker: "KXNFLGAME", title: "NFL Game" },
    { ticker: "KXNBAGAME", title: "NBA Game" },
    { ticker: "KXHIGHNY", title: "NYC High Temperature" }
  ]), [
    { ticker: "KXNBAGAME", title: "NBA Game", sport: "NBA", priority: 60 },
    { ticker: "KXNFLGAME", title: "NFL Game", sport: "NFL", priority: 60 }
  ]);
});

test("prioritizes player props and game markets over season awards", () => {
  assert.ok(seriesPriority({ ticker: "KXNBAPLAYERPTS", title: "Player points" }) >
    seriesPriority({ ticker: "KXNBAALLSTARS", title: "All-Star selection" }));
});

test("classifies contracts from series, event, or ticker identifiers", () => {
  assert.equal(classifyMarket({ event_ticker: "KXNFLGAME-26DEC20DALLAR" }), "NFL");
  assert.equal(classifyMarket({ ticker: "KXNBAGAME-26DEC20BOSNYK-JTATUM-25" }), "NBA");
  assert.equal(classifyMarket({ title: "NFL: Player passing yards" }), "NFL");
  assert.equal(classifyMarket({ title: "NBA: Player points" }), "NBA");
  assert.equal(classifyMarket({ title: "Weather in Portland" }), null);
});

test("normalizes quote fields and leaves unsupported model outputs blank", () => {
  const row = normalize({ ticker: "TEST", title: "NBA player points", yes_ask_dollars: "0.42", no_ask_dollars: "0.60" });
  assert.equal(row.sport, "NBA");
  assert.equal(row.yes_ask, 0.42);
  assert.equal(row.no_ask, 0.60);
  assert.equal(row.model_probability_yes, null);
  assert.equal(row.net_ev_yes, null);
});
