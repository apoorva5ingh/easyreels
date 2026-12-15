import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { once } from 'node:events';
import { createApp } from '../server.js';
import { normalizeReel } from '../lib/reels.js';

test('canonicalizes shared Reel links and rejects other hosts and paths', () => {
  assert.deepEqual(normalizeReel('https://instagram.com/reel/Ab_cD-1/?igsh=abc'), { shortcode: 'Ab_cD-1', url: 'https://www.instagram.com/reel/Ab_cD-1/' });
  for (const input of ['http://instagram.com/reel/abcde', 'https://instagram.com.evil.test/reel/abcde', 'https://instagram.com@evil.test/reel/abcde', 'https://instagram.com/p/abcde', 'https://127.0.0.1/reel/abcde', 'https://instagram.com/reel/abcde/extra', 'https://instagram.com:443/reel/abcde', 'https://instagram.com/reel/abcde%2F', null]) assert.throws(() => normalizeReel(input));
});

test('HTTP integration with a mock extractor, not a live Instagram download', async t => {
  const payload = Buffer.from('mock media bytes');
  const app = createApp({ ttl: 1000, limit: 4, extract: async ({ dir }) => {
    const path = join(dir, 'video.mp4'); await writeFile(path, payload); return path;
  } });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await app.locals.close(); server.closeAllConnections(); await new Promise(r => server.close(r)); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (body, headers = {}) => fetch(base + '/api/download', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  assert.equal((await fetch(base + '/health')).status, 200);
  for (const path of ['/', '/how-to-use/', '/faq/', '/privacy/', '/terms/', '/copyright/', '/contact/', '/robots.txt', '/sitemap.xml', '/social.png']) assert.equal((await fetch(base + path)).status, 200, path);
  assert.equal((await fetch(base + '/missing')).status, 404);
  assert.equal((await post({ url: 'https://evil.test/reel/abcde', permission: true })).status, 400);
  assert.equal((await post({ url: 'https://instagram.com/reel/abcde' })).status, 400);
  assert.equal((await post({ url: 'https://instagram.com/reel/abcde', permission: true }, { Origin: 'https://evil.test' })).status, 403);
  const good = await post({ url: 'https://instagram.com/reel/abcde', permission: true });
  assert.equal(good.status, 200);
  const data = await good.json();
  const media = await fetch(base + data.downloadUrl);
  assert.match(media.headers.get('content-disposition'), /attachment/);
  assert.equal(media.headers.get('content-type'), 'video/mp4');
  assert.deepEqual(Buffer.from(await media.arrayBuffer()), payload);
  const range = await fetch(base + data.previewUrl, { headers: { Range: 'bytes=0-3' } });
  assert.equal(range.status, 206);
  assert.equal(await range.text(), 'mock');
  assert.match(range.headers.get('content-disposition'), /inline/);
  await new Promise(r => setTimeout(r, 1100));
  assert.equal((await fetch(base + data.downloadUrl)).status, 404);
  await post({ url: 'https://evil.test', permission: true });
  assert.equal((await post({ url: 'https://instagram.com/reel/abcde', permission: true })).status, 429);
});
