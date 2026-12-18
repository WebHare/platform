---
name: paddock-api
description: The `paddock` global that WebHare injects into every paddock app - getMeta() for the current user, paddock and version, and paddock.wrd to read and write the paddock's data - with TypeScript types. Load this when the app needs to know who's using it, which version is running, or needs to store or share data.
---

# The paddock API

The paddock page injects a script that sets up a `paddock` global before any of the app's own code runs. It talks to
WebHare on behalf of the logged in user; the app doesn't need to load anything or handle authentication.

## paddock.getMeta()

```ts
const meta = await paddock.getMeta();
// {
//   user: { guid, firstName, lastName, email },
//   paddock: { name, title },
//   version: { number, state: "draft" | "published" | "archived" }
// }
```

- Use `user.guid` to recognize a user, not the email address (which may change).
- `version.state` is `"draft"` when a developer tests the draft. Use it to show a "test version" notice.
- It throws if the user logged out in the meantime, or no longer has access to this version (eg. after a new version
  was published): ask the user to reload the page.

## paddock.wrd: the paddock's data

A paddock's data lives in WRD types in the paddock's own schema. The types and their fields are set up by a sysop (in
the WRD browser); use `describe_data_model` (MCP) or `paddock.wrd.listTypes()` to see what's there, and ask the user to
have a type or field added when the app needs one. All versions of the app (draft, published, archived) share the same
data, so testing a draft changes real data.

```ts
// All links, newest first (sort in the app: the API returns them in no particular order)
const links = await paddock.wrd.query("utmLink")
  .select(["wrdGuid", "wrdCreationDate", "baseUrl", "outputUrl"])
  .where("campaign", "=", "spring")
  .execute();
links.sort((a, b) => String(b.wrdCreationDate).localeCompare(String(a.wrdCreationDate)));

const guid = await paddock.wrd.insert("utmLink", { baseUrl, outputUrl, campaign: "spring" });
await paddock.wrd.update("utmLink", guid, { campaign: "summer" });
const one = await paddock.wrd.getFields("utmLink", guid, ["baseUrl"]);
const match = await paddock.wrd.find("utmLink", { outputUrl }); // wrdGuid or null
```

- Entities are identified by their `wrdGuid`. Dates and times are ISO 8601 strings, references are wrdGuids.
- WRD sets `wrdCreationDate` and `wrdModificationDate` itself; the app can't set them (or `wrdId`).
- Settings that users change without a new version: keep them in their own type with one entity with a fixed `wrdTag`,
  eg. `paddock.wrd.find("utmSettings", { wrdTag: "SETTINGS" })`.
- The paddock's configuration (`wrdSettings` and the `paddock*` types) isn't accessible.
- Every user of the app can currently read and change all of its data. Check values in the app, and don't store
  anything users shouldn't see. Per-type access rules are planned.
- There's no bulk insert yet: insert entities one by one.

## Types

[`paddock-api.d.ts`](paddock-api.d.ts) has the TypeScript declarations. Copy it into the app's source (eg.
`src/paddock-api.d.ts`).

## Storage

There's no per-user storage yet. `localStorage` and `sessionStorage` work, but only in memory: they're empty after a
reload. Store data that must be kept in `paddock.wrd`.

## Coming later

Per-user storage (`paddock.storage`), access rules per type and user level, and bulk inserts.
