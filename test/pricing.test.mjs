import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateVideoCost, recommendChunkSeconds } from '../src/pricing.mjs';
import { formatTimestamp, parseTimestampToSeconds, validateEdl } from '../src/pipeline.mjs';

test('detects 272K input-token 2x cliff on unchunked 40-minute standard video', () => {
  const unchunked = estimateVideoCost({
    durationSeconds: 40 * 60,
    passes: 2,
    density: 'standard', // 10,000 tok/min -> 400,000 tokens (> 272K)
    outputTokensPerPass: 12_000,
    chunkSeconds: null,
  });

  const chunked = estimateVideoCost({
    durationSeconds: 40 * 60,
    passes: 2,
    density: 'standard',
    outputTokensPerPass: 12_000,
    chunkSeconds: 600, // 10 min -> 100,000 peak tokens (<= 272K)
  });

  assert.equal(unchunked.crossesCliff, true);
  assert.equal(unchunked.effectiveInputRatePerMillion, 16);
  assert.equal(chunked.crossesCliff, false);
  assert.equal(chunked.effectiveInputRatePerMillion, 8);
  assert.equal(chunked.chunkCount, 4);
  assert.ok(unchunked.estimatedCostUsd > chunked.estimatedCostUsd);
});

test('recommends smaller chunks for high-density footage', () => {
  assert.equal(recommendChunkSeconds('standard'), 600);
  assert.equal(recommendChunkSeconds('high'), 600); // floor(200K / 16K) = 12 min, capped at 600s
  assert.equal(recommendChunkSeconds(40_000), 300); // floor(200K / 40K) = 5 min = 300s
});

test('parses and formats timestamps accurately', () => {
  assert.equal(parseTimestampToSeconds('00:04:12.400'), 252.4);
  assert.equal(parseTimestampToSeconds('01:30'), 90);
  assert.equal(parseTimestampToSeconds(12.5), 12.5);
  assert.equal(formatTimestamp(252.4), '00:04:12.400');
});

test('validates EDL entries and rejects inverted ranges', () => {
  const ok = validateEdl([{ clip_id: 'hook 1', master_start: '00:00:02.000', master_end: '00:00:10.000' }]);
  assert.equal(ok[0].clipId, 'hook_1');
  assert.throws(
    () => validateEdl([{ clip_id: 'bad', master_start: '00:00:10.000', master_end: '00:00:05.000' }]),
    /master_end/
  );
});
