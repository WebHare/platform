## MCP servers

Modules can offer MCP (Model Context Protocol) servers, so AI assistants can call their tools as a signed-in user:

- Declare a server in `mcpServers` and its tools in `mcpTools` (with `addToServers`) in the module's
  moduledefinition.yml. Any module can add tools to any module's server. Tools a module adds to another module's server
  are offered with the module's name as a prefix, eg. `mymodule-whoami`, so they can't collide.
- `mcpInstructions` adds instructions that a server returns to its clients when they connect, eg. to explain what the
  server is for and which tool to start with.
- A server's declaration names the WRD schema of its users (`wrdSchema`). They sign in with OAuth2 against that schema's
  identity provider, and their tokens are only valid for that server. With `primaryUserSchema: true` instead, the users
  of the backend (the primary user management schema) sign in.
- The server is offered at `/.wh/mcp/<module>/<server>` on the host of that identity provider, once dynamic client
  registration is enabled for the schema (`wh auth setup --dynamic-registrations=true`).

WebHare declares its own server, `platform:webhare`, for the backend's users (the primary user management schema), at
`/.wh/mcp/platform/webhare` on the backend. It has no tools of its own yet: modules can add theirs.

See the `@webhare/mcp` README for details.
