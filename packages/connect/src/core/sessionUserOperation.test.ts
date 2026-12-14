/**
 * The WebAuthn envelope a session key signs an operation with, over a real P-256 key pair of
 * Node's WebCrypto. Nothing is faked.
 */
import { decodeAbiParameters, type Hex, hexToBytes, parseAbiParameters, size, slice } from "viem";
import { describe, expect, it } from "vitest";

import type { FluentSessionKey } from "./sessionKeyStore";
import { SESSION_SIGNATURE_STUB, signSessionUserOperation } from "./sessionUserOperation";

const HASH: Hex = `0x${"1f".repeat(32)}`;
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

const open = (signature: Hex) =>
  decodeAbiParameters(
    parseAbiParameters("bytes, string, uint256, uint256, uint256, bool"),
    slice(signature, 1),
  );

async function sessionKey(): Promise<FluentSessionKey> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ]);
  return { ...pair, pubkey: "0x04" };
}

describe("signSessionUserOperation", () => {
  it("signs the operation's hash as the challenge of an assertion with a low s", async () => {
    const key = await sessionKey();
    // Half of all P-256 signatures have a high `s`; none of these may keep one.
    for (let round = 0; round < 16; round += 1) {
      const signature = await signSessionUserOperation(key, HASH);
      expect(slice(signature, 0, 1)).toBe("0xff");
      const [authenticatorData, clientDataJSON, typeLocation, r, s, usePrecompiled] =
        open(signature);
      expect(authenticatorData).toBe(`0x${"00".repeat(32)}0500000000`);
      const challenge = Buffer.from(hexToBytes(HASH)).toString("base64url");
      expect(clientDataJSON).toBe(`{"type":"webauthn.get","challenge":"${challenge}"}`);
      expect(clientDataJSON.indexOf('"type"')).toBe(Number(typeLocation));
      expect(usePrecompiled).toBe(true);
      expect(s).toBeLessThanOrEqual(P256_N / 2n);

      const clientDataHash = await crypto.subtle.digest("SHA-256", Buffer.from(clientDataJSON));
      const raw = Buffer.from(
        r.toString(16).padStart(64, "0") + s.toString(16).padStart(64, "0"),
        "hex",
      );
      const signed = Buffer.concat([hexToBytes(authenticatorData), new Uint8Array(clientDataHash)]);
      await expect(
        crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key.publicKey, raw, signed),
      ).resolves.toBe(true);
    }
  });

  it("is as long as the stub its gas is estimated with", async () => {
    expect(size(await signSessionUserOperation(await sessionKey(), HASH))).toBe(
      size(SESSION_SIGNATURE_STUB),
    );
  });
});
