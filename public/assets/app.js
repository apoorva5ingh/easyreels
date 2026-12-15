const root = document.documentElement;
const theme = document.querySelector('#theme');
const preferred = () => matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
try { const saved = localStorage.getItem('easyreels-theme'); if (saved === 'light' || saved === 'dark') root.dataset.theme = saved; } catch {}
function themeLabel() {
  const current = root.dataset.theme || preferred();
  if (theme) { theme.textContent = current === 'dark' ? 'Light mode' : 'Dark mode'; theme.setAttribute('aria-pressed', String(current === 'dark')); }
}
themeLabel();
const themeQuery = matchMedia('(prefers-color-scheme: dark)');
if (themeQuery.addEventListener) themeQuery.addEventListener('change', themeLabel);
else themeQuery.addListener?.(themeLabel);
theme?.addEventListener('click', () => {
  root.dataset.theme = (root.dataset.theme || preferred()) === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem('easyreels-theme', root.dataset.theme); } catch {}
  themeLabel();
});

fetch('/api/config').then(r => { if (!r.ok) throw Error(); return r.json(); }).then(config => {
  document.querySelectorAll('[data-max]').forEach(el => { el.textContent = config.maxMB + ' MB'; });
  document.querySelectorAll('[data-contact]').forEach(el => {
    if (!config.contactEmail) return;
    const a = document.createElement('a');
    a.href = 'mailto:' + config.contactEmail;
    a.textContent = config.contactEmail;
    el.replaceChildren(document.createTextNode('Email: '), a);
  });
  document.querySelectorAll('[data-instagram]').forEach(el => {
    if (!config.instagram) return;
    const a = document.createElement('a');
    a.href = 'https://www.instagram.com/' + encodeURIComponent(config.instagram) + '/';
    a.textContent = '@' + config.instagram;
    el.replaceChildren(document.createTextNode('Instagram: '), a);
    el.hidden = false;
  });
}).catch(() => { /* The public support link remains usable. */ });

const form = document.querySelector('#download-form');
if (form) {
  const input = document.querySelector('#reel-url');
  const submit = document.querySelector('#submit');
  const status = document.querySelector('#status');
  const result = document.querySelector('#result');
  const video = document.querySelector('#preview');
  const save = document.querySelector('#save');
  const open = document.querySelector('#open-video');
  const cancel = document.querySelector('#cancel');
  let controller, expires, expiryTimer;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  function message(text, kind = 'info') { status.textContent = text; status.dataset.kind = kind; }
  function resetResult() {
    clearTimeout(expiryTimer);
    result.hidden = true; video.pause(); video.removeAttribute('src'); video.load();
    save.removeAttribute('href'); open.removeAttribute('href');
  }
  document.querySelector('#paste').addEventListener('click', async () => {
    try {
      if (!navigator.clipboard?.readText) throw Error();
      input.value = (await navigator.clipboard.readText()).trim();
      input.focus();
    } catch { input.focus(); message('Tap and hold the box, then choose Paste.'); }
  });
  cancel.addEventListener('click', () => controller?.abort());
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (controller) return;
    resetResult();
    const url = input.value.trim();
    if (!url || url.length > 2048) {
      message('Paste an Instagram Reel link or the full share message.', 'error');
      input.focus(); return;
    }
    if (!document.querySelector('#permission').checked) { message('Please confirm you have permission to download this reel.', 'error'); return; }
    controller = new AbortController();
    submit.disabled = true; submit.textContent = 'Getting your video…'; cancel.hidden = false;
    message('Getting your video and checking MP4 compatibility…');
    const timeout = setTimeout(() => controller?.abort(), 170_000);
    try {
      const response = await fetch('/api/download', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url, permission: true }), signal: controller.signal });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw Error(data.message || 'The service is unavailable. Try again later.');
      if (!/^\/api\/media\/[a-f0-9]{48}$/.test(data.downloadUrl) || data.previewUrl !== data.downloadUrl + '?inline=1') throw Error('No usable download was returned.');
      video.src = data.previewUrl;
      save.href = data.downloadUrl;
      save.download = data.filename;
      open.href = data.previewUrl;
      expires = Date.now() + data.expiresIn * 1000;
      document.querySelector('#file-info').textContent = 'MP4 · ' + (data.bytes / 1024 / 1024).toFixed(1) + ' MB · link available for ' + Math.round(data.expiresIn / 60) + ' minutes';
      result.hidden = false;
      message(ios ? 'Your video is ready. Tap Download MP4 or open the video to save it.' : 'Your video is ready. Tap Download MP4 to save it.');
      // Keep downloads user-initiated: browsers may block asynchronous clicks.
      save.focus({ preventScroll: true });
      expiryTimer = setTimeout(() => { resetResult(); message('This download link expired. Paste the reel again.', 'error'); }, Math.max(0, expires - Date.now()));
    } catch (error) {
      message(error.name === 'AbortError' ? 'Download cancelled or timed out. You can try again.' : (error.message || 'Unable to download this reel.'), 'error');
    } finally {
      clearTimeout(timeout);
      controller = null; submit.disabled = false; submit.textContent = 'Download'; cancel.hidden = true;
    }
  });
  video.addEventListener('error', () => {
    if (!result.hidden && video.getAttribute('src')) message('Preview could not play in this browser. Try Download MP4 and open it in your device’s video player.', 'error');
  });
  for (const link of [save, open]) link.addEventListener('click', event => {
    if (Date.now() >= expires) { event.preventDefault(); resetResult(); message('The link expired. Paste the reel again.', 'error'); }
  });
}
