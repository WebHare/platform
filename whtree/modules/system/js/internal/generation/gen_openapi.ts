import { whconstant_builtinmodules } from "../webhareconstants";
import { generatorBanner, type FileToUpdate, type GenerateContext } from "./shared";
import SwaggerParser from "@apidevtools/swagger-parser";
import type { OpenAPIV3, OpenAPIV3_1 } from "openapi-types";
import { generateOpenAPITypes } from "./openapi_types";
import { mergeIntoBundled } from "../openapi/merge";
import { splitFileReference } from "@webhare/services/src/naming";
import { backendConfig, toFSPath } from "@webhare/services";
import { getExtractedConfig } from "../configuration";
import type { OpenAPIDescriptor, Services } from "./gen_extracts";
import { promises as fs } from "node:fs";
import { decodeYAML } from "@mod-platform/js/devsupport/yaml";
import { getHTTPStatusCodeName, type HTTPStatusCode } from "@webhare/router/src/response";


function encodeJSONReferenceProperty(prop: string) {
  return prop.replace(/~/g, '~0').replace(/\//g, '~1');
}

function findJSONReference(root: unknown, prop: string) {
  if (!prop.startsWith("#/")) {
    return null;
  }
  const parts = prop.slice(2).split("/").map(p => p.replace(/~1/g, "/").replace(/~0/g, "~"));
  let node = root;
  for (const part of parts) {
    if (typeof node !== "object" || !node || !(part in node))
      return null;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

function addTags(root: object, node: object, tag: string, path: string) {
  while ("$ref" in node && typeof node.$ref === "string") {
    const elt = findJSONReference(root, node.$ref);
    if (typeof elt !== "object" || !elt) {
      return;
    }
    path = node.$ref;
    node = elt;
  }

  if ("type" in node
    && node.type === "object"
    && "properties" in node
    && node.properties
    && typeof node.properties === "object") {
    (node.properties as Record<string, unknown>).__internal_format_tag = { type: "string", const: tag };
  } else if ("allOf" in node && Array.isArray(node.allOf)) {
    let idx = 0;
    for (const elt of node.allOf) {
      addTags(root, elt, tag, `${path}/allOf/${idx}`);
      ++idx;
    }
  }
}

/// Remove all properties with name $defs, recusively
function recursiveRemoveDefs(node: unknown, path: string, visited: Set<unknown>) {
  if (visited.has(node))
    return;
  visited.add(node);
  if (node && typeof node === "object") {
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; ++i)
        recursiveRemoveDefs(node[i], `${path}/${i}`, visited);
    } else {
      if ("$defs" in node)
        delete node["$defs"];
      for (const [key, value] of Object.entries(node))
        if (value && typeof value === "object")
          recursiveRemoveDefs(value, `${path}/${key}`, visited);
    }
  }
}

/** Adds optional property "__internal_format_tag": "openapi-subtag-propertykey" to all properties of nodes marked with "x-webhare-add-format-tags": "subtag"
 *
 */
function addInternalFormatTags(root: object, node: object, path: string) {
  if ("x-webhare-add-format-tags" in node
    && node["x-webhare-add-format-tags"]
    && "properties" in node
    && node.properties
    && typeof node.properties === "object") {
    for (const [key, value] of Object.entries(node.properties)) {
      if (!value || typeof value !== "object")
        continue;
      addTags(root, value, `openapi-${node["x-webhare-add-format-tags"]}-${key}`, `${path}/properties/${encodeJSONReferenceProperty(key)}`);
    }
  }
  for (const [key, value] of Object.entries(node)) {
    if (Array.isArray(value)) {
      value.forEach((elt, idx) => {
        if (elt && typeof elt === "object")
          addInternalFormatTags(root, elt, `${path}/${encodeJSONReferenceProperty(key)}/${idx}`);
      });
    } else if (value && typeof value === "object")
      addInternalFormatTags(root, value, `${path}/${encodeJSONReferenceProperty(key)}`);
  }
}

/** Moves shared schema objects into components.schemas and replaces them with references, breaking dereferenced cycles.
 * @param aliases - Names of component schemas that were only a reference to another schema before dereferencing
 */
function moveSharedSchemaObjects(parsed: OpenAPIV3.Document, aliases: Set<string>) {
  // Detect all shared schema objects
  const visited = new Set<object>;
  const shared = new Set<OpenAPIV3.SchemaObject>;
  detectSharedSchemaObjectsIterate(parsed, parsed, visited, shared, "", undefined, "#");

  if (!visited.size)
    return;

  const remap = new Map<object, { $ref: string }>;
  if (!parsed.components)
    parsed.components = {};
  if (!parsed.components.schemas)
    parsed.components.schemas = {};

  /* Shared objects that are a component schema themselves keep the component name, so references to them stay
     readable and discriminator mappings (which refer to component names, and aren't dereferenced) still match.
     When several component schemas resolved to the same object, prefer the one that defines it over an alias. */
  const componentNames = new Map<object, string>;
  for (const [name, schema] of Object.entries(parsed.components.schemas))
    if (schema && typeof schema === "object" && (!componentNames.has(schema) || aliases.has(componentNames.get(schema)!)))
      componentNames.set(schema, name);

  let idx = 0;
  const defs: Record<string, OpenAPIV3.SchemaObject> = {};
  for (const node of shared) {
    let defName = componentNames.get(node);
    if (!defName) {
      do //guard against name clashes (reprocessing our own schema somehow?)
        defName = `__sharedDef${++idx}`;
      while (defName in parsed.components.schemas);

      defs[defName] = node; //we're not adding them to the openapi doc yet or we would reprocess them and point thme to themselves
    }
    remap.set(node, { $ref: `#/components/schemas/${encodeJSONReferenceProperty(defName)}` });
  }

  //Detach the component schemas while processing the rest of the document, or they would be replaced by a reference to themselves
  const componentSchemas = parsed.components.schemas;
  parsed.components.schemas = {};
  replaceRefsIterate(parsed, remap, new Set, "#", true);
  parsed.components.schemas = componentSchemas;
  for (const [name, schema] of Object.entries(componentSchemas)) {
    if (!schema || typeof schema !== "object")
      continue;
    const canonicalName = componentNames.get(schema);
    if (canonicalName === name)
      replaceRefsIterate(schema, remap, new Set, `#/components/schemas/${encodeJSONReferenceProperty(name)}`, true);
    else if (canonicalName) //another component schema resolved to the same object
      componentSchemas[name] = { $ref: `#/components/schemas/${encodeJSONReferenceProperty(canonicalName)}` };
  }
  for (const movedValue of Object.values(defs))
    replaceRefsIterate(movedValue, remap, new Set, "#/components/schemas", true);

  Object.assign(parsed.components.schemas, defs);
}

function detectSharedSchemaObjectsIterate(parsed: OpenAPIV3.Document, node: object, visited: Set<object>, shared: Set<object>, keyname: string, isSchema: boolean | undefined, path: string) {
  /* This function uses heuristics to detect SchemaObjects. Everything within an 'example' key is probably not a Schema
     object. An array is probably not a Schema object, and the value of a 'properties' key are also probably not Schema,
     but should be checked recursively
  */
  if (keyname === "example") // don't use $ref in examples
    return;
  // A component named "schema" (eg components.parameters.schema) is a container, not a schema keyword.
  if ((keyname === "schema" && !/^#\/components\/[^/]+\/[^/]+$/.test(path)) || keyname === "schemas" || keyname === "$defs")
    isSchema = true;

  if (Array.isArray(node)) {
    for (const [key, item] of node.entries())
      if (typeof item === "object" && item)
        detectSharedSchemaObjectsIterate(parsed, item, visited, shared, key.toString(), isSchema, `${path}/${encodeJSONReferenceProperty(key.toString())}`);
    return;
  }
  if (keyname !== "properties") {
    if (visited.has(node) && isSchema) {
      shared.add(node);
      return;
    }
    visited.add(node);
  }
  for (const [key, item] of Object.entries(node))
    if (typeof item === "object" && item) {
      detectSharedSchemaObjectsIterate(parsed, item, visited, shared, key, isSchema, `${path}/${encodeJSONReferenceProperty(key.toString())}`);
    }
}

function replaceRefsIterate(node: object, remap: Map<object, { $ref: string }>, stack: Set<object>, path: string, keepRoot: boolean) {
  // Replaced?
  const mapTo = !keepRoot && remap.get(node);
  if (mapTo)
    return mapTo;

  // Detect remaining circular references
  if (stack.has(node)) {
    // this can happen when the heuristics used by detectSharedSchemaObjectsIterate fail. Don't think that's very likely.
    throw new Error(`Detected remaining circular reference`);
  }

  // Iterate through the tree
  stack.add(node);
  if (Array.isArray(node)) {
    for (const [key, item] of node.entries())
      if (typeof item === "object" && item) {
        const retval = replaceRefsIterate(item, remap, stack, `${path}/${encodeJSONReferenceProperty(key.toString())}`, false);
        if (retval)
          node[key] = retval;
      }
  } else {
    for (const [key, item] of Object.entries(node))
      if (typeof item === "object" && item) {
        const retval = replaceRefsIterate(item, remap, stack, `${path}/${encodeJSONReferenceProperty(key.toString())}`, false);
        if (retval)
          (node as Record<string, unknown>)[key] = retval;
      }
  }
  stack.delete(node);
}

export async function createOpenAPITypeDocuments(openapifilepath: string | OpenAPIV3.Document | OpenAPIV3_1.Document, merge: object | string | undefined, service: OpenAPIDescriptor, importname: string, name: string, isservice: boolean) {
  // First bundle to resolve the references to external files
  const bundled = await SwaggerParser.bundle(openapifilepath) as OpenAPIV3.Document;

  if (merge) {
    const mergeData = typeof merge === "string" ? decodeYAML(await fs.readFile(merge, "utf8")) : merge;
    mergeIntoBundled(bundled, mergeData, "");
  }

  const tag = name.replaceAll(/^[a-z]|_[a-z]/g, c => c.replace("_", "").toUpperCase());

  // Add __internal_format_tag optional keys before validation resolves every $ref reference
  addInternalFormatTags(bundled, bundled, "#");

  // Resolve references before adapting parameter, request and response containers. Validation mutates its input.
  const parsed = await SwaggerParser.validate(structuredClone(bundled)) as OpenAPIV3.Document;
  if (!(parsed as OpenAPIV3.Document).openapi?.startsWith("3."))
    throw new Error(`not the right OpenAPI version: got ${JSON.stringify(parsed.openapi)}, wanted 3.x.x`);

  // Imported files can leave $defs on their root objects; their references have already been resolved.
  recursiveRemoveDefs(parsed, "", new Set<unknown>);

  const aliases = new Set(Object.entries(bundled.components?.schemas ?? {}).filter(([, schema]) => schema && typeof schema === "object" && "$ref" in schema).map(([key]) => key));
  moveSharedSchemaObjects(parsed, aliases);

  let result = await generateOpenAPITypes(parsed);

  const sourcefiles = new Map<string, { symbols: Set<string>; defs: string }>;

  for (const [pathkey, path] of Object.entries(parsed.paths ?? {}) as [[string, object]]) {
    if (!pathkey.startsWith("/") || !path)
      continue;

    const pathfuncname = "check" + pathkey.replace(/[{}]/g, "").split("/").map(e => e.substring(0, 1).toUpperCase() + e.slice(1)).join("");

    const pathfuncaddedfor = new Set<string>;

    for (const [opkey, op] of Object.entries(path) as [[string, object]]) {
      if (opkey === "parameters" || typeof op !== "object")
        continue;
      if ("x-webhare-implementation" in op) {
        const impl = op["x-webhare-implementation"] as string;
        const ref = splitFileReference(impl);
        if (!ref)
          continue;

        const emptydef = { symbols: new Set<string>(), defs: "" };
        const def = sourcefiles.get(ref.file) ?? (sourcefiles.set(ref.file, emptydef) && emptydef);

        if (!pathfuncaddedfor.has(ref.file)) {
          pathfuncaddedfor.add(ref.file);

          def.defs += `\nexport async function ${pathfuncname}(req: TypedRestRequest<APIAuthInfo, ${JSON.stringify(pathkey)}>) {
  // process parameters
  if ("TODO: parameter check failure")
    return { response: req.createErrorResponse(HTTPErrorCode.BadRequest, { error: "bad request" }) };

  return {
    response: null,
    result: "TODO: processed parameter data"
  };
}
`;
        }


        def.symbols.add("TypedRestRequest");

        let sig = `export async function ${ref.name}(req: TypedRestRequest<APIAuthInfo, ${JSON.stringify(`${opkey} ${pathkey}`)}>): Promise<WebResponse> {
  const check = await ${pathfuncname}(req);
  if (check.response)
    return check.response;

  // do operation using check.result
  if (!check.result)
    return req.createErrorResponse(HTTPErrorCode.InternalServerError, { error: "Operation failed" });

  // Type of successful response (if multiple responses are possible, add the specific response as the second type parameter)
  const result: RestResponseType<typeof req> = {
    todo: "Response"
  };
`;
        if ("responses" in op) {
          const responses = op.responses as object;
          for (const key of Array.from(Object.keys(responses)).map(k => Number(k) as HTTPStatusCode)) {
            if (key >= 400) { //a HTTP error code

              sig += `  if ("error_${getHTTPStatusCodeName(key)}")
    return req.createErrorResponse(HTTPErrorCode.${getHTTPStatusCodeName(key)}, { error: \`Got error ${getHTTPStatusCodeName(key)}\` });
`;
            }
          }

          for (const key of Array.from(Object.keys(responses)).map(k => Number(k) as HTTPStatusCode)) {
            if (key >= 200 && key < 400) { //a HTTP success code
              const v = responses[key as keyof typeof responses] as { content?: { "application/json": unknown } };
              if (v.content?.["application/json"]) {
                sig += `
  return req.createJSONResponse(HTTPSuccessCode.${getHTTPStatusCodeName(key)}, result);
`;
              } else {
                sig += `
  return req.createRawResponse(HTTPSuccessCode.${getHTTPStatusCodeName(key)}, "raw response");
`;
              }
              break;
            }
          }
          sig += "}\n";

          def.defs += sig;
        }
      }
    }
  }

  if ("x-webhare-authorization" in parsed) {
    const ref = splitFileReference(parsed["x-webhare-authorization"] as string);
    if (ref) {
      const emptydef = { symbols: new Set<string>(), defs: "" };
      const def = sourcefiles.get(ref.file) ?? (sourcefiles.set(ref.file, emptydef) && emptydef);
      def.symbols.add("TypedRestAuthorizationRequest");

      def.defs =
        `export async function checkBearerToken(req: TypedRestAuthorizationRequest): Promise<RestAuthorizationResult<APIAuthInfo>> {
  throw new Error("TODO check tokens");
}

` + def.defs;
    }
  }

  const signatures = `
/* Signatures and examples:
${Array.from(sourcefiles.entries()).map(([file, def]) => `
## File ${file}

import { HTTPSuccessCode, HTTPErrorCode, RestAuthorizationResult, RestResponseType, WebResponse } from "@webhare/router";
import { ${Array.from(def.symbols).sort().join(", ")} } from ${JSON.stringify(importname)};


type APIAuthInfo = null;

` + def.defs).join("\n")}*/
`;


  const clientname = `OpenAPI${tag}Client`;

  result = `${isservice ? `import type { OperationIds, OpenApiTypedRestAuthorizationRequest, OpenApiTypedRestRequest } from "@webhare/openapi-client/src/types";
` : ``}import { TypedOpenAPIClient, type TypedClientRequestBody, type TypedClientResponse, type GetClientTypeParams, type PathsForMethod } from "@webhare/openapi-client/src/typedclient";

${result}

/** API client class for this API.
 */
export class ${clientname} extends TypedOpenAPIClient<paths, components> {
  /* no extra props yet */
}

/** Type of the request body for a specific API call
 */
export type ${clientname}RequestBody<
  Method extends "get" | "post" | "patch" | "put" | "delete",
  MethodPath extends PathsForMethod<GetClientTypeParams<${clientname}>["paths"], Method>
> = TypedClientRequestBody<${clientname}, Method, MethodPath>;

export type ${clientname}Response<
  Method extends "get" | "post" | "patch" | "put" | "delete",
  MethodPath extends PathsForMethod<GetClientTypeParams<${clientname}>["paths"], Method>
> = TypedClientResponse<${clientname}, Method, MethodPath>;
`;
  if (isservice)
    result += `
/** Type with the possible operations, in the form of \`\${method} \${path}\`
 */
export type DeclaredOperations = OperationIds<paths>;

/** Type to use for the RestRequest when implementing an operation (or function for all operations of a path). In the latter case,
 * access to success responses and the body is restricted when these differ between the operations.
 * @typeParam Auth - Format of authorization data
 * @typeParam OperationId - Operation id, eg "get /path" or "/path" for all operations of that path
 */
export type TypedRestRequest<Auth, OperationId extends DeclaredOperations> = OpenApiTypedRestRequest<Auth, paths, components, OperationId>;

/** Type to use for the RestRequest when implementing an authentication function.
 */
export type TypedRestAuthorizationRequest = OpenApiTypedRestAuthorizationRequest<paths, components>;
` + signatures;

  return result;
}

async function generateFile(options: GenerateContext, service: OpenAPIDescriptor, module: string, name: string, isservice: boolean) {
  const importname = whconstant_builtinmodules.includes(module)
    ? `modules/platform/generated/openapi/${module}/${name}`
    : `wh:openapi/${module}/${name}`;

  const timername = `Generating OpenAPI ${module}:${name}`;
  if (options.verbose)
    console.time(timername);

  const retval = await createOpenAPITypeDocuments(toFSPath(service.spec), service.merge && toFSPath(service.merge), service, importname, name, isservice);
  if (options.verbose)
    console.timeEnd(timername);

  return retval;
}

function getFilesForModules(serviceconfig: Services, module: string, processmodules: string[]): FileToUpdate[] {
  const retval: FileToUpdate[] = [];
  //FIXME as client and services use separate XML nodes but build the same name, who prevents a clash?
  const openapis = [
    ...serviceconfig.openAPIClients.map(_ => ({ ..._, isservice: false })),
    ...serviceconfig.openAPIServices.map(_ => ({ ..._, isservice: true }))
  ].filter(_ => processmodules.some(m => _.name.startsWith(m + ":")));
  for (const item of openapis) {
    const [modulename, name] = item.name.split(":");
    retval.push({
      type: "openapi",
      path: "openapi/" + module + "/" + name + ".ts",
      module,
      generator: (context: GenerateContext) => generateFile(context, item, modulename, name, item.isservice)
    });
  }

  return retval;
}

export async function generateOpenAPIDefs(serviceconfig: Services, context: GenerateContext, platform: boolean, mods: string[]): Promise<string> {
  const openapis = [
    ...serviceconfig.openAPIClients.map(_ => ({ ..._, isservice: false })),
    ...serviceconfig.openAPIServices.map(_ => ({ ..._, isservice: true }))
  ].filter(_ => mods.some(m => _.name.startsWith(m + ":")))
    .map(_ => ({
      name: _.name,
      varname: _.name.replace(':', '__'),
    }));

  return `${generatorBanner}

import { TypedOpenAPIClient } from "@webhare/openapi-client/src/typedclient";
import type { } from "@mod-platform/generated/ts/openapi.ts";

${openapis.map(api => `import type { paths as ${api.varname}__paths, components as ${api.varname}__components } from "../openapi/${api.name.replace(":", "/")}.ts"`).join('\n')}

declare module ${JSON.stringify(platform ? "@mod-platform/generated/ts/openapi.ts" : "wh:ts/openapi.ts")} {
}

declare module "@mod-platform/generated/ts/openapi.ts" {
  export interface OpenAPIClientDefinitions {
${openapis.map(api => `    ${JSON.stringify(api.name)}: TypedOpenAPIClient<${api.varname}__paths, ${api.varname}__components>;`).join('\n')}
  }
}
`;
}

export async function listAllModuleOpenAPIDefs(): Promise<FileToUpdate[]> {
  const serviceconfig = getExtractedConfig("services");
  const noncoremodules = Object.keys(backendConfig.module).filter(m => !whconstant_builtinmodules.includes(m));
  const files = getFilesForModules(serviceconfig, "platform", whconstant_builtinmodules);
  for (const mod of noncoremodules)
    files.push(...getFilesForModules(serviceconfig, mod, [mod]));

  return [
    ...files,
    {
      path: `ts/openapi.ts`,
      module: "platform",
      type: "ts",
      generator: (context: GenerateContext) => generateOpenAPIDefs(serviceconfig, context, true, whconstant_builtinmodules)
    }, {

      path: `ts/openapi.ts`,
      module: "dummy-installed",
      type: "ts",
      generator: (context: GenerateContext) => generateOpenAPIDefs(serviceconfig, context, false, noncoremodules)
    }
  ];
}
