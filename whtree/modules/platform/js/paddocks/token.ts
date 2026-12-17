/* The token the paddock page hands to an app. It's stateless (encrypted for this server) and bound to the user's wrdauth
   session token, so it's valid exactly as long as that session: logging out ends it too. */

import { decryptForThisServer, encryptForThisServer } from "@webhare/services";
import { db } from "@webhare/whdb";
import type { PlatformDB } from "@mod-platform/generated/db/platform";
import { defaultDateTime } from "@webhare/hscompat";
import { openPaddockById, type Paddock } from "./paddocks";

declare module "@webhare/services" {
  interface ServerEncryptionScopes {
    "platform:paddock": {
      /** Paddock (id of its WRD schema) */
      p: number;
      /** Version number */
      v: number;
      /** User (WRD entity id) */
      u: number;
      /** The user's wrdauth session (wrd.tokens id of its id token) */
      s: number;
    };
  }
}

export interface PaddockTokenInfo {
  paddock: Paddock;
  /** The version the app was served from */
  version: number;
  /** WRD entity id of the user */
  userId: number;
}

/** Create a token for an app */
export function createPaddockToken(paddockId: number, version: number, userId: number, sessionTokenId: number): string {
  return encryptForThisServer("platform:paddock", { p: paddockId, v: version, u: userId, s: sessionTokenId });
}

/** Verify a token
 * @returns The paddock (opened with the user's rights), version and user, or an error
 */
export async function verifyPaddockToken(token: string): Promise<PaddockTokenInfo | { error: string }> {
  const data = decryptForThisServer("platform:paddock", token, { nullIfInvalid: true });
  if (!data)
    return { error: "Invalid token" };

  const session = await db<PlatformDB>()
    .selectFrom("wrd.tokens")
    .select(["entity", "expirationdate"])
    .where("id", "=", data.s)
    .where("type", "=", "id")
    .executeTakeFirst();
  if (!session || session.entity !== data.u)
    return { error: "The session has ended" };
  if (session.expirationdate.getTime() > defaultDateTime.getTime() && session.expirationdate < new Date)
    return { error: "The session has expired" };

  let paddock;
  try {
    paddock = await openPaddockById(data.p, { actor: { userId: data.u, userGuid: "" } });
    await paddock.getVersion(data.v); //checks that the version still exists and that the user may still see it
  } catch {
    return { error: "No access to this paddock version" };
  }
  return { paddock, version: data.v, userId: data.u };
}
