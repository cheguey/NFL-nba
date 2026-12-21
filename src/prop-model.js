/**
 * Conservative empirical baseline for discrete/continuous player props.
 * This is a candidate estimator only; it must pass chronological holdout
 * validation before it may be published to the workbook as a model probability.
 */
export function estimateEmpiricalThreshold({
  observations,
  threshold,
  baselineObservations = [],
  halfLifeGames = 12,
  priorWeight = 20,
  comparator = "gt",
} = {}) {
  if (!Array.isArray(observations) || !Array.isArray(baselineObservations)) {
    throw new TypeError("observations and baselineObservations must be arrays");
  }
  if (!Number.isFinite(threshold) || !(halfLifeGames > 0) || !(priorWeight >= 0)) {
    throw new RangeError("threshold, halfLifeGames, or priorWeight is invalid");
  }
  if (comparator !== "gt" && comparator !== "gte") {
    throw new Error("comparator must be 'gt' or 'gte'");
  }
  const player = observations.filter(Number.isFinite);
  const baseline = baselineObservations.filter(Number.isFinite);
  if (!player.length || !baseline.length) {
    return {
      probabilityOver: null,
      probabilityUnder: null,
      sampleSize: player.length,
      effectiveSampleSize: 0,
      baselineProbabilityOver: null,
      status: "INSUFFICIENT DATA",
    };
  }

  const isOver = value => comparator === "gte" ? value >= threshold : value > threshold;
  const baselineOver = baseline.filter(isOver).length;
  // Jeffreys smoothing prevents a finite sample from claiming certainty.
  const baselineP = (baselineOver + 0.5) / (baseline.length + 1);

  let weightedOver = 0;
  let totalWeight = 0;
  let squaredWeight = 0;
  player.forEach((value, index) => {
    const weight = Math.pow(0.5, (player.length - 1 - index) / halfLifeGames);
    totalWeight += weight;
    squaredWeight += weight * weight;
    if (isOver(value)) weightedOver += weight;
  });
  const effectiveN = squaredWeight > 0 ? (totalWeight * totalWeight) / squaredWeight : 0;
  const rawP = (weightedOver + 0.5) / (totalWeight + 1);
  const shrink = effectiveN / (effectiveN + priorWeight);
  const pOver = shrink * rawP + (1 - shrink) * baselineP;

  return {
    probabilityOver: pOver,
    probabilityUnder: 1 - pOver,
    sampleSize: player.length,
    effectiveSampleSize: effectiveN,
    baselineProbabilityOver: baselineP,
    rawPlayerProbabilityOver: rawP,
    shrinkageWeight: shrink,
    status: player.length >= 10 ? "EMPIRICAL BASELINE — VALIDATION REQUIRED" : "LOW SAMPLE — VALIDATION REQUIRED",
  };
}
