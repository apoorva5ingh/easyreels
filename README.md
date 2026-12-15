<div align="center">

<img src="public/favicon.svg" width="76" alt="EasyReels logo">

# EasyReels

**Save a reel. Keep it simple.**

A little tool for keeping the videos you're allowed to keep.

[![Open EasyReels](https://img.shields.io/badge/Open%20EasyReels-235c40?style=for-the-badge&logo=render&logoColor=white)](https://easyreels-mvrw.onrender.com)

![Node.js](https://img.shields.io/badge/Node.js-22-339933?style=flat-square&logo=node.js&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-Vanilla-F7DF1E?style=flat-square&logo=javascript&logoColor=black)
![Docker](https://img.shields.io/badge/Docker-Ready-2496ED?style=flat-square&logo=docker&logoColor=white)

</div>

---

### The idea

Downloading a reel shouldn't mean navigating a dozen buttons. EasyReels turns a public Instagram Reel link into an MP4 you can save, without an account or unnecessary clutter.

### Three little steps

| 01 — Copy | 02 — Paste | 03 — Save |
| :---: | :---: | :---: |
| Copy a Reel or short share link. | Paste it and confirm permission. | Download your MP4. |

Works in modern phone, tablet and desktop browsers. On iPhone or iPad, open the downloaded file in **Files → Share → Save Video**, when available.

### What's inside?

- Clean, responsive interface with light and dark themes.
- MP4 downloads and video previews.
- Link validation, rate limiting and automatic temporary-file cleanup.
- No sign-up, ads or Instagram credentials.

**Under the hood:** HTML · CSS · JavaScript · Express · yt-dlp · FFmpeg · Docker · Render.

<details>
<summary><strong>For developers — run it yourself</strong></summary>

Install Node.js 22, yt-dlp and FFmpeg, then:

```bash
git clone https://github.com/apoorva5ingh/easyreels.git
cd easyreels
cp .env.example .env
npm install
npm test
npm start
```

Open http://localhost:3000. The repository also includes a Dockerfile and Render Blueprint. Set a public support email using `CONTACT_EMAIL` before launching your own instance. Tests use mocked extraction, not live Instagram requests.

</details>

> **A note on downloads:** Only download content you own or have permission to use. Private or restricted reels are not supported. Instagram may block automated downloads, and free hosting may take time to wake up.

---

<div align="center">

Built by **[Apoorva Deep Singh](https://github.com/apoorva5ingh)**

[Visit EasyReels](https://easyreels-mvrw.onrender.com) · [Report an issue](https://github.com/apoorva5ingh/easyreels/issues)

<sub>© 2026 Apoorva Deep Singh / EasyReels. All rights reserved.</sub>

<sub>Not affiliated with, endorsed by or connected to Instagram or Meta.</sub>

</div>
