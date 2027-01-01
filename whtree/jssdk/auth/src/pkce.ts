import { createHash } from "node:crypto";
import type { CodeChallengeMethod } from "./types";

/** Create the PKCE (RFC 7636) code challenge for a code verifier */
export function createCodeChallenge(verifier: string, method: CodeChallengeMethod): string {
  switch (method) {
    case "plain":
      return verifier;
    case "S256":
      return createHash("sha256").update(verifier).digest("base64url");
    default:
      throw new Error(`Invalid code challenge method '${method}', allowed are 'plain' or 'S256'`);
  }
}
