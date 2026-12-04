import { resolveResource } from "@webhare/services";
import { addModule, type ModuleQualifiedName } from "@webhare/services/src/naming";
import type { GenerateContext } from "./shared";

/** Behavior hints for MCP clients, as defined by the MCP ToolAnnotations */
export type MCPToolAnnotations = {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
};

export type MCPToolDescriptor = {
  /** Fully qualified name of the declaration, eg webhare_testsuite:whoami */
  name: ModuleQualifiedName;
  /** Module declaring the tool */
  module: string;
  /** Name of the tool in the module's mcpTools, eg whoami. MCP clients see it with the module's name as a prefix on other
      modules' MCP servers, see getMCPToolName */
  toolName: string;
  /** Fully qualified names of the MCP servers offering this tool */
  addToServers: string[];
  /** Human readable title. Empty if not set */
  title: string;
  /** Description of what the tool does. Empty if not set */
  description: string;
  annotations: MCPToolAnnotations;
  /** JSON Schema for the tool's arguments */
  inputSchema: Record<string, unknown>;
  /** Resolved function implementing the tool (eg mod::module/js/mcp.ts#whoami) */
  onCall: string;
};

export type MCPServerDescriptor = {
  /** Fully qualified name of the server, eg mymodule:portal */
  name: ModuleQualifiedName;
  /** Human readable title. Empty if not set */
  title: string;
  /** Fully qualified tag of the WRD schema whose users sign in to the server */
  wrdSchema: string;
};

export type MCPExtract = {
  servers: MCPServerDescriptor[];
  tools: MCPToolDescriptor[];
};

export async function generateMCP(context: GenerateContext): Promise<string> {
  const retval: MCPExtract = {
    servers: [],
    tools: []
  };

  for (const mod of context.moduledefs)
    for (const [name, server] of Object.entries(mod.modYml?.mcpServers || {})) {
      if (typeof server?.wrdSchema !== "string")
        continue; //invalid declaration, the moduledefinition validation reports it
      retval.servers.push({ name: `${mod.name}:${name}`, title: server.title || "", wrdSchema: addModule(mod.name, server.wrdSchema) });
    }

  for (const mod of context.moduledefs)
    for (const [name, tool] of Object.entries(mod.modYml?.mcpTools || {})) {
      if (!Array.isArray(tool.addToServers))
        continue; //invalid declaration (eg addToSchemas from before declared servers), the moduledefinition validation reports it

      retval.tools.push({
        name: `${mod.name}:${name}`,
        module: mod.name,
        toolName: name,
        addToServers: tool.addToServers.map(server => addModule(mod.name, server)),
        title: tool.title || "",
        description: tool.description || "",
        annotations: tool.annotations || {},
        inputSchema: tool.inputSchema || { type: "object", properties: {}, additionalProperties: false },
        onCall: resolveResource(mod.resourceBase, tool.onCall)
      });
    }

  return JSON.stringify(retval, null, 2) + "\n";
}
