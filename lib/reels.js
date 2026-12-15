import { spawn } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

export class ReelError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function normalizeReel(value) {
  if (typeof value !== 'string' || value.length > 2048) throw invalid();
  const match = /^https:\/\/(?:www\.|m\.)?instagram\.com\/reel\/([A-Za-z0-9_-]{5,64})\/?(?:[?#][^\s]*)?$/i.exec(value.trim());
  if (!match) throw invalid();
  return { shortcode: match[1], url: 'https://www.instagram.com/reel/' + match[1] + '/' };
}
function invalid() {
  return new ReelError(400, 'INVALID_LINK', 'Paste a full Instagram Reel link, starting with https://www.instagram.com/reel/.');
}
function classify(stderr) {
  if (/too many requests|429|rate.limit/i.test(stderr)) return new ReelError(503, 'UPSTREAM_LIMIT', 'Instagram is limiting requests right now. Try again later or use Instagram’s own download option.');
  if (/login|log in|sign in|private|authentication|403|not available|not found|404|restricted/i.test(stderr)) return new ReelError(422, 'REEL_UNAVAILABLE', 'This reel is unavailable to EasyReels. It may be private, deleted, restricted, or Instagram may require login.');
  if (/larger than|max.filesize|file is too large/i.test(stderr)) return new ReelError(413, 'TOO_LARGE', 'This video exceeds the download size limit.');
  return new ReelError(502, 'EXTRACT_FAILED', 'Instagram did not return a usable video. Try another public reel or try again later.');
}

export function extractReel({ url, dir, maxBytes, signal }) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new ReelError(499, 'CANCELLED', 'Download cancelled.'));
    const binary = process.env.YTDLP_PATH || 'yt-dlp';
    const args = [
      '--ignore-config', '--no-cache-dir', '--no-playlist', '--no-progress',
      '--no-mtime', '--socket-timeout', '15', '--retries', '1', '--fragment-retries', '1',
      '--extractor-retries', '1', '--max-filesize', String(maxBytes),
      '--format', 'best[ext=mp4][vcodec^=avc][acodec^=mp4a]/bestvideo[ext=mp4][vcodec^=avc]+bestaudio[ext=m4a]/best[ext=mp4][vcodec^=avc][acodec=none]',
      '--merge-output-format', 'mp4', '--output', join(dir, 'video.%(ext)s'),
      '--', url
    ];
    const child = spawn(binary, args, { cwd: dir, shell: false, detached: process.platform !== 'win32', stdio: ['ignore', 'ignore', 'pipe'], env: { PATH: process.env.PATH, HOME: dir, LANG: 'C.UTF-8', SystemRoot: process.env.SystemRoot } });
    let stderr = '', reason, settled = false;
    function stop(error) {
      if (reason) return;
      reason = error;
      try {
        if (child.pid && process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch { /* already exited */ }
    }
    const cancel = () => stop(new ReelError(499, 'CANCELLED', 'Download cancelled.'));
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    const timeout = setTimeout(() => stop(new ReelError(504, 'TIMEOUT', 'This reel took too long. Please try again.')), 90_000);
    const guard = setInterval(() => {
      try {
        let total = 0;
        for (const name of readdirSync(dir)) {
          try { total += statSync(join(dir, name)).size; } catch { /* file moved */ }
        }
        if (total > maxBytes * 3) stop(new ReelError(413, 'TOO_LARGE', 'This video exceeds the download size limit.'));
      } catch { /* directory may be closing */ }
    }, 500);
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-8192); });
    function done(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearInterval(guard);
      signal.removeEventListener('abort', cancel);
      if (error) reject(error); else resolve(join(dir, 'video.mp4'));
    }
    child.once('error', () => done(new ReelError(503, 'SERVICE_UNAVAILABLE', 'The video service is unavailable. Please try later.')));
    child.once('close', code => {
      if (reason) return done(reason);
      if (code !== 0) return done(classify(stderr));
      try {
        if (!statSync(join(dir, 'video.mp4')).isFile()) return done(classify(stderr));
      } catch { return done(classify(stderr)); }
      done();
    });
  });
}
