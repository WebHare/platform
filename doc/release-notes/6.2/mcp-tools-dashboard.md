## MCP servers

The dashboard has a new group, "Artificial Intelligence", with an "MCP Tools" panel for sysops. It lists the MCP
servers of a WRD schema you pick with the tools they offer, under the names their clients see. Its "Test" dialog runs
a tool in-process as a user of that schema, picked on the panel or in the dialog (you, if the schema has the backend's
users), with arguments entered as YAML. The dialog starts with a template built from the tool's input schema and also
shows the schema itself. Tools that aren't marked read-only ask for confirmation before they run.

Modules can open this dialog themselves with `RunMCPToolDebugDialog` from `mod::platform/lib/dialogs.whlib`, optionally
with the arguments and the user to start with.

`describeMCPServer` from `@webhare/mcp` returns the title, WRD schema and URL of a declared MCP server. The panel's
properties dialog for a server uses it to show the server's URL and a `claude mcp add` command line to add it to
Claude Code.
