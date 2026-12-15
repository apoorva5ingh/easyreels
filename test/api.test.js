import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { once } from 'node:events';
import { createApp } from '../server.js';
import { normalizeReel, resolveReel } from '../lib/reels.js';

test('canonicalizes shared Reel links and rejects other hosts and paths', () => {
  assert.deepEqual(normalizeReel('https://instagram.com/reel/Ab_cD-1/?igsh=abc'), { shortcode: 'Ab_cD-1', url: 'https://www.instagram.com/reel/Ab_cD-1/' });
  for (const input of ['https://instagram.com.evil.test/reel/abcde', 'https://instagram.com@evil.test/reel/abcde', 'https://instagram.com/p/abcde', 'https://127.0.0.1/reel/abcde', 'https://instagram.com/reel/abcde/extra', 'https://instagram.com:443/reel/abcde', 'https://instagram.com/reel/abcde%2F', null]) assert.throws(() => normalizeReel(input));
});

test('accepts mobile share text and common Reel URL variants', () => {
  const expected = { shortcode: 'Ab_cD-1', url: 'https://www.instagram.com/reel/Ab_cD-1/' };
  for (const input of [
    'instagram.com/reel/Ab_cD-1', 'http://m.instagram.com/reels/Ab_cD-1/',
    'https://www.instagram.com/creator.name/reel/Ab_cD-1/?igsh=abc',
    'Check this out! https://www.instagram.com/reel/Ab_cD-1/?igsh=abc',
    'https://instagram.com/reel/Ab_cD-1/\u200b'
  ]) assert.deepEqual(normalizeReel(input), expected);
  for (const input of [
    'https://evil.test/reel/Ab_cD-1', 'https://instagram.com.evil.test/reel/Ab_cD-1',
    'https://instagram.com/x/../reel/Ab_cD-1', 'https://instagram.com/%2e%2e/reel/Ab_cD-1',
    'https://instagram.com/reel/Ab_cD-1 https://evil.test/foo'
  ]) assert.throws(() => normalizeReel(input));
});

test('resolves only Instagram Reel share redirects', async () => {
  const share = normalizeReel('https://www.instagram.com/share/reel/_69O6RoGd');
  assert.equal(share.share, true);
  const request = async (url, options) => {
    assert.equal(url, share.url);
    assert.equal(options.redirect, 'manual');
    return new Response(null, { status: 302, headers: { location: '/reel/Ab_cD-1/?igsh=abc' } });
  };
  assert.deepEqual(await resolveReel(share, { request }), { shortcode: 'Ab_cD-1', url: 'https://www.instagram.com/reel/Ab_cD-1/' });
  for (const location of ['https://evil.test/reel/Ab_cD-1', '/accounts/login/', '/p/Ab_cD-1/']) {
    let calls = 0;
    await assert.rejects(resolveReel(share, { request: async () => {
      calls++;
      return new Response(null, { status: 302, headers: { location } });
    } }), { code: 'SHARE_UNAVAILABLE' });
    assert.equal(calls, 1);
  }
});

test('HTTP integration with a mock extractor, not a live Instagram download', async t => {
  const payload = Buffer.from('mock media bytes');
  const app = createApp({ ttl: 3000, limit: 4, extract: async ({ dir }) => {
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
  const good = await post({ url: 'Watch this https://instagram.com/creator/reel/abcde/?igsh=123', permission: true });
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
  await new Promise(r => setTimeout(r, 3100));
  assert.equal((await fetch(base + data.downloadUrl)).status, 404);
  await post({ url: 'https://evil.test', permission: true });
  assert.equal((await post({ url: 'https://instagram.com/reel/abcde', permission: true })).status, 429);
});
