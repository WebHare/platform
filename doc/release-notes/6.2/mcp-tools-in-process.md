## MCP servers

Server-side code can list and call the tools of a declared MCP server in-process with `openMCPServer` from
`@webhare/mcp`, as a user it has authenticated itself. This doesn't need the HTTP endpoint, an access token or dynamic
client registration, eg. for a chatbot that offers a server's tools to a model.
