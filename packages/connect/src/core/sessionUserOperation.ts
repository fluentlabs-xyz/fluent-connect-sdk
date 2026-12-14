import {
  bytesToHex,
  concat,
  encodeAbiParameters,
  type Hex,
  hexToBytes,
  numberToHex,
  parseAbiParameters,
  slice,
} from "viem";

import type { FluentSessionKey } from "./sessionKeyStore";

/** The order of the P-256 group; a signature's `s` is low when it is at most half of it. */
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

/** The signature fields ZeroDev's WebAuthn signer V0.0.4 decodes. */
const ENVELOPE_FIELDS = parseAbiParameters(
  "bytes authenticatorData, string clientDataJSON, uint256 responseTypeLocation, uint256 r, uint256 s, bool usePrecompiled",
);

/**
 * 37 bytes, the shortest WebAuthn defines: a zero relying-party hash, since no authenticator takes
 * part, the flags user present and user verified, which the signer requires, and a zero counter.
 */
const AUTHENTICATOR_DATA = concat([numberToHex(0, { size: 32 }), "0x05", "0x00000000"]);

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** The one `clientDataJSON` form whose `type` is at byte 1, where `responseTypeLocation` points. */
const clientDataOf = (userOpHash: Hex) =>
  `{"type":"webauthn.get","challenge":"${base64Url(hexToBytes(userOpHash))}"}`;

/** `0xff` is Kernel's marker of the signer's own part in a permission signature. */
const envelope = (clientData: string, r: bigint, s: bigint): Hex =>
  concat([
    "0xff",
    encodeAbiParameters(ENVELOPE_FIELDS, [AUTHENTICATOR_DATA, clientData, 1n, r, s, true]),
  ]);

/**
 * The signature an operation carries while its gas is estimated: the length of every real one,
 * over no operation, which is what the service counts `preVerificationGas` over.
 */
export const SESSION_SIGNATURE_STUB: Hex = envelope(
  clientDataOf(numberToHex(P256_N / 3n, { size: 32 })),
  P256_N / 3n,
  P256_N / 3n,
);

/**
 * Signs `userOpHash` with the App's session key and returns the permission signature Kernel hands
 * to ZeroDev's WebAuthn signer: an assertion made here, with no authenticator prompt, whose
 * challenge is the hash. `s` is normalized to its low half, which the signer requires.
 */
export async function signSessionUserOperation(
  key: FluentSessionKey,
  userOpHash: Hex,
): Promise<Hex> {
  const clientData = clientDataOf(userOpHash);
  const clientDataHash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(clientData),
  );
  const signed = concat([hexToBytes(AUTHENTICATOR_DATA), new Uint8Array(clientDataHash)]);
  const signature = bytesToHex(
    new Uint8Array(
      await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        key.privateKey,
        // A view over its own `ArrayBuffer`, which the DOM type asks for and viem's does not say.
        signed as Uint8Array<ArrayBuffer>,
      ),
    ),
  );
  const s = BigInt(slice(signature, 32, 64));
  return envelope(clientData, BigInt(slice(signature, 0, 32)), s > P256_N / 2n ? P256_N - s : s);
}
