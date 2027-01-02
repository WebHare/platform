// This gets TypeScript to refer to us by our @webhare/... name in auto imports:
declare module "@webhare/services" {
}

import * as fs from "node:fs";
import { backendConfig } from "./config";
import type { UploadManifest } from "@webhare/upload";
import type { AccessLogLine, PxlLogLine } from "./logging";
import type { RichTextDocument, RTDSource } from "./richdocument";
import type { RuntimeIssueReport } from "./runtimeissues";

export { registerResourceDependency, addResourceChangeListener } from "@webhare/services/src/hmr.ts";
export { toFSPath, toResourcePath, resolveResource, isAbsoluteResource, parseResourcePath, getResourceEventMasks } from "./resources";
export type { ToFSPathOptions } from "./resources";
export { openBackendService, type GetBackendServiceInterface } from "./ipc/backendservice.ts";
export { BackendServiceConnection } from "./ipc/ipc-base.ts";
export { runBackendService, type BackendServiceController, type BackendServiceOptions, type ServiceClientFactoryFunction, type ServiceControllerFactoryFunction, type WebHareService } from "./ipc/backendservicerunner.ts";
export { backendConfig, getServerRoles, hasServerRole } from "./config";
export type { WebHareBackendConfiguration } from "./config";
export { getTempDir } from "./tempdir";
export { broadcast, subscribe, subscribeToEventStream, signalOnEvent } from "./backendevents";
export type { BackendEvent, BackendEventSubscription } from "./backendevents";

export { log, logNotice, logError, logDebug, readLogLines } from "./logging";
export type { LoggableRecord } from "./logmessages";
export { reportRuntimeIssue, type RuntimeIssue } from "./runtimeissues";

export { ResourceDescriptor, isResourceDescriptor, mapExternalWHFSRef, unmapExternalWHFSRef, exportFileAsFetch, type ExportOptions, type ExportedResource, type ResourceSource, type ResizedImage, type ResizeMethod } from "./descriptor";
export { lockMutex, hasMutex, type Mutex } from "./mutex";

//Task APIs moved to @webhare/tasks. These re-exports remain for existing modules
export { TaskRequest, scheduleTask, scheduleTimedTask, retrieveTaskResult, cancelTask, listTasks, describeTask } from "@webhare/tasks";
export type { TaskResponse } from "@webhare/tasks";

export { readRegistryKey, writeRegistryKey, getRegistryKeyEventMasks, readRegistryNode, deleteRegistryKey, deleteRegistryNode, signalOnRegistryKeyChange, type RegistryKeys, type RegistryKeyOfType } from "./registry";
export { WebHareBlob } from "./webhareblob";
export { getSignatureForThisServer, validateSignatureForThisServer, encryptForThisServer, decryptForThisServer, type DecryptOptions } from "./secrets";
export { prepareMail } from "./mail";
export { applyConfiguration } from "./applyconfig";
export { fetchResource } from "./fetchresource";
export { createServerSession, getServerSession, closeServerSession, updateServerSession, createUploadSession, getUploadedFile, type UploadSessionOptions, type UploadDebugFailure } from "./sessions";
export { loadWittyResource } from "./witty.ts";
export { importJSFunction, importJSObject, JSLibraryImporter, signalOnImportChange, signalOnResourceChange, type ImportedJSLibrary as ImportedJSLibrary } from "./resourcetools.ts";

export { buildRTD, RichTextDocument } from "./richdocument";
export type { RTDSource } from "./richdocument";
export { buildInstance, buildWidget } from "./instance";
export type { Instance, TypedInstance, Widget } from "./instance";

export { LocalCache, type LocalCacheKey, type LocalCacheOptions, type LocalCacheValueRecord } from "./localcache.ts";

/** @deprecated use RTDSource instead */
export type RTDBuildSource = RTDSource;

export type { CheckResult, CheckFunction } from "@mod-platform/js/checks/checkapi";
export type { ContentValidationFunction, ValidationState, ValidationOptions } from "@mod-platform/js/devsupport/validation";
export { IntExtLink } from "./intextlink";

export { matchesThisServer, type IfWebHare } from "@mod-system/js/internal/generation/shared.ts";

/** Extend this interface to register broadcast event formats */
export interface BackendEvents {
  "platform:assetpackcontrol.update": { assetpacks: string[] };
  "platform:appliedconfig": null;
  "system:managedtasks.any.new": { taskids: number[] };
  "system:modulesupdate": null;
  /** Report a file as changed to watchsourcefiles, which processes it as if its filesystem watcher had seen it change */
  "platform:invalidatefile": { path: string };
  /** A runtime issue was reported, see reportRuntimeIssue */
  "platform:runtimeissue": RuntimeIssueReport;
  /** One or more runtime issues were dismissed or expired. Any next report should reopen them */
  "platform:runtimeissueclosed": null;
  /** Invoked when completing oauth2 authorization, used to inform HareScript token getters */
  "platform:internal.peer_token_response": {
    requestId: string;
    /** The whuserPeerserver storing the token, 0 on error */
    peerId: number;
    error: string;
  };
  "tollium:oauth_response": {
    responseid: string;
    responsetype: string;
    version: number;
    token: string;
    scopes: string[];
    error: string;
    expires: Date;
  };
}

/** Extend this interface to define the format of your own secret scopes */
export interface ServerEncryptionScopes {
}

/** Extend this interface to describe backend services */
export interface BackendServices {
}

/** Common logging formats */
export interface LogFormats {
  /** Webserver PXL log */
  "platform:pxl": PxlLogLine;
  /** Webserver access log */
  "platform:access": AccessLogLine;
}

/** Extend this interface to define the format of your own sessions  */
export interface SessionScopes {
  [key: string]: Record<string, unknown>;

  "platform:uploadsession": {
    manifest: UploadManifest;
    chunkSize: number;
    /** Simulated failures (normalized, -1 = any file/offset, times 0 = always) */
    debugFailures?: Array<{ file: number; chunkOffset: number; status: number; times: number }>;
  };
}

export async function isWebHareRunning() {
  /* TODO it would be better to attempt to connect to the bridge to test online-ness *if* we can get the bridge to immediately report it cannot connect?
          pid analysis is even less reliable in node as we can't test process names */
  try {
    const pidfile = fs.readFileSync(backendConfig.dataRoot + ".webhare.pid", 'utf-8');
    const pid = parseInt(pidfile);
    return Boolean(pid);
  } catch (e) {
    return false;
  }
}

/** @deprecated From WH5.7+, we'll rename RichDocument to RichTextDocument to strictly match the RTD initials */
export type RichDocument = RichTextDocument;
