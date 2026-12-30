import { getServerSession, updateServerSession } from "@webhare/services";
import { db } from "@webhare/whdb";
import type { PlatformDB } from "@mod-platform/generated/db/platform";

/** Claim the result of an OpenID Connect login, so it can be used to log in only once. Must be invoked inside work.
 * @param oauth2Session - The oauth2session the landing received
 * @returns False if the session doesn't exist (anymore), isn't for a login or was already used to log in
 */
export async function claimOAuth2Login(oauth2Session: string): Promise<boolean> {
  //Lock the session, so of two simultaneous requests only one can claim it
  await db<PlatformDB>().selectFrom("system.sessions").select("id").where("sessionid", "=", oauth2Session).forUpdate().execute();

  const sessdata = await getServerSession("system:oauth2", oauth2Session);
  if (sessdata?.client_scope !== "platform:openidlogin" || sessdata.redeemed)
    return false;

  //Keep the session itself, 'wh auth list-oauth2-initiations' still needs it
  if (sessdata.tokeninfo)
    await updateServerSession("system:oauth2", oauth2Session, { ...sessdata, redeemed: true });
  return true;
}
