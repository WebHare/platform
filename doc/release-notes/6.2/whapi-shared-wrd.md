## Other API additions
- The WebHare API's `GET /meta` also returns the user's `firstName` and `lastName`.
- The WRD definitions of the WebHare API (`TypeQuery`, `EntityFields`...) moved to
  `mod::platform/openapi/shared/wrd.yml`, and their implementation to `mod::platform/openapi/shared/wrd.ts`, so other
  APIs can share them. A query's `nextToken` now only works for the schema and type it came from.
