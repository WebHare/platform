---
name: paddock-build
description: Recommended tooling for building a WebHare paddock app - a Vite project with relative paths, built into one folder and uploaded as a ZIP. Load this when setting up or building a paddock app's source.
---

# Building a paddock app

Paddocks only store the built app. Keep the source in a project of its own (eg. a git repository or a folder on the
user's computer) and upload the build output.

## Recommended setup: Vite

1. Create a Vite project (`npm create vite@latest`), with or without a framework (eg. React, Vue, Svelte, or vanilla
   TypeScript).
1. Set relative paths in `vite.config.ts`, so the app works wherever it's placed:

   ```ts
   import { defineConfig } from "vite";

   export default defineConfig({
     base: "./",
   });
   ```

1. Install dependencies from npm instead of loading them from a CDN, and include fonts and images in the project, so
   they end up in the build.
1. Copy `paddock-api.d.ts` from the paddock-api skill into `src/` to use the `paddock` global from TypeScript.
1. `npm run build` creates `dist/` with `index.html` and an `assets/` folder.

## Uploading

```sh
npm run build
(cd dist && zip -qr ../app.zip .)
curl -sS --fail-with-body -X PUT -H 'Content-Type: application/zip' --data-binary @app.zip '<url from create_upload_url>'
```

Use mode `replace`, so files of earlier builds don't linger. Then run `check_draft` (the upload's response already
includes its result).

## Notes for the next session

Keep a `README.md` and `AGENTS.md` in the draft (eg. in Vite's `public/` folder, so the build copies them to the
root of `dist/`) with what the app does, where its source lives and how to build it. Update them when that changes.

## Without Vite

Any tool that produces static files works, as long as the result follows the paddock-sandbox rules: `index.html` in
the root, relative URLs and no external resources. A single `index.html` with inline script and style is fine for
small apps.
