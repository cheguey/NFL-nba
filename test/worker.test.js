import test from "node:test";
import assert from "node:assert/strict";
import { classifyMarket, normalize } from "../src/worker.js";

test("classifies NFL and NBA contracts from Kalshi ticker prefixes", () => {
  assert.equal(classifyMarket({ event_ticker: "KXNFLGAME-26DEC20DALLAR" }), "NFL");
  assert.equal(classifyMarket({ ticker: "KXNBAPOINTS-26DEC20BOSNYK-JTATUM-25" }), "NBA");
});

test("classifies explicit sport names and ignores unrelated or cross-sport combo markets", () => {
  assert.equal(classifyMarket({ title: "NFL: Player passing yards" }), "NFL");
  assert.equal(classifyMarket({ title: "NBA: Player points" }), "NBA");
  assert.equal(classifyMarket({ event_ticker: "KXMVECROSSCATEGORY-26DEC20", title: "yes Dallas, yes Boston" }), null);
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
