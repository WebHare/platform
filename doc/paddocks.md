# Paddocks

Paddocks let users build small web applications on top of WebHare, typically with an AI tool, without writing a
module. A sysop creates a paddock and grants rights on it. A developer puts the app's files in a draft and tests it,
and a publisher makes that version available to the app's users through a paddock page in a site.

Phase 1 covers assets and publishing: apps get the logged in user's name and the version they run, but no storage or
access to WRD data yet.

## Concepts

- **Paddock**: a WRD schema `platform:paddock.<name>` holding the app's versions (`paddockVersions`) and its limits
  (`paddockMaxSize`/`paddockMaxFiles` in `wrdSettings`). Its definition is `mod::platform/data/wrdschemas/paddock.wrdschema.xml`.
- **Version**: a complete set of the app's files, stored in WHFS in
  `/webhare-private/platform/paddocks/<schema id>/assets/<number>/`. A paddock has at most one **draft** (the only
  version that can be changed, shared by all developers), at most one **published** version, and any number of
  **archived** versions. Every version records when it was live.
- **Rights**, granted on the paddock in the user management (object type `platform:paddock`):
  `platform:paddockuser` (use the published app) ⊂ `platform:paddockdeveloper` (change and test the draft) ⊂
  `platform:paddockpublisher` (publish). Sysops have all of them.

The code is in `mod::platform/js/paddocks/`. `paddocks.ts` is the versions library, used by the page, the MCP server and
the backend app; `openPaddock(name, { actor })` checks every operation against the actor's rights.

## Setting up a paddock

1. Create the paddock in the **Paddocks** app (sysops), or with `createPaddock()`.
2. Grant `platform:paddockuser`, `-developer` or `-publisher` on it to users or roles in the user management.
3. Developers build the app with an AI tool connected to the paddock MCP server (see below), or upload a ZIP in the
   Paddocks app. They test the draft at its preview URL on the backend, `/.wh/paddock/preview/<paddock>/?version=draft`
   (the Preview button in the app), while logged in to the backend.
4. A publisher publishes the draft in the app or through the MCP server.
5. Add a page of type **Paddock** (`platform:filetypes.paddock`) to a site with wrdauth, and enter the paddock's name,
   to make the published version available to its users. The site decides the app's URL. Sites with `SameSite=None`
   login cookies are refused.

## How an app is served

The paddock page checks the wrdauth session and the user's right, and serves the version's `index.html` with:

- `Content-Security-Policy: sandbox allow-scripts allow-forms allow-modals allow-downloads allow-popups
  allow-popups-to-escape-sandbox`, so the app gets an opaque origin of its own: no cookies, no access to the site or to
  other paddocks. The policy also limits `connect-src` to the paddock API and scripts and styles to the app's own files;
- a `<base href>` pointing to the version's assets at `/.wh/ea/paddock/<paddock>/<number>-<secret>/`. These are
  served on every host without cookies, sandboxed, with `Access-Control-Allow-Origin: *`. The secret differs per
  version, so only those who got the page can find a draft's files;
- an injected script that sets up the `paddock` global (`paddock.getMeta()`) and in-memory replacements for
  `localStorage` and `sessionStorage`;
- `Cache-Control: no-store`.

`?version=draft` or `?version=<number>` opens other versions for developers and sysops.

The preview at `/.wh/paddock/preview/<paddock>/` on the backend serves the app in the same way, without a paddock page,
to developers and publishers of the paddock who are logged in to the backend (`system:usermgmt`). It's meant for
testing: the app sees the backend user, not a user of the site where it will be published. `README.md` and `AGENTS.md` in
the root of a version are stored but never served.

The injected token is encrypted for this server and bound to the paddock, version, user and the user's wrdauth session:
it stops working when the user logs out or loses access to the version. The paddock API (`platform:paddock`, spec
`mod::platform/openapi/paddock/paddock.yml`, at `/.wh/paddock/api/` on every host) accepts it as a bearer token and
accepts `Origin: null` without credentials. Besides `GET /meta` it offers the WRD endpoints described below.

## The app's data

A paddock's data lives in WRD types in the paddock's own schema (`platform:paddock.<name>`). A sysop sets them up, eg.
in the WRD browser; there's no schema definition for them yet. Apps use them with `paddock.wrd` (`listTypes`, `query`,
`find`, `getFields`, `insert`, `update`), which calls the WRD endpoints of the paddock API: `GET /type`,
`POST /type/{type}/query`, `POST /type/{type}/entity` and `PATCH /type/{type}/entity/{entity}`.

These share their definitions (`mod::platform/openapi/shared/wrd.yml`) and implementation
(`mod::platform/openapi/shared/wrd.ts`) with the WRD endpoints of the WebHare API. The paddock API checks the token
itself and filters the requests:

- apps only see their own types: never `wrdSettings`, the `paddock*` types (the paddock's configuration and versions) or
  WRD's other built-in types (`wrdPerson`, `wrdOrganization`, `wrdRelation`);
- apps can't set the fields WRD maintains (`wrdId`, `wrdType`, `wrdCreated`, `wrdModified` and their legacy names), so
  `wrdCreated` always tells when an entity was created;
- otherwise every user of the app has full access to the app's types. Access rules per type are a later phase.

All versions of an app share the same data. Settings that users change without a new version can be kept in a type of
their own, in one entity with a fixed `wrdTag`.

Developers use the MCP tools `describe_data_model` to see the types and fields, and `import_entities` to import existing
data. Unlike the app, an import may set `wrdGuid` and `wrdCreated`.

## The paddock MCP server

`platform:paddocks` is offered to backend users at `/.wh/mcp/platform/paddocks` on the backend, once dynamic client
registration is enabled for the primary user schema (`wh auth setup --dynamic-registrations=true`). Check it with
`wh mcp describe platform:paddocks`.

Its tools (`list_paddocks`, `get_paddock`, `create_draft`, `discard_draft`, `list_files`, `read_file`, `write_file`,
`delete_files`, `create_upload_url`, `check_draft`, `get_preview_url`, `publish_draft`, `describe_data_model`,
`import_entities`) check the user's paddock
rights. `create_upload_url` returns a signed URL, valid for 10 minutes, to which a ZIP can be PUT. The skills
`paddock-workflow`, `paddock-sandbox`, `paddock-build` and `paddock-api` (in `mod::platform/data/skills/`) tell the AI
how to work with drafts and what works in the sandbox; `paddock-api` includes `paddock-api.d.ts` with the types of the
`paddock` global.

## Tests

`wh runtest system.paddocks` runs the backend tests (versions library, page, API, MCP server and backend app) and a
frontend test that runs an app in the browser.
