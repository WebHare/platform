import { ExtensionContext, Uri, extensions, workspace } from 'vscode';
import { existsSync } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import type { ModuleFileTypesResponse } from '@webhare/lsp-types';
import { ErrorCodes, ResponseError } from 'vscode-languageclient/node';
import { getModuleFileTypes, getWebHareResource, onDidStartClient } from './client';

const SCHEMA = "webhare";

interface CompiledFileTypes {
	modules: ModuleFileTypesResponse["modules"];
	fileTypes: Array<{ resourceMask: RegExp; schema: string }>;
}

/** File types as registered in the moduleFileTypes of the modules of the connected WebHare. null until received */
let fileTypes: CompiledFileTypes | null = null;
/** Increased on every refresh, so an older response can't overwrite a newer one */
let refreshGeneration = 0;

/** Schemas for WebHare versions that don't offer webHare/getModuleFileTypes yet, and until the file types are received */
const fallbackSchemas: Array<{ suffix: string; schema: string }> = [
	{ suffix: '/moduledefinition.yml', schema: "mod::platform/data/schemas/moduledefinition.schema.yml" },
	{ suffix: '/modulescreens.yml', schema: "mod::platform/data/schemas/modulescreens.schema.yml" },
	{ suffix: '.siteprl.yml', schema: "mod::platform/data/schemas/siteprofile.schema.yml" },
	{ suffix: '/moduleshops.yml', schema: "mod::webshop/data/schemas/moduleshops.schema.yml" },
];

/** Map a filesystem path to a mod:: resource path, like toResourcePath in @webhare/services */
function toResourcePath(types: CompiledFileTypes, fsPath: string): string | null {
	for (const mod of types.modules)
		if (fsPath.startsWith(mod.root))
			return `mod::${mod.name}/${fsPath.substring(mod.root.length)}`;
	return null;
}

/** Whether a directory contains a moduledefinition, by directory. Cleared when the file types are refreshed */
const moduleDirCache = new Map<string, boolean>();

function isModuleDir(dir: string): boolean {
	let result = moduleDirCache.get(dir);
	if (result === undefined) {
		result = existsSync(join(dir, "moduledefinition.yml")) || existsSync(join(dir, "moduledefinition.xml"));
		moduleDirCache.set(dir, result);
	}
	return result;
}

/** Guess the resource path of a file in a module the connected WebHare doesn't know under this path (eg. a module that
    isn't installed, another checkout or worktree, a symlinked path or a path mounted in a container), by taking the
    folder with the nearest moduledefinition as the module */
function guessResourcePath(fsPath: string): string | null {
	for (let dir = dirname(fsPath); dir !== dirname(dir); dir = dirname(dir))
		if (isModuleDir(dir))
			return `mod::${basename(dir)}/${relative(dir, fsPath).split(sep).join("/")}`;
	return null;
}

/** Convert a mod:: resource path to a URI that onRequestSchemaContent will resolve */
function toSchemaURI(resource: string): string | undefined {
	if (!resource.startsWith("mod::"))
		return undefined;
	return `${SCHEMA}:///${resource.substring(5)}`;
}

// vscode-yaml requires this callback to be synchronous, so we work from the preloaded fileTypes
function onRequestSchemaURI(resource: string): string | undefined {
	if (!fileTypes) {
		const fallback = fallbackSchemas.find(type => resource.endsWith(type.suffix));
		return fallback ? toSchemaURI(fallback.schema) : undefined;
	}

	const uri = Uri.parse(resource);
	// Files outside modules (eg a siteprofile in a work directory) are matched by their path so non-anchored masks still work
	const matchPath = (uri.scheme === "file" && (toResourcePath(fileTypes, uri.fsPath) || guessResourcePath(uri.fsPath))) || uri.path;
	const match = fileTypes.fileTypes.find(type => type.resourceMask.test(matchPath));
	return match ? toSchemaURI(match.schema) : undefined;
}

async function onRequestSchemaContent(schemaUri: string): Promise<string | undefined> {
	const parsedUri = Uri.parse(schemaUri);
	if (parsedUri.scheme !== SCHEMA) {
		return undefined;
	}

	try {
		const resource = "mod::" + parsedUri.path.substring(1);
		const schema = await getWebHareResource(resource);
		return schema ?? undefined;
	} catch (e) {
		console.error(e);
	}
}

async function refreshFileTypes() {
	const generation = ++refreshGeneration;
	try {
		const result = await getModuleFileTypes();
		if (!result || generation !== refreshGeneration)
			return;

		const compiled: CompiledFileTypes = { modules: result.modules, fileTypes: [] };
		for (const type of result.fileTypes) {
			try {
				compiled.fileTypes.push({ resourceMask: new RegExp(type.resourceMask, 'i'), schema: type.schema });
			} catch (e) {
				console.error(`Invalid resourceMask '${type.resourceMask}' for schema '${type.schema}'`, e);
			}
		}
		fileTypes = compiled;
		moduleDirCache.clear(); //a module may have been added since
	} catch (e) {
		console.error("Unable to retrieve module file types: " + (e as Error).message);
		// Use the fallback schemas for a WebHare that doesn't offer getModuleFileTypes yet. Keep the file types we have
		// on other (possibly temporary) errors, eg. when the client is restarting
		if (generation === refreshGeneration && e instanceof ResponseError && e.code === ErrorCodes.MethodNotFound)
			fileTypes = null;
	}
}

export async function activateYAML(context: ExtensionContext) {
	context.subscriptions.push(onDidStartClient(() => void refreshFileTypes()));
	// A moduledefinition.yml change may add or update moduleFileTypes
	context.subscriptions.push(workspace.onDidSaveTextDocument(doc => {
		if (doc.uri.path.endsWith("/moduledefinition.yml"))
			void refreshFileTypes();
	}));
	void refreshFileTypes(); //in case the client was already running

	const ext = extensions.getExtension("redhat.vscode-yaml");
	if (!ext)
		return console.log("vscode-yaml not found");

	try {
		//https://github.com/redhat-developer/vscode-yaml/wiki/Extension-API
		const api = await ext.activate();
		api.registerContributor(SCHEMA, onRequestSchemaURI, onRequestSchemaContent);
		console.log("vscode-yaml configured");
	} catch (e) {
		console.error("Error activating YAML extension: " + (e as Error).message);
		console.log(e);
		//ignore to prevent uncaught exception, we don't expect our callers to catch
	}
}
