---
name: paddock-workflow
description: How to build, test, publish and roll back a WebHare paddock app with the paddock tools - drafts, uploading files, check_draft, preview URLs and publishing. Load this before creating or changing a paddock app.
---

# Working on a paddock

A paddock is a small web app (static files) that runs inside a WebHare site. Its files are kept in **versions**:

- the **draft**: the only version that can be changed. A paddock has at most one, and it's shared by all developers
  of the paddock, so others may be working on it too;
- the **published** version: what the app's users get. At most one;
- **archived** versions: all earlier published versions, read-only.

Versions are numbered 1, 2, 3...

## Steps

1. `list_paddocks` shows the paddocks you can work on and your right on each (developer, or publisher who may also
   publish). `get_paddock` shows the limits and the versions.
1. If the paddock has no draft, create one with `create_draft`. It starts as a copy of the published version. If a
   draft exists, someone may be working on it: check its files with `list_files` and `read_file` (especially
   `README.md` and `AGENTS.md`) before you change it, and tell the user.
1. Put the files in the draft:
   - **With a shell** (preferred): build the app, then `create_upload_url` with mode `replace` and PUT a ZIP of the
     build output to the URL, eg. with the `curl` command in its `example`. One upload replaces the whole draft, so
     stale files from earlier builds disappear. The response includes the check results.
   - **Without a shell**: `write_file` per file (`encoding: "base64"` for binary files) and `delete_files`.
1. Run `check_draft` and fix all errors. Fix warnings unless you know they don't matter.
1. Give the user the preview URL from `get_preview_url` to test the draft. It only works for a developer who is logged
   in to the WebHare backend, so you usually can't open it yourself.
1. Publish with `publish_draft` **only when the user explicitly asks for it**, with a short note of what changed.
   All users of the app get the new version right away. After publishing there is no draft until someone creates a
   new one.

## Rolling back

Create the draft from the archived version you want (`create_draft` with `fromVersion`), check it, and publish it
when the user asks. A version is live only once, so this publishes a new version with the old files.

## Keeping notes

Store a `README.md` and `AGENTS.md` in the root of the draft with what the app does, how it's built and where its
source is. They're kept with every version (so the next session, yours or another developer's, finds them) but never
served to users. Paddocks only hold the built app: the source (eg. the Vite project) is kept elsewhere.

## Don't

- Don't discard a draft or publish without the user asking: the draft may hold someone else's work.
- Don't put secrets (API keys, passwords) in the app: every user of the app can read its files.
