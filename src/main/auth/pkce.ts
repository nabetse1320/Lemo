// PKCE (RFC 7636) and random tokens for OAuth flows.
import { createHash, randomBytes } from "node:crypto";

/** Verifier and S256 challenge pair. */
export interface Pkce {
  verifier: string;
  challenge: string;
}

/** Creates a PKCE pair: 32 random bytes as verifier, base64url(sha256(verifier)) as challenge. */
export function createPkce(): Pkce {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier, "utf8").digest("base64url");
  return { verifier, challenge };
}

/** Unguessable token for OAuth `state` and `nonce`. */
export function randomToken(): string {
  return randomBytes(32).toString("base64url");
}
