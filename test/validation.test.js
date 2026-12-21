import test from "node:test";
import assert from "node:assert/strict";
import {
  chronologicalSplit,
  scoreBinaryPredictions,
  calibrationBins,
  validationGate,
} from "../src/validation.js";

test("chronological split keeps later dates out of training", () => {
  const rows = [
    { event_date: "2024-03-03" },
    { event_date: "2024-01-01" },
    { event_date: "2024-02-02" },
    { event_date: "2024-04-04" },
  ];
  const split = chronologicalSplit(rows, {
    trainFraction: 0.5,
    validationFraction: 0.25,
  });
  assert.deepEqual(split.train.map(x => x.event_date), ["2024-01-01", "2024-02-02"]);
  assert.equal(split.validation[0].event_date, "2024-03-03");
  assert.equal(split.test[0].event_date, "2024-04-04");
});

test("binary scoring returns Brier score and log loss", () => {
  const result = scoreBinaryPredictions([
    { probability: 0.9, outcome: 1 },
    { probability: 0.2, outcome: 0 },
  ]);
  assert.equal(result.sampleSize, 2);
  assert.ok(Math.abs(result.brierScore - 0.025) < 1e-12);
  assert.ok(result.logLoss > 0);
});

test("calibration bins report predicted and observed rates", () => {
  const bins = calibrationBins([
    { probability: 0.12, outcome: 0 },
    { probability: 0.18, outcome: 1 },
    { probability: 0.82, outcome: 1 },
  ], { binCount: 5 });
  assert.equal(bins[0].count, 2);
  assert.equal(bins[0].observedRate, 0.5);
  assert.equal(bins[4].count, 1);
});

test("validation gate holds model unless every test passes", () => {
  const held = validationGate({
    testSampleSize: 499,
    brierScore: 0.1,
    baselineBrierScore: 0.2,
    logLoss: 0.3,
    baselineLogLoss: 0.4,
    calibrationError: 0.01,
  });
  assert.equal(held.approved, false);
  const passed = validationGate({
    testSampleSize: 500,
    brierScore: 0.1,
    baselineBrierScore: 0.2,
    logLoss: 0.3,
    baselineLogLoss: 0.4,
    calibrationError: 0.01,
  });
  assert.equal(passed.approved, true);
});

test("invalid predictions are rejected", () => {
  assert.throws(() => scoreBinaryPredictions([
    { probability: 1.2, outcome: 1 },
  ]), /Invalid binary prediction/);
});
