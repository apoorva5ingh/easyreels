import { spawn } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { preparePlayableMp4, MediaError } from './media.js';

export class ReelError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function normalizeReel(value) {
  if (typeof value !== 'string' || value.length > 2048) throw invalid();
  let raw = value.trim().replace(/[\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, '');
  // Social apps sometimes paste a caption along with the URL.
  if (/\s/.test(raw)) {
    const links = raw.match(/https?:\/\/[^\s<>"']+/gi) || [];
    if (links.length !== 1) throw invalid();
    raw = links[0];
  }
  raw = raw.replace(/^[<("'“‘]+|[>)"'”’.,;!?]+$/g, '');
  if (/^(?:www\.|m\.)?instagram\.com\//i.test(raw)) raw = 'https://' + raw;
  // Strict authority check: no userinfo, ports, arbitrary hosts or backslashes.
  if (!/^https?:\/\/(?:www\.|m\.)?instagram\.com\/[^\\\s]+$/i.test(raw)) throw invalid();
  let url;
  try { url = new URL(raw); } catch { throw invalid(); }
  // Do not let URL normalization turn an encoded traversal into an allowed path.
  if (/%|(?:^|\/)\.{1,2}(?:\/|$)/.test(raw.split(/[?#]/)[0])) throw invalid();
  const match = /^\/(?:[A-Za-z0-9_.]{1,30}\/)?reels?\/([A-Za-z0-9_-]{5,64})\/?$/i.exec(url.pathname);
  if (match && !/^\/share\//i.test(url.pathname)) return { shortcode: match[1], url: 'https://www.instagram.com/reel/' + match[1] + '/' };
  const share = /^\/share\/(?:reels?\/)?([A-Za-z0-9_-]{5,128})\/?$/i.exec(url.pathname);
  if (share) return { share: true, url: 'https://www.instagram.com' + url.pathname + url.search };
  throw invalid();
}
function invalid() {
  return new ReelError(400, 'INVALID_LINK', 'Paste an Instagram Reel or Reel share link. You can also paste the full message containing the link.');
}

export async function resolveReel(reel, { signal, request = fetch } = {}) {
  if (!reel.share) return reel;
  const timeout = AbortSignal.timeout(15_000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let current = reel;
  for (let i = 0; i < 5; i++) {
    let response;
    try {
      response = await request(current.url, { redirect: 'manual', signal: combined, headers: { Accept: 'text/html' } });
    } catch {
      if (signal?.aborted) throw new ReelError(499, 'CANCELLED', 'Download cancelled.');
      throw new ReelError(503, 'SHARE_UNAVAILABLE', 'Instagram could not open this share link right now. Open it in Instagram and copy the Reel link again.');
    }
    const location = response.headers.get('location');
    await response.body?.cancel().catch(() => {});
    if (response.status === 429) throw new ReelError(503, 'UPSTREAM_LIMIT', 'Instagram is limiting requests. Try again later or use Instagram’s own download option.');
    if (response.status < 300 || response.status >= 400 || !location) break;
    try {
      const next = new URL(location, current.url);
      // Follow only approved Instagram paths; never follow off-site or login redirects.
      current = normalizeReel(next.href);
      if (!current.share) return current;
    } catch { break; }
  }
  throw new ReelError(422, 'SHARE_UNAVAILABLE', 'Instagram could not resolve this share link to a public Reel. Open the Reel in Instagram, then copy its link again.');
}
function classify(stderr) {
  if (/too many requests|429|rate.limit/i.test(stderr)) return new ReelError(503, 'UPSTREAM_LIMIT', 'Instagram is limiting requests right now. Try again later or use Instagram’s own download option.');
  if (/login|log in|sign in|private|authentication|403|not available|not found|404|restricted/i.test(stderr)) return new ReelError(422, 'REEL_UNAVAILABLE', 'This reel is unavailable to EasyReels. It may be private, deleted, restricted, or Instagram may require login.');
  if (/requested format is not available|no video formats|no suitable formats/i.test(stderr)) return new ReelError(422, 'FORMAT_UNAVAILABLE', 'Instagram did not provide a downloadable video format for this Reel. Try another public Reel.');
  if (/larger than|max.filesize|file is too large/i.test(stderr)) return new ReelError(413, 'TOO_LARGE', 'This video exceeds the download size limit.');
  return new ReelError(502, 'EXTRACT_FAILED', 'Instagram did not return a usable video. Try another public reel or try again later.');
}

export async function extractReel({ url, dir, maxBytes, signal }) {
  const budget = AbortSignal.timeout(150_000);
  const combined = AbortSignal.any([signal, budget]);
  try {
    const source = await downloadSource({ url, dir, maxBytes, signal: combined });
    return await preparePlayableMp4({ dir, source, maxBytes, signal: combined });
  } catch (error) {
    if (budget.aborted && !signal.aborted) throw new ReelError(504, 'TIMEOUT', 'This video took too long to prepare. Try a shorter Reel.');
    if (error instanceof MediaError) {
      console.warn('Media error stage:', error.stage || error.code);
      throw new ReelError(error.status, error.code, error.message);
    }
    throw error;
  }
}

function downloadSource({ url, dir, maxBytes, signal }) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new ReelError(499, 'CANCELLED', 'Download cancelled.'));
    const binary = process.env.YTDLP_PATH || 'yt-dlp';
    const args = [
      '--ignore-config', '--no-cache-dir', '--no-playlist', '--no-progress',
      '--no-mtime', '--abort-on-unavailable-fragments', '--socket-timeout', '15', '--retries', '1', '--fragment-retries', '1',
      '--extractor-retries', '1', '--max-filesize', String(maxBytes),
      '--format', 'best[ext=mp4][vcodec^=avc][acodec^=mp4a]/bestvideo[ext=mp4][vcodec^=avc]+bestaudio[ext=m4a]/best[ext=mp4]/bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4][vcodec^=avc][acodec=none]/best',
      '--merge-output-format', 'mp4/mkv', '--output', join(dir, 'source.%(ext)s'),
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
    function done(error, source) {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearInterval(guard);
      signal.removeEventListener('abort', cancel);
      if (error) reject(error); else resolve(source);
    }
    child.once('error', () => done(new ReelError(503, 'SERVICE_UNAVAILABLE', 'The video service is unavailable. Please try later.')));
    child.once('close', code => {
      if (reason) return done(reason);
      if (code !== 0) return done(classify(stderr));
      try {
        const sources = readdirSync(dir).filter(name => /^source\.(?:mp4|mkv|webm|mov|m4v|flv|avi|ts)$/i.test(name));
        if (sources.length !== 1) return done(classify(stderr));
        const path = join(dir, sources[0]);
        if (!statSync(path).isFile() || statSync(path).size === 0) return done(classify(stderr));
        done(null, path);
      } catch { return done(classify(stderr)); }
    });
  });
}
