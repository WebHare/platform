/* Validation of moduledefinition.yml beyond what its JSON schema can express. Invoked by `wh validate` and `wh checkmodule`
   (through moduleFileTypes), not by `wh apply` */

import { addModule } from "@webhare/services/src/naming";
import type { ModuleDefinition } from "@mod-platform/generated/schema/moduledefinition";
import { checkInputSchema } from "@mod-platform/js/mcp/inputvalidation";
import { getMCPToolName, maxMCPToolNameLength } from "@mod-platform/js/mcp/toolnames";
import type { TrackedYAML } from "./yaml";
import type { ValidationState } from "./validation";

/** Content validator for moduledefinition.yml (see moduleFileTypes in the platform's moduledefinition.yml) */
export async function validateModuleDefinition(resourceName: string, content: TrackedYAML<ModuleDefinition>, result: ValidationState): Promise<void> {
  const module = resourceName.match(/^mod::([^/]+)\//)?.[1];
  const ownServers = Object.keys(content.doc?.mcpServers || {});

  /* Unqualified server names, and names qualified with this module's name, refer to servers of this module, so they must be
     declared in this file. We don't check names of other modules' servers: that module may not be installed */
  const checkServers = (pointer: string, addToServers: unknown) => {
    for (const [idx, server] of (Array.isArray(addToServers) ? addToServers : []).entries()) {
      if (typeof server !== "string" || !module)
        continue;
      const qualified = addModule(module, server);
      if (qualified.startsWith(module + ":") && !ownServers.includes(qualified.substring(module.length + 1)))
        result.messages.push({
          type: "error",
          resourcename: resourceName,
          line: 0,
          col: 0,
          ...content.getPositionForPointer(`${pointer}/addToServers/${idx}`),
          message: `MCP server '${server}' is not declared in mcpServers`,
          source: "validation"
        });
    }
  };
  //A server's users come from either a fixed WRD schema or the primary user management schema
  for (const [name, server] of Object.entries(content.doc?.mcpServers || {})) {
    const hasWRDSchema = server?.wrdSchema !== undefined, hasPrimary = server?.primaryUserSchema === true;
    if (hasWRDSchema !== hasPrimary)
      continue;
    result.messages.push({
      type: "error",
      resourcename: resourceName,
      line: 0,
      col: 0,
      ...content.getPositionForPointer(`/mcpServers/${name}`),
      message: hasWRDSchema
        ? `MCP server '${name}' can't have both a wrdSchema and primaryUserSchema`
        : `MCP server '${name}' needs a wrdSchema or primaryUserSchema`,
      source: "validation"
    });
  }

  for (const [name, contribution] of Object.entries(content.doc?.mcpInstructions || {}))
    checkServers(`/mcpInstructions/${name}`, contribution?.addToServers);

  for (const [name, tool] of Object.entries(content.doc?.mcpTools || {})) {
    checkServers(`/mcpTools/${name}`, tool?.addToServers);

    if (name.includes("-")) //the JSON schema rejects it too, but without saying why
      result.messages.push({
        type: "error",
        resourcename: resourceName,
        line: 0,
        col: 0,
        ...content.getPositionForPointer(`/mcpTools/${name}`),
        message: `MCP tool '${name}': tool names can't contain a '-', as it separates the module name from the tool name on other modules' MCP servers`,
        source: "validation"
      });

    /* On another module's server, clients see the tool with our module name as prefix. That name must still fit (the JSON
       schema already reports names that are too long without a prefix) */
    const longestName = module && Array.isArray(tool?.addToServers) ? tool.addToServers
      .map(server => getMCPToolName(module, name, addModule(module, String(server))))
      .sort((a, b) => b.length - a.length)[0] : undefined;
    if (longestName && longestName !== name && longestName.length > maxMCPToolNameLength)
      result.messages.push({
        type: "error",
        resourcename: resourceName,
        line: 0,
        col: 0,
        ...content.getPositionForPointer(`/mcpTools/${name}`),
        message: `MCP tool '${name}' is offered as '${longestName}', which is longer than ${maxMCPToolNameLength} characters`,
        source: "validation"
      });

    //The router validates tool arguments against inputSchema, so the schema must be a usable JSON Schema for an object
    if (!tool?.inputSchema || typeof tool.inputSchema !== "object")
      continue; //missing, or not an object, which the JSON schema validation already reported

    const error = checkInputSchema(tool.inputSchema as Record<string, unknown>);
    if (error)
      result.messages.push({
        type: "error",
        resourcename: resourceName,
        line: 0,
        col: 0,
        ...content.getPositionForPointer(`/mcpTools/${name}/inputSchema`),
        message: `MCP tool '${name}': ${error}`,
        source: "validation"
      });
  }
}
