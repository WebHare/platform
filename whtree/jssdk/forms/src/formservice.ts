import { createClient, type GetClientInterface } from "@webhare/jsonrpc-client";
import type { AddressValidationOptions, AddressValidationStatus } from "./address";
import type { FormSubmitResult } from "@mod-publisher/js/forms/formbase";
import type { EmailValidationResult, RPCFormTarget, RPCFormInvokeRPC, RPCFormSubmission, RPCFormMessage } from "./types";
import type { ToSnakeCase } from "@webhare/std";
import type { UploadInstructions, UploadManifest } from "@webhare/upload";
import type { AddressValue } from "@webhare/address";
import type { CaptchaProvider } from "@mod-publisher/js/captcha/api";


/// HareScript uses 'nr_detail' instead of 'houseNumber'
export type HareScriptAddressValue = Omit<AddressValue, "houseNumber"> & { nr_detail?: string };

export interface HareScriptAddressValidationResult {
  status: AddressValidationStatus;
  errors: Array<{
    ///Fields affected by the error
    fields: string[];
    ///Error message in the requested language
    message: string;
  }>;
  corrections: Partial<Record<keyof HareScriptAddressValue, string>> | null;
}

export interface PublisherFormService {
  /** Validate an email address for validity (including against server configured correction/blacklists)
   *
   * @param langcode - Language code for messages
   * @param emailaddress - Address to validate
   * @returns Validation result
   */
  validateEmail(langcode: string, emailaddress: string): Promise<EmailValidationResult>;

  formValidateEmail(target: RPCFormTarget & { field: string }, emailaddress: string): Promise<EmailValidationResult>;

  /** Verify address */
  verifyAddress(url: string, address: HareScriptAddressValue, options: AddressValidationOptions): Promise<HareScriptAddressValidationResult>;

  formSubmit(submitinfo: RPCFormSubmission): Promise<FormSubmitResult>;

  formInvoke(submitinfo: RPCFormInvokeRPC): Promise<{
    messages: RPCFormMessage[];
    result: unknown;
  }>;

  requestBuiltinForm(submitinfo: RPCFormTarget, filename: string, formname: string): Promise<{ html: string }>;

  /** Request permission to upload files for a field. The field decides whether it accepts them
   * @param target - The form, and in `field` where the file is in the form's value: the names of the fields and the ids or positions of the rows leading to it, separated by dots
   * @param manifest - Manifest of the upload
   * @returns Upload instructions, in snake case, or why the upload is refused
   */
  requestUpload(target: RPCFormTarget & { field: string }, manifest: UploadManifest): Promise<ToSnakeCase<UploadInstructions> | FormUploadRefusal>;

  /** Get captcha configuration. This is needed when the form will preactivate captchas (if form submission requests a captcha it will transmit provider setting in the error metadata) */
  getCaptchaConfiguration(submitinfo: RPCFormTarget): Promise<CaptchaProvider | null>;
}

/** The answer to an upload request that is refused */
export interface FormUploadRefusal {
  /** Why it is refused: 'disk-space', 'upload-too-large' or 'file-too-large'. Custom fields may return other codes */
  refused: string;
  /** Maximum size of a file in MB, if a file is larger than that */
  maxfilesize?: number;
}

let hsformservice: GetClientInterface<PublisherFormService> | undefined;

export function getFormService(): GetClientInterface<PublisherFormService> {
  hsformservice ||= createClient<PublisherFormService>("publisher:forms");
  return hsformservice;
}
