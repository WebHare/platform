/* Definitions for our custom language server requests, shared as type definitions to external users */

import type { TextDocumentIdentifier } from "vscode-languageserver-types";

// getStackTrace response
export interface StackTraceResponse {
  errors: StackTraceError[];
}

// One stack trace entry
export interface StackTraceError {
  date: Date;
  guid: string;
  groupid: string;
  stack: StackTraceItem[];
}

// Stack trace item (the first item of a trace contains the error message,
// subsequent items contain calling functions)
interface StackTraceItem {
  message?: string;
  func?: string;
  filename: string;
  line: number;
  col: number;
  editorpath: string;
  primary: boolean;
}

// Parameters for the getStackTrace call
export interface StackTraceParams {
  textDocument: TextDocumentIdentifier;
  lastGuid?: string;
}

export interface WHServerInitializeResult { //sent during LSP connection
  whServerInfo: {
    dataRoot: string;
  };
}

/** One moduleFileTypes registration, as returned by webHare/getModuleFileTypes */
export interface ModuleFileType {
  /** Regular expression (matched case insensitively) against the resource path of a file, eg `^mod::[^/]+/moduledefinition\.yml$` */
  resourceMask: string;
  /** Resource path of the JSON schema for these files, eg `mod::platform/data/schemas/moduledefinition.schema.yml` */
  schema: string;
}

/** getModuleFileTypes response. Contains everything a client needs to map a file to its schema synchronously */
export interface ModuleFileTypesResponse {
  /** Module names and their root directories (with trailing slash) to map filesystem paths to `mod::` resource paths */
  modules: Array<{ name: string; root: string }>;
  /** File types registered by all modules */
  fileTypes: ModuleFileType[];
}
