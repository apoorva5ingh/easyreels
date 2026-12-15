import { spawn } from 'node:child_process';
import { lstat, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

export class MediaError extends Error {
  constructor(status, code, message) {
    super(message); this.status = status; this.code = code;
  }
}

function failure(stage = 'unknown') {
  const error = new MediaError(422, 'INVALID_VIDEO', 'The video could not be prepared as a playable MP4. Please try the original Reel link again.');
  error.stage = stage;
  return error;
}

function run(binary, args, { signal, timeout = 45_000, cwd, maxBytes, watch, stage = 'media-tool' } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new MediaError(499, 'CANCELLED', 'Download cancelled.'));
    const child = spawn(binary, args, { cwd, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', stderr = '', reason, finished = false;
    const stop = error => {
      if (reason || finished) return;
      reason = error;
      child.kill('SIGKILL');
    };
    const cancel = () => stop(new MediaError(499, 'CANCELLED', 'Download cancelled.'));
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    const timer = setTimeout(() => stop(new MediaError(504, 'MEDIA_TIMEOUT', 'The video took too long to prepare. Try a shorter Reel.')), timeout);
    const guard = watch ? setInterval(async () => {
      try {
        if ((await lstat(watch)).size > maxBytes) stop(new MediaError(413, 'TOO_LARGE', 'This video exceeds the download size limit.'));
      } catch { /* Output may not exist yet. */ }
    }, 400) : null;
    child.stdout.on('data', data => {
      out += data.toString();
      if (out.length > 1024 * 1024) stop(failure(stage));
    });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-4096); });
    function done(error) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (guard) clearInterval(guard);
      signal?.removeEventListener('abort', cancel);
      if (error) reject(error); else resolve(out);
    }
    child.once('error', () => done(new MediaError(503, 'MEDIA_SERVICE_UNAVAILABLE', 'The video processing service is unavailable. Please try later.')));
    child.once('close', code => {
      if (code !== 0 && process.env.MEDIA_FIXTURE_TEST === '1') console.error('Fixture FFmpeg failure:', stage, stderr);
      done(reason || (code === 0 ? null : failure(stage)));
    });
  });
}

async function probe(path, options, requireDuration = false) {
  let info;
  const raw = await run(process.env.FFPROBE_PATH || 'ffprobe', [
    '-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_streams',
    '-show_format', '-of', 'json', path
  ], options);
  try { info = JSON.parse(raw); } catch { throw failure(options.stage); }
  const video = info.streams?.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const audio = info.streams?.find(s => s.codec_type === 'audio');
  const positive = value => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;
  const duration = positive(video?.duration) ?? positive(info.format?.duration);
  if (!video || (requireDuration && !duration) ||
      !Number.isFinite(video.width) || !Number.isFinite(video.height) ||
      video.width < 2 || video.height < 2 || video.width * video.height > 3840 * 2160) throw failure(options.stage);
  return { video, audio, duration, videoDuration: positive(video.duration), format: info.format?.format_name || '' };
}

const compatibleVideo = v => v.codec_name === 'h264' &&
  v.pix_fmt === 'yuv420p' && v.width % 2 === 0 && v.height % 2 === 0 &&
  v.width <= 1920 && v.height <= 1920 && v.level > 0 && v.level <= 42;
const compatibleAudio = a => !a || (a.codec_name === 'aac' && a.profile === 'LC' && a.channels <= 2);

// Remux compatible media first. If its timestamps or container are unusual,
// try a clean H.264/AAC encode instead of rejecting otherwise decodable input.
export async function preparePlayableMp4({ dir, source, maxBytes, signal }) {
  const target = join(dir, 'video.mp4');
  const work = join(dir, 'verified.mp4');
  const st = await lstat(source);
  if (!st.isFile() || st.size === 0) throw failure('source-empty');
  if (st.size > maxBytes) throw new MediaError(413, 'TOO_LARGE', 'This video exceeds the download size limit.');
  const options = { cwd: dir, signal };
  const input = await probe(source, { ...options, timeout: 12_000, stage: 'source-probe' });
  const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';

  async function attempt(copy) {
    const mode = copy ? 'remux' : 'transcode';
    const args = ['-nostdin', '-hide_banner', '-loglevel', 'error',
      '-protocol_whitelist', 'file,pipe', '-i', source, '-map', '0:' + input.video.index];
    if (input.audio) args.push('-map', '0:' + input.audio.index);
    if (copy) args.push('-c:v', 'copy');
    else args.push('-filter_threads', '1', '-vf',
      "scale=w='min(1280,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,fps=30",
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-pix_fmt', 'yuv420p',
      '-profile:v', 'main', '-level:v', '4.0', '-threads', '2');
    if (input.audio) {
      if (copy && compatibleAudio(input.audio)) args.push('-c:a', 'copy');
      else args.push('-c:a', 'aac', '-profile:a', 'aac_low', '-b:a', '128k', '-ac', '2', '-ar', '48000');
    }
    args.push('-movflags', '+faststart', '-f', 'mp4', '-y', work);
    await run(ffmpeg, args, { ...options, timeout: 65_000, watch: work, maxBytes, stage: mode });
    const output = await probe(work, { ...options, timeout: 12_000, stage: mode + '-probe', }, true);
    if (!output.format.split(',').includes('mp4') || !compatibleVideo(output.video) ||
        !compatibleAudio(output.audio) || (input.audio && !output.audio)) throw failure(mode + '-codec');
    // Container duration can include timestamp offsets or unreliable metadata.
    // Only compare explicit video-stream durations, and reject substantial loss.
    if (input.videoDuration && output.videoDuration &&
        output.videoDuration < input.videoDuration - Math.max(2, input.videoDuration * 0.05)) throw failure(mode + '-duration');
    if ((await lstat(work)).size > maxBytes) throw new MediaError(413, 'TOO_LARGE', 'This video exceeds the download size limit.');
    const progress = await run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error',
      '-xerror', '-protocol_whitelist', 'file,pipe', '-err_detect', 'explode', '-threads', '2',
      '-i', work, '-map', '0:v:0', '-map', '0:a:0?', '-progress', 'pipe:1', '-nostats',
      '-f', 'null', '-'], { ...options, timeout: 45_000, stage: mode + '-decode' });
    if (!progress.includes('progress=end') || ![...progress.matchAll(/^frame=\s*(\d+)/gm)].some(m => Number(m[1]) > 0)) throw failure(mode + '-frames');
    await rename(work, target);
    if (source !== target) await rm(source, { force: true });
    return target;
  }

  try {
    if (compatibleVideo(input.video) && compatibleAudio(input.audio)) {
      try { return await attempt(true); }
      catch (error) {
        if (error.code !== 'INVALID_VIDEO' || signal?.aborted) throw error;
        console.warn('Media remux rejected at stage:', error.stage || 'unknown', '; trying compatible encode');
        await rm(work, { force: true });
      }
    }
    return await attempt(false);
  } catch (error) {
    if (error instanceof MediaError) console.warn('Media preparation failed at stage:', error.stage || error.code);
    throw error;
  } finally {
    await rm(work, { force: true }).catch(() => {});
  }
}
