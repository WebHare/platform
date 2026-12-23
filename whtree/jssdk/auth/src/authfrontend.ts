import type { WebRequest } from "@webhare/router";
import { getApplyTesterForURL, type WRDAuthPluginSettings } from "@webhare/whfs/src/applytester";
import type { AnyWRDSchema } from "@webhare/wrd";
import { IdentityProvider } from "./identity";
import jwt from "jsonwebtoken";
import type { JWTPayload } from "./customizer";
import { getIdCookieName } from "./cookie-support";

export { getIdCookieName } from "./cookie-support";

export async function getCookieBasedUser(req: WebRequest, wrdSchema: AnyWRDSchema, wrdauth: WRDAuthPluginSettings) {
  /* try the cookie header, but only the one we're configured for, otherwise we'd still check unprefixed headers,
      breaking the whole point of __Host-/__Secure- (being unsettable by JS)
  */
  const { idCookie } = getIdCookieName(wrdauth, req.url.startsWith("https:"));
  const logincookie = req.getCookie(idCookie);
  const accessToken = logincookie?.match(/ accessToken:(.+)$/)?.[1];
  return accessToken ? getUserForAccessToken(accessToken, wrdSchema) : null;
}

async function getUserForAccessToken(accessToken: string, wrdSchema: AnyWRDSchema) {
  const provider = new IdentityProvider(wrdSchema);
  const tokeninfo = await provider.verifyAccessToken("id", accessToken);
  if (!("error" in tokeninfo))
    return { user: tokeninfo.entity, claims: jwt.decode(accessToken) as JWTPayload }; // TODO accountStatus: tokeninfo.accountStatus - but only useful if we also accept 'ignoreAccountStatus' and return whether this field was actually present in the schema?

  return null;
}

/** Get the user linked to a URL */
export async function getRequestUser(req: WebRequest, pathname: string, wrdSchema: AnyWRDSchema): Promise<{ user: number; claims: JWTPayload /*; accountStatus: WRDAuthAccountStatus | null*/ } | null> {
  if (!wrdSchema)
    throw new Error("No WRDSchema provided");

  const accessToken = req.headers.get("Authorization")?.match(/Bearer *(.+)$/i)?.[1];
  if (accessToken)
    return getUserForAccessToken(accessToken, wrdSchema);

  // Fallback on cookies, but only if WRDAuth is configured to the correct schema
  const originURL = req.getOriginURL(pathname);
  if (!originURL)
    return null;

  const info = await getApplyTesterForURL(originURL);
  const wrdauth = await info?.getWRDAuth();

  if (wrdauth?.wrdSchema === wrdSchema.tag)
    return getCookieBasedUser(req, wrdSchema, wrdauth);

  return null;
}
