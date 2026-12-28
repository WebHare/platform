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
- The server is offered at `/.wh/mcp/<module>/<server>` on the host of that identity provider.
- MCP clients register themselves with the identity provider, also when the schema's dynamic client registration is
  disabled. The server's metadata sends them to a separate issuer for MCP clients (`/.wh/openid/<module>/<schema>/mcp`)
  to register. They can only use the redirect URIs of local applications (loopback addresses) and known hosted clients
  (eg claude.ai, ChatGPT, Gemini, Microsoft 365 Copilot, vscode.dev), and only get tokens for the schema's MCP
  servers. `wh mcp setup` can turn this off or allow more redirect URIs for a schema.
- Because of `platform:webhare` (below), every backend now accepts such registrations by default. Each registration
  creates a client in the primary user management schema, which is deleted after 6 hours if it never gets a token. To
  turn this off, run `wh mcp setup platform:webhare --registration=false`.
- `wh mcp list`, `wh mcp describe`, `wh mcp setup` and `wh mcp clients` show and manage the servers and their clients.

WebHare declares its own server, `platform:webhare`, for the backend's users (the primary user management schema), at
`/.wh/mcp/platform/webhare` on the backend. It has no tools of its own yet: modules can add theirs.

See the `@webhare/mcp` README for details.
