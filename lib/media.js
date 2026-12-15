import { spawn } from 'node:child_process';
import { lstat, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

export class MediaError extends Error {
  constructor(status, code, message) {
    super(message); this.status = status; this.code = code;
  }
}

function failure() {
  return new MediaError(422, 'INVALID_VIDEO', 'Instagram returned an incomplete or unsupported video. No broken file was sent. Try another Reel or use Instagram’s own download option.');
}

function run(binary, args, { signal, timeout = 45_000, cwd, maxBytes, watch } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new MediaError(499, 'CANCELLED', 'Download cancelled.'));
    const child = spawn(binary, args, { cwd, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', reason, finished = false;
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
      if (out.length > 1024 * 1024) stop(failure());
    });
    child.stderr.resume();
    function done(error) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (guard) clearInterval(guard);
      signal?.removeEventListener('abort', cancel);
      if (error) reject(error); else resolve(out);
    }
    child.once('error', () => done(new MediaError(503, 'MEDIA_SERVICE_UNAVAILABLE', 'The video processing service is unavailable. Please try later.')));
    child.once('close', code => done(reason || (code === 0 ? null : failure())));
  });
}

async function probe(path, options) {
  let info;
  const raw = await run(process.env.FFPROBE_PATH || 'ffprobe', [
    '-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_streams',
    '-show_format', '-of', 'json', path
  ], options);
  try { info = JSON.parse(raw); } catch { throw failure(); }
  const video = info.streams?.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const audio = info.streams?.find(s => s.codec_type === 'audio');
  const duration = Number(info.format?.duration || video?.duration);
  if (!video || !Number.isFinite(duration) || duration <= 0 ||
      !Number.isFinite(video.width) || !Number.isFinite(video.height) ||
      video.width < 2 || video.height < 2 || video.width * video.height > 3840 * 2160) throw failure();
  return { video, audio, duration, format: info.format?.format_name || '' };
}

const compatibleVideo = v => v.codec_name === 'h264' &&
  v.pix_fmt === 'yuv420p' && v.width % 2 === 0 && v.height % 2 === 0 &&
  v.width <= 1920 && v.height <= 1920 && v.level > 0 && v.level <= 42;
const compatibleAudio = a => !a || (a.codec_name === 'aac' && a.profile === 'LC' && a.channels <= 2);

// Never advertise a file based on its extension alone. Remux or transcode,
// then verify the resulting streams and decode the complete video.
export async function preparePlayableMp4({ dir, source, maxBytes, signal }) {
  const target = join(dir, 'video.mp4');
  const work = join(dir, 'verified.mp4');
  const st = await lstat(source);
  if (!st.isFile() || st.size === 0) throw failure();
  if (st.size > maxBytes) throw new MediaError(413, 'TOO_LARGE', 'This video exceeds the download size limit.');
  const options = { cwd: dir, signal };
  const input = await probe(source, { ...options, timeout: 12_000 });
  const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
  const args = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-xerror',
    '-protocol_whitelist', 'file,pipe', '-err_detect', 'explode', '-threads', '2',
    '-i', source, '-map', '0:' + input.video.index];
  if (input.audio) args.push('-map', '0:' + input.audio.index);
  if (compatibleVideo(input.video)) args.push('-c:v', 'copy');
  else args.push('-vf', "scale=w='min(1280,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,fps=30",
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', '-pix_fmt', 'yuv420p',
    '-profile:v', 'main', '-level:v', '4.0', '-threads', '2');
  if (input.audio) {
    if (compatibleAudio(input.audio)) args.push('-c:a', 'copy');
    else args.push('-c:a', 'aac', '-profile:a', 'aac_low', '-b:a', '128k', '-ac', '2', '-ar', '48000');
  }
  args.push('-map_metadata', '-1', '-map_chapters', '-movflags', '+faststart',
    '-tag:v', 'avc1', '-f', 'mp4', '-y', work);
  try {
    await run(ffmpeg, args, { ...options, timeout: 65_000, watch: work, maxBytes });
    const output = await probe(work, { ...options, timeout: 12_000 });
    if (!output.format.split(',').includes('mp4') || !compatibleVideo(output.video) ||
        !compatibleAudio(output.audio) || (input.audio && !output.audio) ||
        Math.abs(input.duration - output.duration) > Math.max(2, input.duration * 0.05)) throw failure();
    if ((await lstat(work)).size > maxBytes) throw new MediaError(413, 'TOO_LARGE', 'This video exceeds the download size limit.');
    await run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-xerror',
      '-protocol_whitelist', 'file,pipe', '-err_detect', 'explode', '-threads', '2',
      '-i', work, '-map', '0:v:0', '-map', '0:a:0?', '-f', 'null', '-'], { ...options, timeout: 35_000 });
    await rename(work, target);
    if (source !== target) await rm(source, { force: true });
    return target;
  } finally {
    await rm(work, { force: true }).catch(() => {});
  }
}
