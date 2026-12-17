---
name: paddock-api
description: The `paddock` global that WebHare injects into every paddock app - getMeta() for the current user, paddock and version - with TypeScript types. Load this when the app needs to know who's using it or which version is running.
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

## Types

[`paddock-api.d.ts`](paddock-api.d.ts) has the TypeScript declarations. Copy it into the app's source (eg.
`src/paddock-api.d.ts`).

## Storage

There's no persistent storage yet. `localStorage` and `sessionStorage` work, but only in memory: they're empty after a
reload. Don't promise users that the app remembers anything.

## Coming later

The API will grow: per-user storage (`paddock.storage`) and access to the paddock's own data (`paddock.wrd`). Until
then, a paddock app can't store or share data.
