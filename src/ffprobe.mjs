import { execFileSync, spawnSync } from 'node:child_process';

export function checkBinaries() {
  const status = {};
  for (const bin of ['ffmpeg', 'ffprobe']) {
    try {
      const out = execFileSync(bin, ['-version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      status[bin] = out.split(/\r?\n/)[0].trim();
    } catch {
      status[bin] = null;
    }
  }
  return status;
}

export function requireBinaries() {
  const status = checkBinaries();
  const missing = Object.entries(status)
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (missing.length) {
    throw new Error(`Missing required CLI tool(s) on PATH: ${missing.join(', ')}. Install FFmpeg first.`);
  }
  return status;
}

export function probeMedia(filePath) {
  const raw = execFileSync(
    'ffprobe',
    [
      '-v', 'error',
      '-show_entries', 'format=duration,size,bit_rate',
      '-show_entries', 'stream=index,codec_type,codec_name,width,height,pix_fmt,r_frame_rate,sample_rate,channels,duration',
      '-of', 'json',
      filePath,
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
  );
  const parsed = JSON.parse(raw);
  const streams = parsed.streams || [];
  const video = streams.find((s) => s.codec_type === 'video') || null;
  const audio = streams.find((s) => s.codec_type === 'audio') || null;
  const durationSeconds = Number(parsed.format?.duration || 0);
  const sizeBytes = Number(parsed.format?.size || 0);

  return {
    filePath,
    durationSeconds,
    sizeBytes,
    video: video
      ? {
          codec: video.codec_name,
          width: Number(video.width || 0),
          height: Number(video.height || 0),
          pixFmt: video.pix_fmt || null,
          frameRate: video.r_frame_rate || null,
          durationSeconds: video.duration ? Number(video.duration) : durationSeconds,
        }
      : null,
    audio: audio
      ? {
          codec: audio.codec_name,
          sampleRate: Number(audio.sample_rate || 0),
          channels: Number(audio.channels || 0),
          durationSeconds: audio.duration ? Number(audio.duration) : durationSeconds,
        }
      : null,
  };
}

export function runFfmpeg(args) {
  return execFileSync('ffmpeg', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function measureLoudness(filePath) {
  const res = spawnSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-i', filePath,
      '-af', 'loudnorm=I=-14:TP=-1.0:LRA=11:print_format=json',
      '-f', 'null',
      '-',
    ],
    { encoding: 'utf8' }
  );
  if (res.error) throw res.error;
  const stderr = String(res.stderr || '');
  const match = stderr.match(/\{\s*"input_i"\s*:[\s\S]*?\}/);
  if (!match) {
    throw new Error(`Could not parse FFmpeg loudnorm JSON output for ${filePath}`);
  }
  const json = JSON.parse(match[0]);
  return {
    integratedLufs: Number(json.input_i),
    truePeakDbtp: Number(json.input_tp),
    loudnessRangeLu: Number(json.input_lra),
    threshold: Number(json.input_thresh),
    targetOffset: Number(json.target_offset),
  };
}

export function detectSilenceAndBlack(filePath, options = {}) {
  const noiseDb = Number.isFinite(options.noiseDb) ? options.noiseDb : -35;
  const minSilenceSec = Number.isFinite(options.minSilenceSec) ? options.minSilenceSec : 0.4;
  const minBlackSec = Number.isFinite(options.minBlackSec) ? options.minBlackSec : 0.25;
  const hasVideo = options.hasVideo !== false;
  const hasAudio = options.hasAudio !== false;

  const args = ['-hide_banner', '-i', filePath];
  if (hasVideo) {
    args.push('-vf', `blackdetect=d=${minBlackSec}:pix_th=0.10`);
  } else {
    args.push('-vn');
  }
  if (hasAudio) {
    args.push('-af', `silencedetect=noise=${noiseDb}dB:d=${minSilenceSec}`);
  } else {
    args.push('-an');
  }
  args.push('-f', 'null', '-');

  const res = spawnSync('ffmpeg', args, { encoding: 'utf8' });
  if (res.error) throw res.error;
  const stderr = String(res.stderr || '');

  const silences = [];
  let pendingStart = null;
  for (const line of stderr.split(/\r?\n/)) {
    const sStart = line.match(/silence_start:\s*([0-9.]+)/);
    if (sStart) {
      pendingStart = Number(sStart[1]);
      continue;
    }
    const sEnd = line.match(/silence_end:\s*([0-9.]+)\s*\|\s*silence_duration:\s*([0-9.]+)/);
    if (sEnd) {
      const end = Number(sEnd[1]);
      const duration = Number(sEnd[2]);
      const start = pendingStart !== null ? pendingStart : Math.max(0, end - duration);
      silences.push({
        startSec: Number(start.toFixed(3)),
        endSec: Number(end.toFixed(3)),
        durationSec: Number(duration.toFixed(3)),
      });
      pendingStart = null;
    }
  }

  const blackFrames = [];
  for (const line of stderr.split(/\r?\n/)) {
    const bMatch = line.match(/black_start:([0-9.]+)\s+black_end:([0-9.]+)\s+black_duration:([0-9.]+)/);
    if (bMatch) {
      blackFrames.push({
        startSec: Number(Number(bMatch[1]).toFixed(3)),
        endSec: Number(Number(bMatch[2]).toFixed(3)),
        durationSec: Number(Number(bMatch[3]).toFixed(3)),
      });
    }
  }

  return { silences, blackFrames };
}
