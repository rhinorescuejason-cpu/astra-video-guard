import { analyzeVideoBudget, chunkVideoToProxies, cutMasterFromEdl, qcVideo } from './pipeline.mjs';

const HELP = `astra-video-guard v0.1.0 — Local FFmpeg budget guard & master cutter for GPT-6.3 Astra

USAGE
  astra-video-guard probe <video> [--density light|standard|high] [--passes 2] [--chunk-sec 600] [--json]
  astra-video-guard chunk <video> [--chunk-sec 600] [--max-width 1280] [--fps 24] [--out-dir ./astra_work] [--json]
  astra-video-guard cut   <master-video> --edl <edl.json> [--out-dir ./astra_work/clips] [--normalize-lufs] [--json]
  astra-video-guard qc    <video> [--json]

WHY THIS EXISTS
  OpenAI's GPT-6.3 Astra API charges $8/1M input tokens up to 272,000 tokens, then
  doubles input rates ($16/1M) across the full request once you cross 272K tokens.
  This zero-dependency CLI chunks long footage into lightweight local proxies under
  272K, cuts final clips straight from your untouched master (-n no-clobber), and
  audits -14 LUFS loudness + 9:16 safe zones.

DOCS & WEB CALCULATOR
  https://shortscutai.com/calculators/gpt-6-3-astra-video-cost-calculator
  https://github.com/rhinorescuejason-cpu/astra-video-guard
`;

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

export async function runCli(argv) {
  if (!argv.length || argv.includes('--help') || argv.includes('-h')) {
    console.log(HELP);
    return;
  }

  const { positionals, flags } = parseArgs(argv);
  const [cmd, target] = positionals;
  const asJson = Boolean(flags.json);

  if (cmd === 'probe') {
    if (!target) throw new Error('Usage: astra-video-guard probe <video>');
    const res = analyzeVideoBudget(target, {
      density: flags.density,
      passes: flags.passes ? Number(flags.passes) : 2,
      outputTokens: flags['output-tokens'] ? Number(flags['output-tokens']) : 12_000,
      chunkSec: flags['chunk-sec'] ? Number(flags['chunk-sec']) : undefined,
    });
    if (asJson) {
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    const { media, unchunked, chunked, savingsPerVideoUsd, recommendedChunkSeconds } = res;
    console.log(`File:      ${media.filePath}`);
    console.log(
      `Stream:    ${media.durationSeconds.toFixed(1)}s (${unchunked.durationMinutes} min)` +
        (media.video ? ` · ${media.video.width}x${media.video.height} ${media.video.codec}` : '') +
        (media.audio ? ` · audio ${media.audio.codec} ${media.audio.sampleRate}Hz` : '')
    );
    console.log(`Density:   ${unchunked.tokensPerMin.toLocaleString()} est. tok/min · ${unchunked.passes} pass(es)`);
    console.log('');
    console.log(
      `Unchunked: peak ${unchunked.peakInputTokens.toLocaleString()} tok ` +
        `(${unchunked.crossesCliff ? 'OVER 272K CLIFF — 2x $16/1M tier!' : 'under 272K — $8/1M tier'}) -> est. $${unchunked.estimatedCostUsd.toFixed(4)}`
    );
    console.log(
      `Chunked:   ${chunked.chunkCount} x ${recommendedChunkSeconds}s proxies · peak ${chunked.peakInputTokens.toLocaleString()} tok ` +
        `($${chunked.effectiveInputRatePerMillion}/1M tier) -> est. $${chunked.estimatedCostUsd.toFixed(4)}`
    );
    if (savingsPerVideoUsd > 0) {
      console.log(`Savings:   ~$${savingsPerVideoUsd.toFixed(4)} per video by running \`astra-video-guard chunk\``);
    }
    return;
  }

  if (cmd === 'chunk') {
    if (!target) throw new Error('Usage: astra-video-guard chunk <video>');
    const res = chunkVideoToProxies(target, {
      density: flags.density,
      chunkSec: flags['chunk-sec'] ? Number(flags['chunk-sec']) : undefined,
      maxWidth: flags['max-width'] ? Number(flags['max-width']) : 1280,
      fps: flags.fps ? Number(flags.fps) : 24,
      outDir: flags['out-dir'],
    });
    if (asJson) {
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    console.log(`Created ${res.manifest.chunks.length} proxy chunk(s) (${res.manifest.chunkSeconds}s max)`);
    console.log(`Manifest: ${res.manifestPath}`);
    for (const c of res.manifest.chunks) {
      console.log(`  [${c.chunkIndex}] ${c.file}  master ${c.masterStart} -> ${c.masterEnd} (${c.durationSec}s)`);
    }
    return;
  }

  if (cmd === 'cut') {
    if (!target || !flags.edl) {
      throw new Error('Usage: astra-video-guard cut <master-video> --edl <edl.json> [--out-dir <dir>] [--normalize-lufs]');
    }
    const res = cutMasterFromEdl(target, flags.edl, {
      outDir: flags['out-dir'],
      normalizeLufs: Boolean(flags['normalize-lufs']),
    });
    if (asJson) {
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    console.log(`Extracted ${res.clips.length} master clip(s) into ${res.outDir}`);
    for (const c of res.clips) {
      console.log(
        `  - ${c.clipId}.mp4 (${c.durationSec}s)` +
          (c.video ? ` ${c.video.width}x${c.video.height} ${c.video.pixFmt}` : '') +
          (c.normalizedTo14Lufs ? ' [-14 LUFS normalized]' : '')
      );
    }
    return;
  }

  if (cmd === 'qc') {
    if (!target) throw new Error('Usage: astra-video-guard qc <video>');
    const res = qcVideo(target);
    if (asJson) {
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    console.log(`QC Target: ${res.filePath}`);
    if (res.media.video) {
      console.log(
        `Video:     ${res.media.video.width}x${res.media.video.height} ${res.media.video.codec} (${res.media.video.pixFmt})`
      );
    }
    if (res.loudness) {
      console.log(
        `Audio:     ${res.loudness.integratedLufs.toFixed(2)} LUFS · True Peak ${res.loudness.truePeakDbtp.toFixed(2)} dBTP · LRA ${res.loudness.loudnessRangeLu.toFixed(1)} LU`
      );
    }
    if (res.safeZonePx) {
      console.log(
        `9:16 Safe: clear top ${res.safeZonePx.topDangerPx}px · bottom ${res.safeZonePx.bottomDangerPx}px · right ${res.safeZonePx.rightDangerPx}px · captions ${res.safeZonePx.captionSweetSpotY}`
      );
    }
    if (res.warnings.length) {
      console.log('Warnings:');
      for (const w of res.warnings) console.log(`  ! ${w}`);
    } else {
      console.log('Result:    PASS (stream format & loudness within Shorts/TikTok/Reels target)');
    }
    return;
  }

  throw new Error(`Unknown command "${cmd}". Run \`astra-video-guard --help\` for usage.`);
}
