import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const BIN = path.resolve(import.meta.dirname, '..', 'bin', 'astra-video-guard.mjs');

test('full end-to-end CLI pipeline on real synthetic 9:16 MP4 (probe -> chunk -> cut -> qc)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'astra-video-guard-test-'));
  const masterMp4 = path.join(tmpDir, 'synthetic_9x16_master.mp4');
  const workDir = path.join(tmpDir, 'work');
  const clipsDir = path.join(workDir, 'clips');
  const edlPath = path.join(workDir, 'edl.json');

  try {
    // 1. Generate a real 7-second 1080x1920 vertical test video with quiet (-24 dB) sine voice stand-in
    execFileSync(
      'ffmpeg',
      [
        '-hide_banner',
        '-y',
        '-f', 'lavfi', '-i', 'testsrc2=size=1080x1920:rate=30:duration=7',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=7',
        '-af', 'volume=-18dB',
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '128k',
        masterMp4,
      ],
      { stdio: 'ignore' }
    );

    // 2. probe --json
    const probeJson = JSON.parse(
      execFileSync(process.execPath, [BIN, 'probe', masterMp4, '--density', 'standard', '--passes', '2', '--json'], {
        encoding: 'utf8',
      })
    );
    assert.ok(probeJson.media.durationSeconds >= 6.9);
    assert.equal(probeJson.media.video.width, 1080);
    assert.equal(probeJson.media.video.height, 1920);
    assert.equal(probeJson.needsChunking, false);

    // 3. chunk --chunk-sec 3 --json (forces 3 segments on 7s clip)
    const chunkJson = JSON.parse(
      execFileSync(
        process.execPath,
        [BIN, 'chunk', masterMp4, '--chunk-sec', '3', '--max-width', '540', '--out-dir', workDir, '--json'],
        { encoding: 'utf8' }
      )
    );
    assert.ok(chunkJson.manifest.chunks.length >= 2);
    assert.equal(fs.existsSync(chunkJson.manifestPath), true);

    // 4. Write EDL & run cut --normalize-lufs --json
    fs.writeFileSync(
      edlPath,
      JSON.stringify([
        { clip_id: 'clip_01_test', master_start: '00:00:01.000', master_end: '00:00:04.500' },
      ]),
      'utf8'
    );

    const cutJson = JSON.parse(
      execFileSync(
        process.execPath,
        [BIN, 'cut', masterMp4, '--edl', edlPath, '--out-dir', clipsDir, '--normalize-lufs', '--json'],
        { encoding: 'utf8' }
      )
    );
    assert.equal(cutJson.clips.length, 1);
    assert.equal(cutJson.clips[0].video.width, 1080);
    assert.equal(cutJson.clips[0].video.height, 1920);
    assert.equal(cutJson.clips[0].normalizedTo14Lufs, true);

    // 5. Verify no-clobber guard refuses overwriting existing clip
    assert.throws(
      () =>
        execFileSync(process.execPath, [BIN, 'cut', masterMp4, '--edl', edlPath, '--out-dir', clipsDir], {
          stdio: 'pipe',
        }),
      /Refusing to overwrite/
    );

    // 6. Run upload-plan --json & av-audit --json & qc --json on normalized vertical clip
    const uploadJson = JSON.parse(
      execFileSync(process.execPath, [BIN, 'upload-plan', masterMp4, '--max-mb', '450', '--json'], {
        encoding: 'utf8',
      })
    );
    assert.equal(uploadJson.exceedsUploadCap, false);
    assert.equal(uploadJson.needsChunking, false);

    const avAuditJson = JSON.parse(
      execFileSync(process.execPath, [BIN, 'av-audit', cutJson.clips[0].outputPath, '--json'], {
        encoding: 'utf8',
      })
    );
    assert.equal(avAuditJson.pass, true);
    assert.ok(avAuditJson.avDriftMs <= 120);
    assert.equal(avAuditJson.blackFrames.length, 0);

    const qcJson = JSON.parse(
      execFileSync(process.execPath, [BIN, 'qc', cutJson.clips[0].outputPath, '--json'], {
        encoding: 'utf8',
      })
    );
    assert.equal(qcJson.checks.yuv420p, true);
    assert.equal(qcJson.checks.isVertical916, true);
    assert.equal(qcJson.safeZonePx.bottomDangerPx, 461);
    assert.equal(qcJson.checks.loudnessInTarget, true);
    assert.equal(qcJson.pass, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
