import "../../common.lang.json";
import * as dompack from "dompack";
import { getTid } from "@webhare/gettid";
import { UploadError, type UploadProgressStatus, type UploadRetryStatus } from "@webhare/upload";
import type { ObjFrame } from "@mod-tollium/webdesigns/webinterface/components/frame/frame";
import type ObjProgress from "@mod-tollium/webdesigns/webinterface/components/progress/progress";


/** Whether an upload failed because the connection or the server failed, rather than eg. an invalid request */
function isConnectionError(error: unknown): boolean {
  return error instanceof UploadError && error.retryable;
}

/** The server refused to start an upload because of the disk space it has left. `code` is that of the server's UploadRefusedError */
export class UploadNotAcceptedError extends UploadError {
  readonly code: string;

  constructor(code: string) {
    super(`The server refused the upload (${code})`, { status: 507, retryable: false }); //same status as a refused chunk
    this.name = "UploadNotAcceptedError";
    this.code = code;
  }
}

/** Get the text that explains why an upload failed */
function getErrorTid(error: unknown): string {
  if (error instanceof UploadNotAcceptedError && error.code === "upload-too-large")
    return 'tollium:shell.upload.messages.toolarge';
  if (error instanceof UploadError && error.status === 507) //the server is low on disk space
    return 'tollium:shell.upload.messages.diskfull';
  return isConnectionError(error) ? 'tollium:shell.upload.messages.connectionfailed' : 'tollium:shell.upload.messages.unknownerror';
}

/** Whether retrying the upload can succeed. 410 means the upload session expired, a retry starts a new one */
function canRetryUpload(error: unknown): boolean {
  return isConnectionError(error) || (error instanceof UploadError && error.status === 410);
}

/** Displaying a progress dialog during a \@webhare/frontend uploader
    @param screen - Owner screen
*/
export default class UploadDialogController {
  started = false;
  lastProgress?: UploadProgressStatus;
  /** Set while we're waiting to retry a failed chunk */
  retrying: UploadRetryStatus | null = null;
  aborter;
  screen: ObjFrame;
  dialog?: ObjFrame;
  done = false;
  busylock?;

  constructor(screen: ObjFrame, aborter: AbortController) {
    this.aborter = aborter;
    this.screen = screen;

    // Mark the ui busy for testing purposes
    this.busylock = dompack.flagUIBusy();
  }

  onProgress = (progress: UploadProgressStatus) => {
    //a progress event with partial bytes means the next attempt is sending data again. the reset to 0 we get just before onRetry is not one
    if (this.retrying && progress.uploadedBytes > (this.lastProgress?.uploadedBytes ?? 0))
      this.retrying = null;
    this.lastProgress = progress;
    if (!this.started) {
      this.started = true;
      this.gotStart();
    }
    this.gotProgress();
  };

  /** Compute division factor, postfix and presentation values for a list of byte-sites
      Uses the max value to compute the best presentation
  */
  computePresentationSizes(values: number[]) {
    const max = Math.max(...values);
    let divider = 1024, postfix = 'KB';
    if (max > 1250 * 1024) {
      divider = 1024 * 1024;
      postfix = 'MB';
    }

    return {
      divider: divider,
      postfix: postfix,
      values: values.map(i => ({ txt: (i / divider).toFixed(1) }))
    };
  }

  onRetry = (status: UploadRetryStatus) => {
    this.retrying = status;
    this.gotProgress();
  };

  /// Calculate the progress texts to show
  computeTexts() {
    const state = { uploaded: this.lastProgress?.uploadedBytes || 0, size: this.lastProgress?.totalBytes || 0, speed: this.lastProgress?.uploadSpeed || 0 };
    const size_stuff = this.computePresentationSizes([state.uploaded, state.size]);
    const speed_stuff = this.computePresentationSizes([state.speed]);

    const retval =
    {
      progress: 100 * state.uploaded / state.size,
      sizes: size_stuff.values[0].txt + ' / ' + size_stuff.values[1].txt + ' ' + size_stuff.postfix,
      speed: this.retrying ? getTid('tollium:shell.upload.progress.retrying', this.retrying.attempt + 1, this.retrying.maxAttempts)
        : state.speed ? speed_stuff.values[0].txt + ' ' + speed_stuff.postfix + '/s' : getTid('tollium:shell.upload.progress.calculating')
    };
    return retval;
  }

  gotStart() {
    const texts = this.computeTexts();
    this.dialog = this.screen.displayapp!.createScreen(
      {
        frame: {
          bodynode: 'root',
          specials: ['cancelaction'],
          title: getTid('tollium:shell.upload.progress.title')
        },
        root: {
          type: 'panel', lines: [
            { layout: "block", items: [{ item: "body" }] },
            { layout: "block", items: [{ item: "footer" }] }
          ]
        },
        body: {
          type: 'panel',
          lines: [
            { title: getTid('tollium:shell.upload.progress.progress'), items: [{ item: "progress" }] },
            { title: getTid('tollium:shell.upload.progress.size'), items: [{ item: "sizestxt" }] },
            { title: getTid('tollium:shell.upload.progress.speed'), items: [{ item: "speedtxt" }] }
          ],
          spacers: { top: true, bottom: true, left: true, right: true },
          width: '75x',
          minwidth: '35x', //setting an absolute width on a panel will enforce it as a minwidth unless explicitly set differently
        },
        footer: {
          type: 'panel',
          lines: [{ items: [{ item: "cancelbutton" }], layout: 'right' }],
          spacers: { top: true, bottom: true, left: true, right: true },
          isfooter: true,
          width: '1pr'
        },
        progress: { type: 'progress', width: '1pr' },
        sizestxt: { type: 'text', value: texts.sizes },
        speedtxt: { type: 'text', value: texts.speed },
        cancelaction: { type: 'action', hashandler: true, unmasked_events: ['execute'] }, //ADDME can we lose the hashandler requirement? perhaps even unmasked_events ?
        cancelbutton: { type: 'button', title: getTid('~cancel'), action: 'cancelaction' }
      });

    (this.dialog.getComponent('progress') as ObjProgress).onMsgSetValMax({ max: 100, value: texts.progress });
    this.dialog.setMessageHandler("cancelaction", "execute", this.wantAbort.bind(this));
    this.dialog.setMessageHandler("frame", "close", this.wantAbort.bind(this));
  }

  gotProgress() {
    if (this.dialog) {
      const texts = this.computeTexts();
      (this.dialog.getComponent('progress') as ObjProgress).onMsgSetValMax({ max: 100, value: texts.progress });
      this.dialog.getComponent('sizestxt')!.setValue(texts.sizes);
      this.dialog.getComponent('speedtxt')!.setValue(texts.speed);
    }
  }

  /** Report the successful end of the upload */
  gotEnd() {
    // Disable cancel for visual feedback until we have a chance to fully dismiss the dialog
    this.dialog?.getComponent('cancelbutton')!.setEnabled(false);
  }

  /** Tell the user the upload failed and, if retrying can help, let them choose whether to retry it (eg. after fixing their internet connection)
      @param error - The error that stopped the upload
      @returns True if the user wants to retry, false if they cancelled or closed the error. The progress dialog is then closed too
  */
  askRetry(error: unknown): Promise<boolean> {
    //TODO can't we use simplescreen.es here?
    this.done = true;
    this.dialog?.getComponent('cancelbutton')!.setEnabled(false);
    //the upload itself is no longer busy. note that callers (eg. upload actions) may keep the UI flagged busy until they get the result
    this.busylock?.release();
    this.busylock = undefined;

    const canRetry = canRetryUpload(error);
    const errormessagedialog = this.screen.displayapp!.createScreen(
      {
        frame: { bodynode: 'root', specials: ['retryaction', 'cancelaction'], title: getTid('tollium:shell.upload.messages.errortitle'), defaultbutton: canRetry ? 'retrybutton' : 'cancelbutton' },
        root: {
          type: 'panel', lines: [
            { layout: "block", items: [{ item: "body" }] },
            { layout: "block", items: [{ item: "footer" }] }
          ]
        },
        body: {
          type: 'panel',
          lines: [{ items: [{ item: "text" }], layout: 'left' }],
          spacers: { top: true, bottom: true, left: true, right: true },
          width: '75x',
          minwidth: '35x'
        },
        footer: {
          type: 'panel',
          lines: [{ items: canRetry ? [{ item: "retrybutton" }, { item: "cancelbutton" }] : [{ item: "cancelbutton" }], layout: 'right' }],
          spacers: { top: true, bottom: true, left: true, right: true },
          isfooter: true,
          width: '1pr'
        },
        text: { type: 'text', value: getTid(getErrorTid(error)), wordwrap: true, width: '1pr' },
        retryaction: { type: 'action', hashandler: true, unmasked_events: ['execute'] }, //ADDME can we lose the hashandler requirement? perhaps even unmasked_events ?
        cancelaction: { type: 'action', hashandler: true, unmasked_events: ['execute'] },
        retrybutton: { type: 'button', title: getTid('tollium:shell.upload.messages.retry'), action: 'retryaction' },
        cancelbutton: { type: 'button', title: getTid(canRetry ? '~cancel' : '~close'), action: 'cancelaction' }
      });

    const choice = Promise.withResolvers<boolean>();
    const onChoice = (retry: boolean, data: unknown, callback: () => void) => {
      // Unbusy for this handler
      callback();
      errormessagedialog.terminateScreen();

      if (retry) { //back to the progress dialog
        this.done = false;
        this.retrying = null;
        this.busylock = dompack.flagUIBusy();
        this.dialog?.getComponent('cancelbutton')!.setEnabled(true);
      } else {
        this.close();
      }
      choice.resolve(retry);
    };
    errormessagedialog.setMessageHandler("retryaction", "execute", onChoice.bind(null, true));
    errormessagedialog.setMessageHandler("cancelaction", "execute", onChoice.bind(null, false));
    errormessagedialog.setMessageHandler("frame", "close", onChoice.bind(null, false));
    return choice.promise;
  }

  wantAbort(data: unknown, callback: () => void) {
    // Unbusy for this handler
    callback();

    // If already done (and still showing the dialog) we're waiting for tollium callbacks to close the dialog.
    // So ignore user abort.
    if (this.done)
      return;

    // Abort upload & close dialog
    this.aborter.abort();
    //this.close();
  }

  close() {
    // Close progress dialog if still present
    if (this.dialog)
      this.dialog.terminateScreen();
    this.dialog = undefined;

    // Close busylock if still present
    if (this.busylock)
      this.busylock.release();
    this.busylock = undefined;
  }
}
