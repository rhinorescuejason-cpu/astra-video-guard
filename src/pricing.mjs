/**
 * GPT-6.3 Astra (released Dec 11, 2026) published API pricing & 272K context-cliff model.
 *
 * Standard tier (<= 272,000 input tokens):
 *   - Input:        $8.00 / 1M tokens
 *   - Cached input: $0.40 / 1M tokens
 *   - Output:      $40.00 / 1M tokens
 *
 * Long-context tier (> 272,000 input tokens):
 *   - Input rate doubles ($16.00 / 1M, $0.80 / 1M cached) across the request.
 *
 * Native audio+video token density varies dynamically by resolution, motion complexity,
 * and variable frame-rate inspection; presets below serve as transparent planning models.
 */

export const ASTRA_PRICING = {
  cliffInputTokens: 272_000,
  standardInputPerMillion: 8.0,
  standardCachedInputPerMillion: 0.4,
  longContextInputMultiplier: 2.0,
  outputPerMillion: 40.0,
};

export const DENSITY_PRESETS = {
  light: 6_000,      // Talking-head / static 720p proxy (~6K tok/min)
  standard: 10_000,  // Typical mixed creator footage (~10K tok/min)
  high: 16_000,      // High-detail / frequent variable-FPS zoom (~16K tok/min)
};

export function resolveTokensPerMin(density = 'standard') {
  if (typeof density === 'number' && Number.isFinite(density) && density > 0) {
    return density;
  }
  const key = String(density).toLowerCase();
  if (DENSITY_PRESETS[key]) return DENSITY_PRESETS[key];
  const parsed = Number(density);
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  throw new Error(`Invalid density "${density}". Use light, standard, high, or a positive number of tokens/min.`);
}

export function estimateVideoCost({
  durationSeconds,
  passes = 2,
  density = 'standard',
  outputTokensPerPass = 12_000,
  chunkSeconds = null,
  cachedReuseRatio = 0.5,
}) {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new Error('durationSeconds must be a positive number');
  }
  const tokensPerMin = resolveTokensPerMin(density);
  const durationMinutes = durationSeconds / 60;
  const totalInputTokens = Math.round(durationMinutes * tokensPerMin);

  const isChunked = Boolean(chunkSeconds && chunkSeconds > 0 && durationSeconds > chunkSeconds);
  const chunkCount = isChunked ? Math.ceil(durationSeconds / chunkSeconds) : 1;
  const peakChunkSeconds = isChunked ? Math.min(durationSeconds, chunkSeconds) : durationSeconds;
  const peakInputTokens = Math.round((peakChunkSeconds / 60) * tokensPerMin);

  const crossesCliff = peakInputTokens > ASTRA_PRICING.cliffInputTokens;
  const inRate =
    (ASTRA_PRICING.standardInputPerMillion / 1e6) *
    (crossesCliff ? ASTRA_PRICING.longContextInputMultiplier : 1);
  const cacheRate =
    (ASTRA_PRICING.standardCachedInputPerMillion / 1e6) *
    (crossesCliff ? ASTRA_PRICING.longContextInputMultiplier : 1);
  const outRate = ASTRA_PRICING.outputPerMillion / 1e6;

  const extraPasses = Math.max(0, passes - 1);
  const pass1InputCost = totalInputTokens * inRate;
  const repeatInputCost =
    extraPasses *
    (totalInputTokens * (1 - cachedReuseRatio) * inRate +
      totalInputTokens * cachedReuseRatio * cacheRate);
  const outputCost = passes * outputTokensPerPass * outRate;

  const totalCostUsd = Number((pass1InputCost + repeatInputCost + outputCost).toFixed(4));

  return {
    durationSeconds: Number(durationSeconds.toFixed(2)),
    durationMinutes: Number(durationMinutes.toFixed(2)),
    tokensPerMin,
    passes,
    outputTokensPerPass,
    isChunked,
    chunkSeconds: isChunked ? chunkSeconds : null,
    chunkCount,
    totalInputTokens,
    peakInputTokens,
    cliffThreshold: ASTRA_PRICING.cliffInputTokens,
    crossesCliff,
    effectiveInputRatePerMillion: Number((inRate * 1e6).toFixed(2)),
    estimatedCostUsd: totalCostUsd,
  };
}

export function recommendChunkSeconds(density = 'standard', targetMaxInputTokens = 200_000) {
  const tokensPerMin = resolveTokensPerMin(density);
  const maxMinutes = Math.max(1, Math.floor(targetMaxInputTokens / tokensPerMin));
  // Cap default recommendation cleanly at 10 minutes (600s) for easy recovery & EDL accuracy
  return Math.min(600, maxMinutes * 60);
}
