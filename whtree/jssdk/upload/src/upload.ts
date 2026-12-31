// This gets TypeScript to refer to us by our @webhare/... name in auto imports:
declare module "@webhare/upload" {
}

import * as dompack from "@webhare/dompack";

/* Note: you can't really build a FileList yourself, but FileList doesn't satisfy File[] and neither the reverse works. (noone is really happy with that though)
   So we'll just accept both types */

declare global {
  interface GlobalEventHandlersEventMap {
    "wh:requestfiles": CustomEvent<{
      /** Callback to invoke with the list of files to upload */
      resolve: (files: File[]) => void;
    } & Required<UploadRequestOptions>>;
  }
}

export interface UploadRequestOptions {
  ///List of mimetypes to accept, supports wildcards (eg `image/*`)
  accept?: string[];
  ///Allow multiple files to be selected. By default determined by whether you use requestFiles or requestFile, but can be set to false to force requestFiles to only accept one file
  multiple?: boolean;
}

export interface UploadProgressStatus {
  uploadedBytes: number;
  totalBytes: number;
  uploadedFiles: number;
  totalFiles: number;
  //Upload speed in bytes/sec.
  uploadSpeed: number;
}

/** Information about a chunk upload that failed and will be retried */
export interface UploadRetryStatus {
  /** Index of the file in the manifest */
  file: number;
  /** Name of the file */
  fileName: string;
  /** Offset of the failed chunk in the file */
  offset: number;
  /** The attempt that failed (1 = the first attempt) */
  attempt: number;
  /** Maximum number of attempts per chunk */
  maxAttempts: number;
  /** Milliseconds we'll wait before the next attempt */
  delay: number;
  /** The error that caused the retry */
  error: UploadError;
}

export interface UploadRetryOptions {
  /** Maximum number of attempts per chunk, including the first one. Defaults to 5 */
  maxAttempts?: number;
  /** Delay in milliseconds before the first retry. The delay doubles with every retry. Defaults to 500 */
  initialDelay?: number;
  /** Maximum delay in milliseconds between retries. Defaults to 10000. A Retry-After header from the server can make the wait longer, up to 60 seconds */
  maxDelay?: number;
}

export interface UploadOptions {
  onProgress?: (progress: UploadProgressStatus) => void;
  signal?: AbortSignal;
  /** Retry settings for failed chunks. Network errors and 408, 429 and 5xx (except 507) responses are retried */
  retry?: UploadRetryOptions;
  /** Invoked when a chunk failed and will be retried */
  onRetry?: (status: UploadRetryStatus) => void;
}

/** Error thrown when an upload fails */
export class UploadError extends Error {
  /** HTTP status of the failed chunk upload, 0 if there was no response (eg a network error) */
  readonly status: number;
  /** Whether the failure is temporary and the chunk can be retried */
  readonly retryable: boolean;
  /** Suggested delay in milliseconds before retrying (from a Retry-After header) */
  readonly retryAfter: number | null;

  constructor(message: string, options: { status: number; retryable: boolean; retryAfter?: number | null; cause?: unknown }) {
    super(message, { cause: options.cause });
    this.name = "UploadError";
    this.status = options.status;
    this.retryable = options.retryable;
    this.retryAfter = options.retryAfter ?? null;
  }
}

const abortMessage = "Upload has been aborted";

function isRetryableStatus(status: number) {
  //507: the server is out of disk space for uploads. That takes someone to fix, so retrying only delays the error
  return status === 0 || status === 408 || status === 429 || (status >= 500 && status !== 507);
}

/** Parse a Retry-After header (seconds or an HTTP date) to milliseconds */
function parseRetryAfter(header: string | null): number | null {
  if (!header)
    return null;
  if (/^\d+$/.test(header.trim()))
    return parseInt(header) * 1000;
  const date = Date.parse(header);
  return isNaN(date) ? null : Math.max(0, date - Date.now());
}

function sleepUnlessAborted(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted)
      return reject(new Error(abortMessage));

    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error(abortMessage));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Send a single chunk. Throws an UploadError if the server didn't accept it */
async function sendChunk(url: string, data: Blob, signal: AbortSignal | undefined, onPartialProgress: (loaded: number) => void): Promise<void> {
  if (signal?.aborted)
    throw new Error(abortMessage);

  if (globalThis.XMLHttpRequest) { //let's hope by the time browsers drop XMLHttpRequest, fetch finally has proper progress
    const defer = Promise.withResolvers<void>();
    const xmlhttp = new globalThis.XMLHttpRequest;
    xmlhttp.overrideMimeType("application/octet-stream");
    xmlhttp.upload.addEventListener('progress', ev => onPartialProgress(ev.loaded));
    xmlhttp.addEventListener('abort', () => defer.reject(new Error(abortMessage)));
    xmlhttp.addEventListener('error', () => defer.reject(new UploadError(`Network error uploading to '${url}'`, { status: 0, retryable: true })));
    xmlhttp.addEventListener('load', () => { //invoked when we got a response, which may still be an HTTP error
      if (xmlhttp.status >= 200 && xmlhttp.status < 300)
        defer.resolve();
      else
        defer.reject(new UploadError(`Upload to '${url}' failed with HTTP status ${xmlhttp.status}`, {
          status: xmlhttp.status,
          retryable: isRetryableStatus(xmlhttp.status),
          retryAfter: parseRetryAfter(xmlhttp.getResponseHeader("Retry-After"))
        }));
    });
    xmlhttp.open("POST", url, true);
    xmlhttp.send(data);

    const doAbort = () => xmlhttp.abort();
    signal?.addEventListener("abort", doAbort);
    try {
      await defer.promise;
    } finally {
      signal?.removeEventListener("abort", doAbort);
    }
  } else { //fallback to fetch(). needed on Node, but it'll break progress reporting
    if (!URL.canParse(url, globalThis.location?.href)) //eg. a relative baseURL outside a browser. fetch() would throw a TypeError that looks like a network error
      throw new Error(`Invalid upload URL '${url}', pass a baseURL to createUploadSession to upload from outside a browser`);

    let uploadresult;
    try {
      uploadresult = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: data, // At some point... .stream().pipeThrough(progressTrackingStream) - but see the comment in upload() why it won't work yet
        signal
      });
    } catch (e) {
      if (signal?.aborted)
        throw new Error(abortMessage);
      throw new UploadError(`Network error uploading to '${url}'`, { status: 0, retryable: true, cause: e });
    }

    if (!uploadresult.ok)
      throw new UploadError(`Upload to '${url}' failed with HTTP status ${uploadresult.status}`, {
        status: uploadresult.status,
        retryable: isRetryableStatus(uploadresult.status),
        retryAfter: parseRetryAfter(uploadresult.headers.get("Retry-After"))
      });
  }
}

export interface UploadResult {
  name: string;
  size: number;
  type: string;
  token: string;
}

export interface UploadManifest {
  files: Array<{
    name: string;
    size: number;
    type: string;
  }>;
}

export interface UploadInstructions {
  baseURL: string;
  sessionId: string;
  chunkSize: number;
  signal?: AbortSignal;
}

export type ResourceDescriptorCompatible = {
  resource: Blob;
  mediaType: string;
  fileName: string | null;
};

export interface UploaderBase {
  readonly manifest: UploadManifest;
  upload(instructions: UploadInstructions, options?: UploadOptions): Promise<UploadResult | UploadResult[]>;
}

function isRealBlob(data: Blob) { return data instanceof Blob; }
async function convertToRealBlob(data: Blob): Promise<Blob> { return new Blob([await data.arrayBuffer()]); }

export class MultiFileUploader implements UploaderBase {
  readonly #files: Array<{ name: string; size: number; type: string; data: Blob }>;
  readonly manifest: UploadManifest;
  /** Chunks the server has accepted, as `sessionId#file#offset`, so a new upload() call for the same session can resume */
  readonly #acceptedChunks = new Set<string>();

  constructor(files: Array<File | Blob | ResourceDescriptorCompatible>, signal?: AbortSignal) {
    if (!files.length)
      throw new Error("No files to upload");

    this.#files = files.map(item => (
      "resource" in item ? {
        name: item.fileName ?? "upload",
        size: item.resource.size,
        type: item.mediaType || "application/octet-stream",
        data: item.resource,
      } : {
        name: "name" in item ? item.name : "upload",
        size: item.size,
        type: item.type || "application/octet-stream",
        data: item
      }));
    this.manifest = {
      files: this.#files.map(file => ({ name: file.name, size: file.size, type: file.type }))
    };
  }

  async #sendChunkWithRetries(file: number, offset: number, url: string, data: Blob, options: UploadOptions | undefined, fireProgressEvent: (partialbytes: number) => void) {
    const maxAttempts = Math.max(1, options?.retry?.maxAttempts ?? 5);
    const initialDelay = options?.retry?.initialDelay ?? 500;
    const maxDelay = options?.retry?.maxDelay ?? 10_000;

    for (let attempt = 1; ; ++attempt) {
      try {
        await sendChunk(url, data, options?.signal, fireProgressEvent);
        return;
      } catch (e) {
        if (!(e instanceof UploadError)) //aborted
          throw e;

        const fileName = this.manifest.files[file].name;
        if (!e.retryable || attempt >= maxAttempts)
          throw new UploadError(`Uploading '${fileName}' failed at offset ${offset}${attempt > 1 ? ` after ${attempt} attempts` : ""}: ${e.message}`, { status: e.status, retryable: e.retryable, cause: e });

        //Exponential backoff with some jitter so clients that failed at the same time don't all come back at the same time
        const backoff = Math.min(maxDelay, initialDelay * 2 ** (attempt - 1) * (0.75 + Math.random() * 0.5));
        const delay = Math.round(e.retryAfter !== null ? Math.min(Math.max(e.retryAfter, backoff), 60_000) : backoff);
        fireProgressEvent(0); //forget the partial progress of the failed attempt
        options?.onRetry?.({ file, fileName, offset, attempt, maxAttempts, delay, error: e });
        await sleepUnlessAborted(delay, options?.signal);
      }
    }
  }

  /** Upload the files
   * @param instructions - Upload instructions, as returned by the server's createUploadSession
   * @param options - Upload options
   * @returns The uploaded files
   * @throws UploadError if the upload failed. Calling upload() again with the same instructions resumes the upload:
   *   chunks the server already accepted aren't sent again
   */
  async upload(instructions: UploadInstructions, options?: UploadOptions): Promise<UploadResult[]> {
    const outfiles: UploadResult[] = [];
    let uploadedBytes = 0, uploadedFiles = 0, resumedBytes = 0;
    const totalBytes = this.#files.reduce((acc, file) => acc + file.size, 0);
    const totalFiles = this.#files.length;
    const start = Date.now();

    function fireProgressEvent(partialbytes: number) {
      const curUploaded = uploadedBytes + partialbytes;
      const timeElapsed = Date.now() - start;
      const sentNow = curUploaded - resumedBytes; //don't count the chunks a previous upload() sent in the speed
      options?.onProgress?.({ uploadedBytes: curUploaded, totalBytes, uploadedFiles, totalFiles, uploadSpeed: timeElapsed ? sentNow / (timeElapsed / 1000) : 0 });
    }

    fireProgressEvent(0);

    for (const [idx, file] of this.#files.entries()) {
      for (let offset = 0; offset < file.size; offset += instructions.chunkSize) {
        const chunkKey = `${instructions.sessionId}#${idx}#${offset}`;
        if (this.#acceptedChunks.has(chunkKey)) { //resuming an upload, the server already has this chunk
          const chunkSize = Math.min(instructions.chunkSize, file.size - offset);
          uploadedBytes += chunkSize;
          resumedBytes += chunkSize;
          fireProgressEvent(0);
          continue;
        }

        let data = file.data.slice(offset, offset + instructions.chunkSize);
        // Data needs to be a real Blob for XMLHttpRequest to work
        if (!isRealBlob(data))
          data = await convertToRealBlob(data);
        const uploadurl = `${instructions.baseURL}&offset=${offset}&file=${idx}`;


        /* we can't use fetch as we can't do progress tracking there!
           there's https://stackoverflow.com/questions/35711724/upload-progress-indicators-for-fetch but it requires duplex: half which requires QUIC/H2

           https://fetch.spec.whatwg.org/#fetch-api says
           The fetch() method is relatively low-level API for fetching resources. It covers slightly more ground than XMLHttpRequest, although it is currently lacking when it comes to request progression (not response progression).

        let bytesUploaded = 0;
        const progressTrackingStream = new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk: Uint8Array, controller: TransformStreamDefaultController<Uint8Array>) {
            controller.enqueue(chunk);
            bytesUploaded += chunk.byteLength;
            console.log("upload progress:", bytesUploaded / data.size);
            // uploadProgress.value = bytesUploaded / totalBytes;
          },
          flush(controller: TransformStreamDefaultController<Uint8Array>) {
            console.log("completed stream");
          },
        });
           */
        await this.#sendChunkWithRetries(idx, offset, uploadurl, data, options, fireProgressEvent);
        this.#acceptedChunks.add(chunkKey);
        uploadedBytes += data.size;
      }

      outfiles.push({ ...this.manifest.files[idx], token: instructions.sessionId + '#' + idx });
      ++uploadedFiles;
      fireProgressEvent(0);
    }

    return outfiles;
  }
}

export class SingleFileUploader implements UploaderBase {
  uploader;

  get manifest() {
    return this.uploader.manifest;
  }

  constructor(file: File | Blob | ResourceDescriptorCompatible) {
    this.uploader = new MultiFileUploader([file]);
  }

  async upload(instructions: UploadInstructions, options?: UploadOptions): Promise<UploadResult> {
    return (await this.uploader.upload(instructions, options))[0];
  }
}

async function getFilelistFromUser(multiple: boolean, accept: string[]): Promise<File[]> {
  const defer = Promise.withResolvers<File[]>();
  if (dompack.dispatchCustomEvent(window, "wh:requestfiles", { bubbles: true, cancelable: true, detail: { resolve: defer.resolve, multiple, accept } })) {
    const input = document.createElement('input');
    input.type = "file";
    input.multiple = multiple;

    if (accept.length)
      input.accept = accept.join(",");
    input.addEventListener("change", () => defer.resolve([...input.files || []]));
    input.addEventListener("cancel", () => defer.resolve([]));
    input.showPicker();
  }

  const list = await defer.promise;
  if (!multiple && list.length > 1)
    throw new Error(`wh:requestfiles intercepter selected multiple files, but only one was requested`);
  return list;
}

export async function requestFiles(options?: UploadRequestOptions): Promise<File[] | null> {
  const files = await getFilelistFromUser(!(options?.multiple === false), options?.accept || []);
  if (!files.length)
    return null;

  return files;
}

// We're adding a separate interface for single-file uploads as it's quite annoying to have to deal with interfaces generalized for multiple files if you really, really know you only ever wanted one file anyway
export async function requestFile(options?: UploadRequestOptions): Promise<File | null> {
  const files = await getFilelistFromUser(false, options?.accept || []);
  if (files.length !== 1)
    return null;

  return files[0];
}

/** Convert a file to a data: URL
 * @param file - The file to convert
 * @returns A promise that resolves to the data: URL
*/
export function getFileAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader;
    // MDN: When the read operation is finished… the loadend event is triggered.
    reader.addEventListener("loadend", () => {
      //At that time, the result attribute contains the data as a data: URL representing the file's data as a base64 encoded string.
      resolve(reader.result as string);
    });
    reader.addEventListener("error", () => reject(new Error("Failed to load file")));
    reader.readAsDataURL(file);
  });
}

/** Percent-decode a string directly into bytes (decodeURIComponent would require the result to be valid UTF-8) */
function percentDecodeToBytes(str: string): Uint8Array<ArrayBuffer> {
  const input = new TextEncoder().encode(str);
  const output = new Uint8Array(input.length);
  let outpos = 0;
  for (let i = 0; i < input.length; ++i) {
    const hex = input[i] === 0x25 /* % */ ? String.fromCharCode(input[i + 1], input[i + 2]) : "";
    if (/^[0-9a-f]{2}$/i.test(hex)) {
      output[outpos++] = parseInt(hex, 16);
      i += 2;
    } else {
      output[outpos++] = input[i];
    }
  }
  return output.subarray(0, outpos);
}

/** Convert a data: URL to a file without using fetch() (which the page's Content-Security-Policy may block for data: URLs)
 * @param dataURL - The data: URL to convert. Both base64 and percent-encoded data are supported
 * @param options - Options
 * @param options.fileName - Name for the returned file. Defaults to "file"
 * @param options.maxSize - Maximum size of the decoded data in bytes. Larger data is rejected before it is decoded
 * @returns The file, with its type set to the data: URL's media type (lowercased, without parameters)
 * @throws If the data: URL is invalid or its data exceeds maxSize
 */
export function getDataURLAsFile(dataURL: string, options?: { fileName?: string; maxSize?: number }): File {
  const match = dataURL.match(/^data:([^,]*?)(;base64)?,(.*)$/s);
  if (!match)
    throw new Error("Invalid data: URL");

  const maxSize = options?.maxSize;
  if (maxSize !== undefined) {
    /* Quick check on the encoded length so we don't decode excessively large data. Base64 takes 4 characters per 3 bytes
       of data, percent-encoding up to 3 characters per byte. Base64 may itself be percent-encoded (eg. %2B for '+') */
    const base64Length = Math.ceil(maxSize / 3) * 4;
    const maxEncodedLength = match[2] ? base64Length * (match[3].includes("%") ? 3 : 1) : maxSize * 3;
    if (match[3].length > maxEncodedLength)
      throw new Error(`Data is too large (more than ${maxSize} bytes)`);
  }

  const type = match[1].split(";")[0].trim().toLowerCase();
  const bytes = match[2] ? Uint8Array.from(atob(match[3].replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))), c => c.charCodeAt(0))
    : percentDecodeToBytes(match[3]);
  if (maxSize !== undefined && bytes.byteLength > maxSize)
    throw new Error(`Data is too large (${bytes.byteLength} bytes)`);

  return new File([bytes], options?.fileName ?? "file", { type });
}
