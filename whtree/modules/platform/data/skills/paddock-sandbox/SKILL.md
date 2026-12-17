---
name: paddock-sandbox
description: The rules for apps that run in a WebHare paddock - sandboxed, relative URLs, no external scripts or CDNs, no cookies or persistent storage, allowed file types and limits. Load this before building or changing a paddock app.
---

# What's different in a paddock

A paddock app is served by a paddock page in a WebHare site, to users who are logged in to that site and have a
right on the paddock. It runs **sandboxed**: the browser gives it an opaque origin of its own, separate from the
site. Build the app with that in mind:

- **It starts at `index.html`** in the root of the version. WebHare adds a `<base>` element and a `<script>` to its
  `<head>`. Don't add a `<base>` element yourself.
- **Use relative URLs only** (`./assets/app.js`, `img/logo.png`, never `/assets/app.js` or the site's host). The app
  can be placed anywhere in a site, and each version's files are served from a different URL.
- **No external scripts, stylesheets, fonts or CDNs.** The Content-Security-Policy only allows the app's own files,
  so bundle all dependencies with the app. `fetch` only works for the app's own files and the `paddock` API.
- **No server-side code.** Only static files of these types are allowed: `.html .htm .js .mjs .css .json .map
  .webmanifest .txt .md .csv .svg .png .jpg .jpeg .gif .webp .avif .ico .woff .woff2 .ttf .otf .wasm .mp3 .ogg .wav
  .mp4 .webm .pdf`. Other files are refused.
- **No cookies, no persistent storage, no service workers.** `document.cookie` and IndexedDB throw. `localStorage`
  and `sessionStorage` work but are kept in memory: they're empty again after a reload.
- **Allowed:** scripts (including modules, inline scripts, `eval` and WebAssembly), forms, `alert`/`confirm`/`prompt`,
  downloads and popups (links with `target="_blank"` open normally).
- **Routing:** use hash-based routing (`#/page`) for multiple screens; the page URL itself must not change.
- **Who's using it:** call `paddock.getMeta()` for the user's name and email (see the paddock-api skill). Don't
  build your own login: the site has already checked that the user may use the app.
- **Limits:** a version has a maximum total size and number of files (see `get_paddock`), 50 MB and 2000 files by
  default.
- `README.md` and `AGENTS.md` in the root are stored with the version but never served.

Run `check_draft` to find most of these problems.
