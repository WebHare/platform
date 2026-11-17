/* Editor command handlers */

import type {
  CodeAction,
  CodeActionParams,
  Command,
  Definition,
  DocumentFormattingParams,
  ExecuteCommandParams,
  Hover,
  TextDocumentPositionParams,
  TextEdit,
  WorkDoneProgressServerReporter,
  TextDocumentChangeEvent,
  WorkspaceEdit,
} from "vscode-languageserver";
import type { ModuleFileTypesResponse, StackTraceParams, StackTraceResponse } from "@webhare/lsp-types";

import { connection, connectionConfig, documents } from "./connection";

import { backendConfig, toFSPath, toResourcePath } from "@webhare/services";
import { getAllModuleYAMLs, getModuleFileTypes } from "@webhare/services/src/moduledefparser";
import { readFile } from "node:fs/promises";
import type { TextDocument } from "vscode-languageserver-textdocument";
import { doExecuteCommand, doReformat, doStackTraceRequest, getCodeActions, getDefinitions, getHover } from "./lsp-services";
import { DiagnosticsProcessor } from "./lsp-validation";
import { handleRequestError } from "./request-errors";


const processor = new DiagnosticsProcessor(documents, (uri, diagnostics) => {
  void connection.sendDiagnostics({ uri, diagnostics });
}, e => {
  // Report the error, which may abort the LS (like failing requests do), otherwise just keep running without diagnostics
  if (handleRequestError(e, "rejection", "updateDiagnostics"))
    throw e;
});

export async function didChangeContent(e: TextDocumentChangeEvent<TextDocument>) {
  await processor.update(e.document.uri);
}

export async function definitionRequest(e: TextDocumentPositionParams): Promise<Definition | null> {
  return getDefinitions(documents, e);
}

export async function hoverRequest(e: TextDocumentPositionParams): Promise<Hover | null> {
  const acceptMarkdown = connectionConfig.capabilities?.textDocument?.hover?.contentFormat?.includes("markdown") || false;
  return getHover(documents, e, acceptMarkdown);
}

export async function formattingRequest(params: DocumentFormattingParams): Promise<TextEdit[] | null> {
  const doc = documents.get(params.textDocument.uri);
  if (!doc)
    return null;

  const wd = await beginWorkDoneProgress("Formatting document...");
  const result = await doReformat(doc, params.options);
  wd?.done();
  return result;
}

export async function codeActionRequest(params: CodeActionParams): Promise<Array<Command | CodeAction>> {
  return await getCodeActions(params);
}

export async function executeCommandRequest(params: ExecuteCommandParams): Promise<void> {
  console.log(`doExecuteCommand ${params.command}`, params.arguments);
  const edits = await doExecuteCommand(documents, params);
  if ((edits as { error: string })?.error) {
    connection.window.showErrorMessage((edits as { error: string }).error);
    return;
  }
  // console.dir(edits, { depth: 10 });
  if (edits)
    await connection.workspace.applyEdit(edits as WorkspaceEdit);

  return;
}

export async function stackTraceRequest(params: StackTraceParams): Promise<StackTraceResponse | null> {
  return await doStackTraceRequest(params.lastGuid || null);
}

export async function toResourcePathRequest(params: string): Promise<string | null> {
  return toResourcePath(params, { allowUnmatched: true });
}

export async function toFSPathRequest(params: string): Promise<string | null> {
  return toFSPath(params, { allowUnmatched: true });
}

export async function webHareResourceRequest(params: string): Promise<string | null> {
  const path = toFSPath(params, { allowUnmatched: true });
  return path ? readFile(path, 'utf-8') : null;
}

/** File types per module as last returned by moduleFileTypesRequest */
const lastModuleFileTypes = new Map<string, ModuleFileTypesResponse["fileTypes"]>();

export async function moduleFileTypesRequest(): Promise<ModuleFileTypesResponse> {
  const mods = await getAllModuleYAMLs();
  const fileTypes: ModuleFileTypesResponse["fileTypes"] = [];
  for (const name of Object.keys(backendConfig.module)) {
    const mod = mods.find(_ => _.module === name);
    /* getAllModuleYAMLs skips a module whose moduledefinition.yml doesn't parse, eg. while it's being edited. Keep its
       last known file types, or a syntax error in the platform's moduledefinition.yml would lose the schema needed to
       report it */
    const types = mod ? getModuleFileTypes([mod]).map(type => ({ resourceMask: type.resourceMask, schema: type.schema })) : lastModuleFileTypes.get(name) ?? [];
    lastModuleFileTypes.set(name, types);
    fileTypes.push(...types);
  }
  const modules = Object.entries(backendConfig.module).map(([name, config]) => ({ name, root: config.root }));
  return { modules, fileTypes };
}

async function beginWorkDoneProgress(message: string): Promise<WorkDoneProgressServerReporter | null> {
  if (!connectionConfig.capabilities?.window?.workDoneProgress) {
    return null;
  }
  const wd = await connection.window.createWorkDoneProgress();
  wd.begin(message);
  return wd;
}
