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
      '-show_entries', 'stream=index,codec_type,codec_name,width,height,pix_fmt,r_frame_rate,sample_rate,channels',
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
        }
      : null,
    audio: audio
      ? {
          codec: audio.codec_name,
          sampleRate: Number(audio.sample_rate || 0),
          channels: Number(audio.channels || 0),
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
