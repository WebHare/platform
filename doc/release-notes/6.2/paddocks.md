## Paddocks

### Build, preview and publish apps with Paddocks
Paddocks let users build small web apps, eg. with an AI tool, and publish them in a site without writing a module. A
sysop creates a paddock in the new **Paddocks** app and grants the new rights `platform:paddockuser`,
`platform:paddockdeveloper` and `platform:paddockpublisher` on it. A **Paddock** page in a site serves the published
version, sandboxed, to logged in users with a right on it. Developers test versions at
`/.wh/paddock/preview/<paddock>/` on the backend. AI tools connect to the paddock MCP server at
`/.wh/mcp/platform/paddocks` on the backend to put files in a draft and publish it. See `doc/paddocks.md`.

## WRD

- Schema names in `wrdSchemas` in `moduledefinition.yml` may now contain dots, eg. `paddock.*`.

## Other API additions

- The WebHare API's `GET /meta` also returns the user's `firstName` and `lastName`.
- OpenAPI services can accept requests from opaque origins (`Origin: null`, eg. sandboxed documents) by listing `"null"`
  in their `crossDomainOrigins`. Such requests are never allowed credentials.
