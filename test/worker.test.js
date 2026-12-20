import test from "node:test";
import assert from "node:assert/strict";
import { classifyMarket, normalize } from "../src/worker.js";

test("classifies NFL and NBA contracts", () => {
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
