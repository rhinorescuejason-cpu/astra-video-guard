import fs from 'node:fs';
import path from 'node:path';
import { estimateVideoCost, recommendChunkSeconds } from './pricing.mjs';
import { measureLoudness, probeMedia, requireBinaries, runFfmpeg } from './ffprobe.mjs';

export function formatTimestamp(totalSeconds) {
  const safe = Math.max(0, Number(totalSeconds) || 0);
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe - hrs * 3600 - mins * 60;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${secs.toFixed(3).padStart(6, '0')}`;
}

export function parseTimestampToSeconds(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const s = String(value || '').trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  const parts = s.split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n))) {
    throw new Error(`Invalid timestamp "${value}". Expected HH:MM:SS.mmm, MM:SS, or seconds.`);
  }
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  throw new Error(`Invalid timestamp "${value}".`);
}

export function analyzeVideoBudget(filePath, options = {}) {
  requireBinaries();
  const absInput = path.resolve(filePath);
  if (!fs.existsSync(absInput)) throw new Error(`Input file not found: ${absInput}`);

  const media = probeMedia(absInput);
  const density = options.density || 'standard';
  const passes = Number(options.passes || 2);
  const outputTokensPerPass = Number(options.outputTokens || 12_000);
  const recommendedChunkSec = Number(options.chunkSec) || recommendChunkSeconds(density);

  const unchunked = estimateVideoCost({
    durationSeconds: media.durationSeconds,
    passes,
    density,
    outputTokensPerPass,
    chunkSeconds: null,
  });

  const chunked = estimateVideoCost({
    durationSeconds: media.durationSeconds,
    passes,
    density,
    outputTokensPerPass,
    chunkSeconds: recommendedChunkSec,
  });

  const savingsUsd = Number(Math.max(0, unchunked.estimatedCostUsd - chunked.estimatedCostUsd).toFixed(4));

  return {
    media,
    unchunked,
    chunked,
    recommendedChunkSeconds: recommendedChunkSec,
    savingsPerVideoUsd: savingsUsd,
    needsChunking: unchunked.crossesCliff,
  };
}

export function chunkVideoToProxies(filePath, options = {}) {
  requireBinaries();
  const absInput = path.resolve(filePath);
  if (!fs.existsSync(absInput)) throw new Error(`Input file not found: ${absInput}`);

  const density = options.density || 'standard';
  const chunkSec = Number(options.chunkSec) || recommendChunkSeconds(density);
  const maxWidth = Number(options.maxWidth || 1280);
  const fps = Number(options.fps || 24);
  const outDir = path.resolve(options.outDir || path.join(process.cwd(), 'astra_work'));
  const proxyDir = path.join(outDir, 'proxies');
  const clipsDir = path.join(outDir, 'clips');

  fs.mkdirSync(proxyDir, { recursive: true });
  fs.mkdirSync(clipsDir, { recursive: true });

  const media = probeMedia(absInput);
  const pattern = path.join(proxyDir, 'chunk_%03d.mp4');

  // Non-destructive guard: refuse if chunk_000.mp4 already exists unless fresh outDir
  const firstChunk = path.join(proxyDir, 'chunk_000.mp4');
  if (fs.existsSync(firstChunk)) {
    throw new Error(`Refusing to overwrite existing proxies in ${proxyDir}. Pass a new --out-dir.`);
  }

  const vf = `scale='min(${maxWidth},iw)':-2,fps=${fps}`;
  const ffArgs = [
    '-hide_banner',
    '-n',
    '-i', absInput,
    '-vf', vf,
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '28',
    '-pix_fmt', 'yuv420p',
    '-force_key_frames', `expr:gte(t,n_forced*${chunkSec})`,
  ];

  if (media.audio) {
    ffArgs.push('-c:a', 'aac', '-b:a', '96k', '-ac', '1');
  } else {
    ffArgs.push('-an');
  }

  ffArgs.push(
    '-f', 'segment',
    '-segment_time', String(chunkSec),
    '-reset_timestamps', '1',
    pattern
  );

  runFfmpeg(ffArgs);

  const chunkFiles = fs
    .readdirSync(proxyDir)
    .filter((f) => /^chunk_\d+\.mp4$/.test(f))
    .sort();

  let offset = 0;
  const chunks = chunkFiles.map((file, index) => {
    const fullPath = path.join(proxyDir, file);
    const info = probeMedia(fullPath);
    const entry = {
      chunkIndex: index,
      file: path.relative(outDir, fullPath),
      absolutePath: fullPath,
      masterOffsetSec: Number(offset.toFixed(3)),
      masterStart: formatTimestamp(offset),
      masterEnd: formatTimestamp(offset + info.durationSeconds),
      durationSec: Number(info.durationSeconds.toFixed(3)),
      sizeBytes: info.sizeBytes,
    };
    offset += info.durationSeconds;
    return entry;
  });

  const manifest = {
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    masterPath: absInput,
    masterDurationSec: Number(media.durationSeconds.toFixed(3)),
    chunkSeconds: chunkSec,
    proxySpec: { maxWidth, fps, audio: media.audio ? 'aac 96k mono' : 'none' },
    chunks,
    astraPromptGuidance:
      'Analyze one chunk at a time (cap Persistent Mode to <= 2 passes). Map every selected clip back to master_start and master_end by adding chunk.masterOffsetSec to the chunk-local timestamp.',
  };

  const manifestPath = path.join(outDir, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return { manifestPath, manifest };
}

export function validateEdl(edl) {
  if (!Array.isArray(edl) || !edl.length) {
    throw new Error('EDL JSON must be a non-empty array of clip objects.');
  }
  return edl.map((item, idx) => {
    const clipId = String(item.clip_id || `clip_${String(idx + 1).padStart(2, '0')}`).replace(/[^a-zA-Z0-9_-]/g, '_');
    const startSec = parseTimestampToSeconds(item.master_start);
    const endSec = parseTimestampToSeconds(item.master_end);
    if (endSec <= startSec) {
      throw new Error(`EDL entry "${clipId}" has master_end (${endSec}s) <= master_start (${startSec}s).`);
    }
    return {
      clipId,
      startSec,
      endSec,
      masterStart: formatTimestamp(startSec),
      masterEnd: formatTimestamp(endSec),
      hookLine: item.hook_line || '',
      reason: item.recommended_action || item.reason || '',
    };
  });
}

export function cutMasterFromEdl(masterPath, edlPath, options = {}) {
  requireBinaries();
  const absMaster = path.resolve(masterPath);
  const absEdl = path.resolve(edlPath);
  if (!fs.existsSync(absMaster)) throw new Error(`Master video not found: ${absMaster}`);
  if (!fs.existsSync(absEdl)) throw new Error(`EDL file not found: ${absEdl}`);

  const media = probeMedia(absMaster);
  const rawEdl = JSON.parse(fs.readFileSync(absEdl, 'utf8'));
  const clips = validateEdl(rawEdl);

  const outDir = path.resolve(options.outDir || path.join(process.cwd(), 'astra_work', 'clips'));
  fs.mkdirSync(outDir, { recursive: true });

  const normalizeAudio = Boolean(options.normalizeLufs);
  const results = [];

  for (const clip of clips) {
    if (clip.startSec >= media.durationSeconds) {
      throw new Error(`Clip "${clip.clipId}" starts at ${clip.startSec}s, past master duration (${media.durationSeconds.toFixed(2)}s).`);
    }
    const clampedEnd = Math.min(clip.endSec, media.durationSeconds);
    const outFile = path.join(outDir, `${clip.clipId}.mp4`);
    if (fs.existsSync(outFile)) {
      throw new Error(`Refusing to overwrite existing clip: ${outFile} (-n no-clobber policy).`);
    }

    const args = [
      '-hide_banner',
      '-n',
      '-ss', formatTimestamp(clip.startSec),
      '-to', formatTimestamp(clampedEnd),
      '-i', absMaster,
      '-c:v', 'libx264',
      '-preset', 'medium',
      '-crf', '18',
      '-pix_fmt', 'yuv420p',
    ];

    if (media.audio) {
      if (normalizeAudio) {
        args.push('-af', 'loudnorm=I=-14:TP=-1.0:LRA=11');
      }
      args.push('-c:a', 'aac', '-b:a', '192k', '-ar', '48000');
    } else {
      args.push('-an');
    }

    args.push('-movflags', '+faststart', outFile);
    runFfmpeg(args);

    const rendered = probeMedia(outFile);
    results.push({
      clipId: clip.clipId,
      outputPath: outFile,
      durationSec: Number(rendered.durationSeconds.toFixed(3)),
      video: rendered.video,
      audio: rendered.audio,
      normalizedTo14Lufs: normalizeAudio && Boolean(media.audio),
    });
  }

  return { masterPath: absMaster, outDir, clips: results };
}

export function qcVideo(filePath) {
  requireBinaries();
  const absInput = path.resolve(filePath);
  if (!fs.existsSync(absInput)) throw new Error(`File not found: ${absInput}`);

  const media = probeMedia(absInput);
  const warnings = [];
  const checks = {
    hasVideo: Boolean(media.video),
    yuv420p: media.video?.pixFmt === 'yuv420p',
    isVertical916: false,
    loudnessInTarget: null,
  };

  if (media.video) {
    const ratio = media.video.width / Math.max(1, media.video.height);
    checks.isVertical916 = Math.abs(ratio - 9 / 16) < 0.02;
    if (!checks.yuv420p) {
      warnings.push(`Pixel format is ${media.video.pixFmt}; social platforms prefer yuv420p for H.264 compatibility.`);
    }
  } else {
    warnings.push('No video stream detected.');
  }

  let loudness = null;
  if (media.audio) {
    loudness = measureLoudness(absInput);
    const lufsOk = loudness.integratedLufs >= -15.5 && loudness.integratedLufs <= -12.5;
    const tpOk = loudness.truePeakDbtp <= -0.9;
    checks.loudnessInTarget = lufsOk && tpOk;
    if (!lufsOk) {
      warnings.push(
        `Integrated loudness is ${loudness.integratedLufs.toFixed(2)} LUFS (target -14 LUFS +/- 1.5 LU for Shorts/TikTok/Reels).`
      );
    }
    if (!tpOk) {
      warnings.push(`True peak is ${loudness.truePeakDbtp.toFixed(2)} dBTP (recommended <= -1.0 dBTP to avoid limiter distortion).`);
    }
  } else {
    warnings.push('No audio stream detected.');
  }

  const safeZonePx =
    checks.isVertical916 && media.video
      ? {
          canvas: `${media.video.width}x${media.video.height}`,
          topDangerPx: Math.round(media.video.height * 0.14),
          bottomDangerPx: Math.round(media.video.height * 0.24),
          rightDangerPx: Math.round(media.video.width * 0.17),
          captionSweetSpotY: `${Math.round(media.video.height * 0.56)}px - ${Math.round(media.video.height * 0.74)}px`,
        }
      : null;

  return {
    filePath: absInput,
    media,
    loudness,
    safeZonePx,
    checks,
    warnings,
    pass: warnings.length === 0,
  };
}
