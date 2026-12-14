import type { AuthAuditContext } from "@webhare/auth";

type HarescriptAuditContext = {
  remoteip?: string;
  country?: string;
  browsertriplet?: string;
  user_entityid?: number;
  user_login?: string;
  impersonator_entityid?: number;
  impersonator_login?: string;
};

export type HarescriptJSCallContext = {
  auth: HarescriptAuditContext | null;
  /** Set when the caller shares its primary transaction with the function */
  sharedtransaction?: {
    /** Token identifying this call, to be included in requests for the shared transaction */
    token: string;
    /** Whether the caller has work open */
    workopen: boolean;
  };
};

export function toAuthAuditContext(hscontext: HarescriptAuditContext): AuthAuditContext {
  return {
    clientIp: hscontext.remoteip || undefined,
    browserTriplet: hscontext.browsertriplet || undefined,
    actionBy: hscontext.user_entityid || null,
    actionByLogin: hscontext.user_login || undefined,
    impersonatedBy: hscontext.impersonator_entityid || null,
    impersonatedByLogin: hscontext.impersonator_login || undefined
  };
}
