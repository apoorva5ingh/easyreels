import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import { randomBytes } from 'node:crypto';
import { mkdtemp, lstat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeReel, resolveReel, ReelError, extractReel } from './lib/reels.js';

const here = dirname(fileURLToPath(import.meta.url));
const isProd = process.env.NODE_ENV === 'production';
const bounded = (value, fallback, min, max) => {
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};

export function createApp({ extract = extractReel, resolveShare = resolveReel, ttl = 600_000, limit = 6 } = {}) {
  const app = express();
  const maxBytes = bounded(process.env.MAX_FILE_MB, 50, 5, 100) * 1024 * 1024;
  const maxActive = bounded(process.env.MAX_CONCURRENT, 1, 1, 4);
  const maxReady = bounded(process.env.MAX_READY, 8, 2, 16);
  const origin = process.env.PUBLIC_ORIGIN || 'https://easyreels.net';
  const allowed = new Set([origin, 'https://easyreels.net', 'https://www.easyreels.net']);
  if (process.env.RENDER_EXTERNAL_URL) allowed.add(process.env.RENDER_EXTERNAL_URL.replace(/\/$/, ''));
  if (!isProd) { allowed.add('http://localhost:3000'); allowed.add('http://127.0.0.1:3000'); }
  const ready = new Map(), controllers = new Set();
  let active = 0, closing = false;

  app.disable('x-powered-by');
  // Render terminates TLS at its proxy. Do not blindly trust every forwarded hop.
  app.set('trust proxy', process.env.RENDER === 'true' ? 1 : false);
  app.use(helmet({
    contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"], imgSrc: ["'self'", 'data:'], mediaSrc: ["'self'"], connectSrc: ["'self'"], objectSrc: ["'none'"], upgradeInsecureRequests: isProd ? [] : null } },
    referrerPolicy: { policy: 'no-referrer' },
    strictTransportSecurity: isProd ? undefined : false
  }));
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.headers.origin && !allowed.has(req.headers.origin)) return res.status(403).json({ code: 'ORIGIN_DENIED', message: 'This origin is not allowed.' });
    next();
  }, cors({ origin: (o, cb) => cb(null, !!o && allowed.has(o)), methods: ['GET', 'HEAD', 'POST'], allowedHeaders: ['Content-Type'], credentials: false }));
  app.use(express.json({ limit: '12kb' }));
  const limited = (req, res) => res.status(429).json({ code: 'RATE_LIMIT', message: 'Too many requests. Please wait a few minutes and try again.' });
  const prepareLimit = rateLimit({ windowMs: 10 * 60_000, limit, standardHeaders: 'draft-8', legacyHeaders: false, handler: limited });
  const mediaLimit = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false, handler: limited });

  async function remove(token, entry) {
    if (entry.readers || entry.removing) return;
    entry.removing = true;
    try { await rm(entry.dir, { recursive: true, force: true }); ready.delete(token); }
    catch { entry.removing = false; console.error('Temporary file cleanup failed'); }
  }
  const sweep = setInterval(() => {
    for (const [token, entry] of ready) if (entry.expires <= Date.now()) void remove(token, entry);
  }, 15_000);
  sweep.unref();

  app.get('/health', (req, res) => res.status(closing ? 503 : 200).json({ status: closing ? 'stopping' : 'ok' }));
  app.get('/api/config', (req, res) => {
    const email = process.env.CONTACT_EMAIL || '';
    const handle = (process.env.CONTACT_INSTAGRAM || '').replace(/^@/, '');
    res.json({ maxMB: maxBytes / 1024 / 1024, contactEmail: /^[A-Za-z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email) ? email : '', instagram: /^[A-Za-z0-9_.]{1,30}$/.test(handle) ? handle : '' });
  });

  app.post('/api/download', prepareLimit, async (req, res, next) => {
    let reel;
    try {
      if (!req.is('application/json')) throw new ReelError(415, 'CONTENT_TYPE', 'Send a JSON request.');
      reel = normalizeReel(req.body?.url);
      if (req.body?.permission !== true) throw new ReelError(400, 'PERMISSION_REQUIRED', 'Confirm you own the video or have permission to download it.');
    } catch (e) { return next(e); }
    if (closing || active >= maxActive || ready.size + active >= maxReady) {
      res.set('Retry-After', '30');
      return res.status(503).json({ code: 'BUSY', message: 'EasyReels is busy. Try again in a little while.' });
    }
    active++;
    const controller = new AbortController();
    controllers.add(controller);
    const disconnect = () => { if (!res.writableEnded) controller.abort(); };
    res.once('close', disconnect);
    let dir, keep = false;
    try {
      reel = await resolveShare(reel, { signal: controller.signal });
      dir = await mkdtemp(join(tmpdir(), 'easyreels-'));
      const file = await extract({ url: reel.url, dir, maxBytes, signal: controller.signal });
      if (controller.signal.aborted) return;
      if (resolve(file) !== join(dir, 'video.mp4')) throw new ReelError(502, 'EXTRACT_FAILED', 'No compatible MP4 was returned.');
      const st = await lstat(file);
      if (!st.isFile() || st.size < 1) throw new ReelError(502, 'EXTRACT_FAILED', 'No compatible MP4 was returned.');
      if (st.size > maxBytes) throw new ReelError(413, 'TOO_LARGE', 'This video exceeds the download size limit.');
      const token = randomBytes(24).toString('hex');
      ready.set(token, { dir, file, expires: Date.now() + ttl, readers: 0, filename: 'easyreels-' + reel.shortcode + '.mp4' });
      keep = true;
      res.json({ downloadUrl: '/api/media/' + token, previewUrl: '/api/media/' + token + '?inline=1', filename: 'easyreels-' + reel.shortcode + '.mp4', bytes: st.size, expiresIn: Math.floor(ttl / 1000) });
    } catch (e) {
      if (!controller.signal.aborted) {
        console.warn('Reel preparation failed:', e instanceof ReelError ? e.code : 'SERVER_ERROR');
        next(e);
      }
    } finally {
      active--;
      controllers.delete(controller);
      res.off('close', disconnect);
      if (dir && !keep) await rm(dir, { recursive: true, force: true }).catch(() => console.error('Temporary file cleanup failed'));
    }
  });

  app.get('/api/media/:token', mediaLimit, (req, res, next) => {
    const token = req.params.token;
    const entry = /^[a-f0-9]{48}$/.test(token) && ready.get(token);
    if (!entry || entry.expires <= Date.now() || entry.removing) return res.status(404).json({ code: 'EXPIRED', message: 'This download link expired. Paste the reel again.' });
    entry.readers++;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      entry.readers--;
      if (entry.expires <= Date.now()) void remove(token, entry);
    };
    res.once('finish', release);
    res.once('close', release);
    res.type('video/mp4');
    res.set('Content-Disposition', (req.query.inline === '1' ? 'inline' : 'attachment') + '; filename="' + entry.filename + '"');
    res.sendFile(entry.file, { cacheControl: false, acceptRanges: true, lastModified: false }, err => {
      release();
      if (err && !res.headersSent && !res.destroyed) next(err);
      else if (err && !res.destroyed) res.destroy();
    });
  });

  app.use('/api', (req, res) => res.status(404).json({ code: 'NOT_FOUND', message: 'API endpoint not found.' }));
  app.use(express.static(join(here, 'public'), { maxAge: 0, index: 'index.html', dotfiles: 'deny' }));
  app.use((req, res) => res.status(404).sendFile(join(here, 'public', '404.html')));
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof ReelError) {
      if (err.status === 503) res.set('Retry-After', '60');
      return res.status(err.status).json({ code: err.code, message: err.message });
    }
    if (err.type === 'entity.parse.failed') return res.status(400).json({ code: 'INVALID_JSON', message: 'Invalid request data.' });
    if (err.type === 'entity.too.large') return res.status(413).json({ code: 'REQUEST_TOO_LARGE', message: 'Request is too large.' });
    if (err.status === 416) return res.status(416).end();
    console.error('Request failed:', err.code || err.name || 'Error');
    return res.status(500).json({ code: 'SERVER_ERROR', message: 'Something went wrong. Try again later.' });
  });
  app.locals.close = async () => {
    closing = true;
    clearInterval(sweep);
    for (const controller of controllers) controller.abort();
    for (const [token, entry] of ready) { entry.expires = 0; await remove(token, entry); }
  };
  return app;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = createApp();
  const port = bounded(process.env.PORT, 3000, 1, 65535);
  const server = app.listen(port, '0.0.0.0', () => console.log('EasyReels listening on port ' + port));
  server.requestTimeout = 180_000;
  server.headersTimeout = 20_000;
  for (const event of ['SIGTERM', 'SIGINT']) process.once(event, () => {
    void app.locals.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
