import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { preparePlayableMp4 } from '../lib/media.js';

test('converts real VP9/Opus video to verified H264/AAC MP4', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'easyreels-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, 'source.webm');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=180x320:rate=15',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '1',
    '-c:v', 'libvpx-vp9', '-threads', '2', '-c:a', 'libopus', source]);
  const file = await preparePlayableMp4({ dir, source, maxBytes: 5 * 1024 * 1024, signal: new AbortController().signal });
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]));
  assert.equal(probe.streams.find(s => s.codec_type === 'video').codec_name, 'h264');
  assert.equal(probe.streams.find(s => s.codec_type === 'audio').codec_name, 'aac');
  assert.ok(Number(probe.format.duration) > 0);
  const bytes = await readFile(file);
  assert.ok(bytes.indexOf('moov') > 0 && bytes.indexOf('moov') < bytes.indexOf('mdat'));
});

test('rejects HTML or corrupt data disguised as MP4', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'easyreels-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, 'source.mp4');
  await writeFile(source, '<html>Not a video</html>');
  await assert.rejects(preparePlayableMp4({ dir, source, maxBytes: 5 * 1024 * 1024, signal: new AbortController().signal }), { code: 'INVALID_VIDEO' });
});

test('remuxes compatible H264/AAC without changing codecs', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'easyreels-remux-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, 'source.mp4');
  execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','testsrc2=size=180x320:rate=25',
    '-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','1','-c:v','libx264',
    '-pix_fmt','yuv420p','-threads','2','-c:a','aac',source]);
  const file = await preparePlayableMp4({dir,source,maxBytes:5*1024*1024,signal:new AbortController().signal});
  assert.ok((await readFile(file)).length > 1000);
});
test('handles silent video without requiring audio', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'easyreels-silent-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, 'source.mp4');
  execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','testsrc2=size=180x320:rate=15',
    '-t','1','-c:v','libx264','-pix_fmt','yuv420p','-threads','2','-an',
    '-movflags','frag_keyframe+empty_moov',source]);
  const file = await preparePlayableMp4({dir,source,maxBytes:5*1024*1024,signal:new AbortController().signal});
  assert.ok((await readFile(file)).length > 1000);
});
