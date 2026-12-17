# @webhare/mcp

Types for implementing MCP (Model Context Protocol) tools in WebHare modules, and a client for MCP servers.

## Declaring a server

Modules declare MCP servers in their moduledefinition.yml, and any module can add tools to them:

```yaml
mcpServers:
  portal:
    wrdSchema: customers
    title: Customer portal
```

- `wrdSchema` is the WRD schema whose users sign in to the server. Unqualified names refer to schemas of the declaring
  module. Users sign in with OAuth2 against the schema's identity provider, and their tokens are only valid for this
  server.
- Instead of `wrdSchema`, a server can set `primaryUserSchema: true` to let the users of the primary user management
  schema sign in: the users of the WebHare backend. That schema is a setting of the installation, so the server follows
  it when it changes.
- The server is offered at `/.wh/mcp/<module>/<server>` (eg. `/.wh/mcp/mymodule/portal`) on the host of the schema's
  identity provider.

`wh mcp list` lists the declared servers and `wh mcp describe <server>` shows a server's URL, tools, skills and
instructions.
In code, `describeMCPServer` returns a server's title, WRD schema and URL:

```ts
import { describeMCPServer } from "@webhare/mcp";

const { title, wrdSchema, primaryUserSchema, url } = await describeMCPServer("mymodule:portal");
```

`url` is `null` if no site hosts an identity provider for the schema, and `primaryUserSchema` tells whether the server
follows the primary user management schema. It throws an `MCPServerOpenError` with code `unknown-server` if the server
hasn't been declared.

## Client registration

MCP clients register themselves with the schema's identity provider (RFC 7591 dynamic client registration). The
server's protected resource metadata sends them to a separate issuer for MCP clients,
`/.wh/openid/<module>/<schema>/mcp`, which shares the schema's authorize and token endpoints but has its own
registration endpoint. A schema with MCP servers accepts registrations there even when its dynamic registration
(`wh auth setup --dynamic-registrations`) is disabled, with two restrictions:

- Every redirect URI must be listed in `mod::platform/data/facts/mcp-clients.yml`: a loopback address with any port
  (for local applications such as Claude Code and VS Code), or the callback of a known hosted client (eg claude.ai,
  ChatGPT, Gemini, Microsoft 365 Copilot, vscode.dev).
- The client can only get tokens for the schema's MCP servers, without scopes. It can't get tokens for the schema's
  other APIs.

Clients registered while dynamic registration is enabled have neither restriction. The schema's own registration
endpoint only accepts registrations, and is only listed in its metadata, while dynamic registration is enabled: we can't
tell MCP clients from other clients by their redirect URIs (eg. WebHare peers on a development server use loopback
redirect URIs too).

`wh mcp setup <server>` configures this per schema, so for all servers of the schema: `--registration=false` stops MCP
clients from registering (and makes the servers unavailable unless dynamic registration is enabled), and
`--add-redirect-uri`/`--remove-redirect-uri` manage extra redirect URIs (URLPatterns). `wh mcp clients <server>` lists
the registered MCP clients and can delete them.

WebHare declares its own server, `platform:webhare`, for the users of the backend (`primaryUserSchema: true`). It's
offered at `/.wh/mcp/platform/webhare` on the backend. To offer tools to backend users, add them to this server rather
than declaring your own.

## Declaring a tool

```yaml
mcpTools:
  whoami:
    addToServers: [portal]
    title: Who am I
    description: "Returns the user you're signed in as"
    annotations:
      readOnlyHint: true
    onCall: js/mcp.ts#whoami
```

- `addToServers` lists the MCP servers offering the tool. Unqualified names refer to servers of the declaring module;
  use `module:server` for servers of other modules.
- The key is the tool's name: lowercase letters, digits and `_`, at most 64 characters. On the declaring module's own
  servers, clients see that name. On other modules' servers, the name gets the declaring module as a prefix, separated
  by a `-`: `whoami` from `mymodule` added to `platform:webhare` is offered as `mymodule-whoami`.
  Module and tool names can't contain a `-`, so tools from different modules never get the same name. The prefixed
  name must fit in 64 characters too.
- `inputSchema` (optional) is a JSON Schema (2020-12) with `type: object` describing the tool's arguments. Without it,
  the tool accepts no arguments. Arguments are validated against it before the tool is called: invalid arguments are
  returned to the client as a tool error describing what's wrong, so the handler can rely on its input matching the
  schema.
- `annotations` are passed to MCP clients as hints: `readOnlyHint`, `destructiveHint`, `idempotentHint` and
  `openWorldHint`.

## Implementing a tool

The `onCall` function receives the arguments and the context of the call, and returns an MCP tool result:

```ts
import type { MCPToolHandler } from "@webhare/mcp";

export const whoami = (async (input, context) => {
  const info = { wrdSchema: context.wrdSchema, user: context.user };
  return {
    content: [{ type: "text", text: JSON.stringify(info) }],
    structuredContent: info
  };
}) satisfies MCPToolHandler;
```

Use `satisfies MCPToolHandler` rather than declaring the handler `: MCPToolHandler`: this keeps the inferred type of its
result, so clients can get the type of its `structuredContent` using `MCPToolOutput<typeof whoami>`.

The context contains:

- `server`: the MCP server that received the call, eg `mymodule:portal`.
- `wrdSchema`: the WRD schema providing the users of the server that received the call (its `wrdSchema`). Use this
  rather than a hardcoded schema tag: a tool can be added to several servers, each with its own schema.
- `user`: the WRD entity id of the user calling the tool.
- `scopes`: the scopes of the user's access token.

An exception thrown by a tool is logged, and the client gets a tool result with `isError: true` and a generic message.
The exception's message isn't passed on, because it may reveal internal details. To report a failure the client's model
should see and act on, return a result with `isError: true` and a message written for the client.

## Adding instructions

A tool's description can only describe that tool. For guidance that spans tools or explains what the server is for,
contribute instructions. The server returns them as `instructions` when a client connects (`initialize`), and clients
generally keep them in their model's context for the whole session.

```yaml
mcpInstructions:
  orders:
    addToServers: [portal]
    instructions: |
      This server gives access to the customer portal. Use find_orders to look up an order before asking the user
      for its details.
```

- The key identifies the contribution and orders it. Clients don't see it.
- `addToServers` works as it does for tools.
- `instructions` is static text of at most 2000 characters. Every user of the server gets it, also users who can't
  use the tools it describes, so keep internal details out of it.
- A server joins its contributions with a blank line between them, ordered by module name and then by key. Without
  contributions it returns no `instructions`.

## Offering skills

Skills are instructions for specific kinds of tasks that a client's model loads when it needs them. A skill is a folder
with a `SKILL.md` in the [Agent Skills](https://agentskills.io/) format (YAML frontmatter with a `name` and a
`description` saying what the skill does and when to use it) and optional supporting files. Any module can offer skills
on any MCP server:

```yaml
mcpSkills:
  orders:
    addToServers: [portal]
    path: data/skills/orders/
```

- The key is the skill's name: lowercase letters, digits and `-`, at most 64 characters. It must equal the `name` in the
  frontmatter of the skill's `SKILL.md`.
- `path` is the folder containing `SKILL.md`, relative to the module. All files in it are part of the skill, except
  those starting with a `.`.
- `addToServers` works as it does for tools. If two modules offer a skill with the same name on a server, the server
  only offers the one from the module whose name sorts first. A skill without a valid `SKILL.md` isn't offered, so it
  doesn't hide a valid skill with the same name.
- Every user of the server can read every skill, so keep internal details out of them.
- The files are read when clients ask for them, so changes to a skill don't need a `wh apply config`. Adding or
  removing a skill in `mcpSkills` does.

`wh validate` checks that the folder has a `SKILL.md` whose frontmatter has the right name and a description, and that
the skill stays within the limits of the Skills extension (512 files, 16 MiB).

A server offers its skills in several ways, as MCP clients differ in what they support:

- The MCP Skills extension (`io.modelcontextprotocol/skills`): `skills/list` and `skills/get`. The extension is
  declared in the `capabilities` of `initialize`.
- Every file of a skill as a resource, at `skill://<module>/<skill>/<file>` (`resources/list`, `resources/read`).
- Every skill as a prompt named after the skill (`prompts/list`, `prompts/get`). Claude Code offers these as
  `/mcp__<server>__<skill>`.
- A `get_skill` tool, whose description lists the skills, for clients that support none of the above. The platform
  module offers it, so it's `platform-get_skill` on other modules' servers. The server's instructions end with a line
  pointing to it.

A server without skills offers none of these.

## Calling an MCP server

`createMCPClient` creates a client for any MCP server that uses the Streamable HTTP transport, including WebHare's
MCP servers:

```ts
import { createMCPClient, type MCPToolOutput } from "@webhare/mcp";
import type { whoami } from "./mcp.ts";

const client = createMCPClient("https://www.example.net/.wh/mcp/mymodule/portal", { bearerToken: accessToken });
await client.initialize();

const tools = await client.listTools();
const result = await client.callTool<MCPToolOutput<typeof whoami>>("whoami");
if (!result.isError)
  console.log(result.structuredContent?.user);
```

`initialize()` must be called before other requests. A tool that fails returns a result with `isError: true`. JSON-RPC
errors from the server, such as calling an unknown tool, throw an `MCPProtocolError` with the error `code`. HTTP errors,
such as a missing or invalid bearer token, throw an `MCPHTTPError` with the `status` and `headers` of the response.
`listResources()`, `readResource()`, `listPrompts()`, `getPrompt()`, `listSkills()` and `getSkill()` give access to a
server's skills. `request()` and `notify()` send any other JSON-RPC request or notification.

## Calling a server in-process

Server-side code can use the tools of a declared MCP server directly, without the HTTP endpoint and OAuth2. For example,
a chatbot can offer a server's tools to a model on behalf of the signed-in user:

```ts
import { openMCPServer } from "@webhare/mcp";

const user = await context.getRequestUser(schema); //authenticate the user yourself
const server = await openMCPServer("mymodule:portal", { user });

const tools = await server.listTools();
const result = await server.callTool("whoami");
```

- `openMCPServer` doesn't authenticate anything: the tools are called as `user`, so only pass a user you have
  authenticated. It checks `user` as the HTTP endpoint checks the owner of an access token, and throws an
  `MCPServerOpenError` if the server isn't declared, or if `user` isn't an entity of the server's WRD schema, has been
  closed or has an account status that isn't active. Its `code` tells which: `unknown-server`, `unknown-schema`,
  `unknown-user`, `user-closed` or `account-disabled`, so you can tell a user who may no longer use the server from a
  bug in your own code.
- The user is only checked when the server is opened. Open the server for each request (eg. each RPC call) rather than
  keeping the connection, so a user who is disabled later can't keep using its tools.
- The server doesn't need to be offered over HTTP: its schema needs no identity provider, and dynamic client
  registration doesn't have to be enabled.
- `listTools()` and `callTool()` behave as they do over HTTP and have the same signatures as on the client from
  `createMCPClient`. Arguments are validated against the tool's `inputSchema`, and a tool that fails or throws returns a
  result with `isError: true` and doesn't reveal the exception's message. An unknown tool throws an `MCPProtocolError`
  with code `-32602`.
- `scopes` (optional) sets the `scopes` tools get in their context. It defaults to none.
- `instructions` has the server's instructions, as returned on `initialize`.
- `listResources()`, `readResource()`, `listPrompts()`, `getPrompt()`, `listSkills()` and `getSkill()` give access to
  the server's skills, as over HTTP.
