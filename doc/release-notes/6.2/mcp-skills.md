## MCP servers

Modules can offer skills on MCP servers with `mcpSkills` in their moduledefinition.yml: folders with a `SKILL.md` in
the Agent Skills format (YAML frontmatter with a `name` and `description`) and optional supporting files. A server
offers its skills through the MCP Skills extension (`skills/list` and `skills/get`), as resources
(`skill://<module>/<skill>/<file>`) and as prompts. Because most clients don't support the Skills extension yet, a
server with skills also offers a `get_skill` tool (`platform-get_skill` on other modules' servers) and its instructions
point to that tool. `wh mcp describe` lists a server's skills.
