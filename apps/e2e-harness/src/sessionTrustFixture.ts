/**
 * The trust table `/?sessionKeys=fictional` compares the App's modules with, and `undefined` on
 * every other page, which leaves the table the SDK ships, an empty one. `vite.config.ts` passes it
 * to the real `isSessionGrantReadyForChain`.
 *
 * An offline fixture: the code hashes and commits are made up, so no module deployed on a chain
 * matches them. The addresses are the ones the installed ZeroDev packages use, which the real
 * check compares too.
 */
const ADDRESSES = {
  root_validator: "0x845ADb2C711129d4f3966735eD98a9F09fC4cE57",
  call_policy: "0x9a52283276A0ec8740DF50bF01B28A80D880eaf2",
  paymaster: "0xC1f36BF0B66f8ac4Ac8a7477378fe9C718c57c56",
  gas_policy: "0xaeFC5AbC67FfD258abD0A3E54f65E70326F84b23",
  entry_point: "0x0000000071727De22E5E9d8BAf0edAc6f37da032",
  webauthn_signer: "0x65DEeC8fEe717dc044D0CFD63cCf55F02cCaC2b3",
  kernel_implementation: "0xd6CEDDe84be40893d153Be9d467CD6aD37875b28",
  timestamp_policy: "0xB9f8f524bE6EcD8C945b1b87f9ae5C192FdCE20F",
  kernel_factory: "0x2577507b78c2008Ff367261CB6285d44ba5eF2E9",
};

const fictional = {
  20994: Object.fromEntries(
    Object.entries(ADDRESSES).map(([role, address], index) => [
      role,
      {
        address,
        code_hash: `0x${`f${index + 1}`.repeat(32)}`,
        source_commit: `${index + 1}e`.repeat(20),
      },
    ]),
  ),
};

export const trustTable =
  new URLSearchParams(location.search).get("sessionKeys") === "fictional" ? fictional : undefined;
