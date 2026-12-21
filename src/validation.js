/**
 * Historical validation primitives.
 *
 * These functions deliberately do not generate sports probabilities. They score
 * predictions produced elsewhere, enforce time-ordered splits, and expose a
 * conservative readiness gate. No model is approved without real, timestamped
 * historical predictions and outcomes.
 */

export function chronologicalSplit(rows, {
  dateKey = "event_date",
  trainFraction = 0.7,
  validationFraction = 0.15,
} = {}) {
  if (!Array.isArray(rows)) throw new TypeError("rows must be an array");
  if (!(trainFraction > 0 && validationFraction > 0 &&
        trainFraction + validationFraction < 1)) {
    throw new RangeError("trainFraction and validationFraction must be positive and sum to less than 1");
  }
  const sorted = rows.map((row, index) => {
    const time = Date.parse(row?.[dateKey]);
    if (!Number.isFinite(time)) throw new Error(`Invalid or missing ${dateKey} at row ${index}`);
    return { row, time, index };
  }).sort((a, b) => a.time - b.time || a.index - b.index);

  const trainEnd = Math.floor(sorted.length * trainFraction);
  const validationEnd = trainEnd + Math.floor(sorted.length * validationFraction);
  return {
    train: sorted.slice(0, trainEnd).map(x => x.row),
    validation: sorted.slice(trainEnd, validationEnd).map(x => x.row),
    test: sorted.slice(validationEnd).map(x => x.row),
    boundaries: {
      trainThrough: sorted[trainEnd - 1]?.row?.[dateKey] ?? null,
      validationThrough: sorted[validationEnd - 1]?.row?.[dateKey] ?? null,
      testFrom: sorted[validationEnd]?.row?.[dateKey] ?? null,
    },
  };
}

function validProbability(p) {
  return Number.isFinite(p) && p >= 0 && p <= 1;
}

export function scoreBinaryPredictions(rows, {
  probabilityKey = "probability",
  outcomeKey = "outcome",
} = {}) {
  if (!Array.isArray(rows)) throw new TypeError("rows must be an array");
  let brier = 0;
  let logLoss = 0;
  let correct = 0;
  const eps = 1e-15;
  for (let i = 0; i < rows.length; i++) {
    const p = rows[i]?.[probabilityKey];
    const y = rows[i]?.[outcomeKey];
    if (!validProbability(p) || (y !== 0 && y !== 1)) {
      throw new Error(`Invalid binary prediction or outcome at row ${i}`);
    }
    brier += (p - y) ** 2;
    logLoss -= y * Math.log(Math.max(eps, p)) +
      (1 - y) * Math.log(Math.max(eps, 1 - p));
    if ((p >= 0.5 ? 1 : 0) === y) correct++;
  }
  const n = rows.length;
  return {
    sampleSize: n,
    brierScore: n ? brier / n : null,
    logLoss: n ? logLoss / n : null,
    accuracyAt50: n ? correct / n : null,
  };
}

export function calibrationBins(rows, {
  probabilityKey = "probability",
  outcomeKey = "outcome",
  binCount = 10,
} = {}) {
  if (!Number.isInteger(binCount) || binCount < 2 || binCount > 100) {
    throw new RangeError("binCount must be an integer from 2 to 100");
  }
  const bins = Array.from({ length: binCount }, (_, index) => ({
    lower: index / binCount,
    upper: (index + 1) / binCount,
    count: 0,
    predictedSum: 0,
    observedSum: 0,
  }));
  for (let i = 0; i < rows.length; i++) {
    const p = rows[i]?.[probabilityKey];
    const y = rows[i]?.[outcomeKey];
    if (!validProbability(p) || (y !== 0 && y !== 1)) {
      throw new Error(`Invalid binary prediction or outcome at row ${i}`);
    }
    const index = Math.min(binCount - 1, Math.floor(p * binCount));
    bins[index].count++;
    bins[index].predictedSum += p;
    bins[index].observedSum += y;
  }
  return bins.map(bin => ({
    lower: bin.lower,
    upper: bin.upper,
    count: bin.count,
    meanPredicted: bin.count ? bin.predictedSum / bin.count : null,
    observedRate: bin.count ? bin.observedSum / bin.count : null,
  }));
}

/**
 * A gate, not a claim of model quality. Defaults are deliberately strict and
 * must be met independently for each sport/market family on the untouched test
 * set. Baseline comparison is required; a model that does not beat it is held.
 */
export function validationGate({
  testSampleSize,
  brierScore,
  baselineBrierScore,
  logLoss,
  baselineLogLoss,
  calibrationError,
  maxCalibrationError = 0.05,
  minimumTestSample = 500,
} = {}) {
  const checks = {
    enoughTestRows: Number.isInteger(testSampleSize) && testSampleSize >= minimumTestSample,
    brierBeatsBaseline: Number.isFinite(brierScore) &&
      Number.isFinite(baselineBrierScore) && brierScore < baselineBrierScore,
    logLossBeatsBaseline: Number.isFinite(logLoss) &&
      Number.isFinite(baselineLogLoss) && logLoss < baselineLogLoss,
    calibrationWithinLimit: Number.isFinite(calibrationError) &&
      calibrationError <= maxCalibrationError,
  };
  return {
    approved: Object.values(checks).every(Boolean),
    checks,
    status: Object.values(checks).every(Boolean)
      ? "VALIDATION_PASSED"
      : "HELD — insufficient evidence or validation criteria not met",
  };
}
