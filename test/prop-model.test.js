import test from "node:test";
import assert from "node:assert/strict";
import { estimateEmpiricalThreshold } from "../src/prop-model.js";

test("empirical prop estimate shrinks player sample toward baseline", () => {
  const result = estimateEmpiricalThreshold({
    observations: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    baselineObservations: [0, 0, 1, 1, 2, 2, 3, 3, 4, 4],
    threshold: 5.5,
    halfLifeGames: 12,
    priorWeight: 20,
  });
  assert.ok(result.probabilityOver > result.baselineProbabilityOver);
  assert.ok(result.probabilityOver < 1);
  assert.ok(result.probabilityUnder > 0);
  assert.equal(result.status, "EMPIRICAL BASELINE — VALIDATION REQUIRED");
});

test("empirical estimator honors inclusive and exclusive thresholds", () => {
  const args = {
    observations: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
    baselineObservations: [4, 5, 6, 7, 8, 9],
    threshold: 5,
  };
  const exclusive = estimateEmpiricalThreshold({ ...args, comparator: "gt" });
  const inclusive = estimateEmpiricalThreshold({ ...args, comparator: "gte" });
  assert.ok(inclusive.probabilityOver > exclusive.probabilityOver);
});

test("empirical estimator refuses empty history", () => {
  const result = estimateEmpiricalThreshold({
    observations: [],
    baselineObservations: [1, 2, 3],
    threshold: 2,
  });
  assert.equal(result.probabilityOver, null);
  assert.equal(result.status, "INSUFFICIENT DATA");
});
