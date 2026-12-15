# EasyReels

**Save a reel. Keep it simple.**

A small, mobile-first Instagram Reel downloader by **Apoorva Deep Singh**.

Target domain: https://easyreels.net

No accounts. No advertising. No private Reel access. Only download content you own or have permission to use.

## Run locally

Install Node.js 22+, Python 3 and FFmpeg. Install yt-dlp using its official instructions: https://github.com/yt-dlp/yt-dlp#installation.

    cp .env.example .env
    npm install
    npm run check
    npm test
    npm start

Open http://localhost:3000. On Linux you can also run the complete Docker image:

    docker build -t easyreels .
    docker run --rm -p 3000:3000 -e PORT=3000 -e NODE_ENV=development easyreels

The included tests use mocked extraction; they do not prove Instagram connectivity.

## Deploy to Render

1. Sign in at https://dashboard.render.com.
2. New → Blueprint → connect apoorva5ingh/easyreels → select main.
3. Select a free instance or upgrade according to your actual traffic. Fill CONTACT_EMAIL with an address you explicitly want public. Click Deploy/Apply.
4. Alternatively, New → Web Service → select the repo, main, Docker runtime, root directory blank, Dockerfile path ./Dockerfile, Docker command blank (uses CMD). Set the environment below and health check /health.
5. Render builds the Dockerfile (Node, FFmpeg, Python, yt-dlp and npm dependencies). The start command is npm start, executed by Docker CMD. Render provides PORT automatically.
6. Test the exact onrender.com URL displayed by Render and its /health endpoint.
7. Settings → Custom Domains → Add Custom Domain → easyreels.net. At your DNS provider add A @ 216.24.57.1 (or ALIAS/ANAME to the actual Render hostname) and CNAME www to the exact Render hostname. Remove conflicting web A/AAAA/CNAME records for @ and www only; leave email records intact. Cloudflare users should follow Render's flattening guidance and use DNS-only until verified.
8. Click Verify in Render. Wait for the dashboard to show the TLS certificate as issued. Test https://easyreels.net and https://www.easyreels.net.
9. Set CONTACT_INSTAGRAM to your real public Instagram username if desired. Neither address nor handle is invented or published by default. The default contact route is a public GitHub issue; configure a private email before public launch, especially for copyright/privacy requests.

Environment:

| Name | Value / purpose |
| --- | --- |
| NODE_ENV | production |
| PUBLIC_ORIGIN | https://easyreels.net |
| PORT | Render sets automatically; local default 3000 |
| MAX_FILE_MB | 50 |
| MAX_CONCURRENT | 2 |
| MAX_READY | 8 |
| CONTACT_EMAIL | Your chosen public support email |
| CONTACT_INSTAGRAM | Optional public Instagram handle, without @ |
| YTDLP_PATH | Optional path override, defaults to yt-dlp |

Render documentation: https://render.com/docs/custom-domains and https://render.com/docs/configure-other-dns

## API

POST /api/download with JSON containing url (full HTTPS Instagram Reel URL) and permission (true). Returns a temporary downloadUrl, previewUrl, filename, bytes and expiresIn. GET downloadUrl sends the file as an attachment; GET previewUrl supports byte ranges for browser playback. GET /health reports process readiness, not Instagram availability.

Only canonical instagram.com/reel URLs are passed to the extractor. No shell, no cookies, no credentials, no proxy rotation. CORS allows the production domain and the Render-provided service URL. Rate limits are per instance and in memory. Temporary files expire after ten minutes; active transfers are allowed to finish. Do not horizontally scale without replacing local state and rate limits with shared equivalents. Review hosting storage/bandwidth limits before public launch.

## Test before sharing

- iPhone Safari and iPad Safari: paste, consent, prepare, tap Download MP4, open Files/Downloads, Share → Save Video where offered.
- Android Chrome: paste, download, play from Downloads, verify sound and orientation.
- Desktop Chrome, Firefox, Edge, Safari: download and preview, keyboard navigation, visible focus, light/dark theme.
- Try a Reel you own, one with permission, a private/deleted Reel, malformed links and non-Instagram links.
- Check error messages, rate limit, expired links, response headers and HTTPS.
- Verify every footer page, sitemap, robots, real contact email and DNS.
- Run npm run check and npm test after changes.

## Known limits

Instagram can block anonymous extraction, including from a Render IP. No service can guarantee every public Reel. The app fails clearly instead of bypassing login or private-content restrictions. yt-dlp is refreshed when the Docker image is rebuilt without a cached install layer; keep it updated and test with authorized media. Free Render instances may sleep and are not appropriate for guaranteed uptime. No dependency lockfile was initially committed; generate and commit one using npm install before relying on reproducible builds. The legal pages are draft operational policies, not legal advice; review applicable privacy, copyright, platform terms and DMCA obligations before public launch.

© 2026 Apoorva Deep Singh / EasyReels. All rights reserved.

EasyReels is not affiliated with, endorsed by or connected to Instagram or Meta.
