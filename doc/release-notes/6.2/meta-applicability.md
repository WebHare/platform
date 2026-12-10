## Other API additions
- `GET /meta` in the WebHare API now also returns `applicability`: the WebHare version, DTAP stage, server name, server
  roles and installed modules with their versions. A client can use it to check whether `ifWebHare` restrictions apply
  to that server. Environment variables are not included.
