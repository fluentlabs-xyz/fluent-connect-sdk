/**
 * Whether a verified Session grant is ready for use on the chain: only when the App's metadata
 * (`GET /wallet/apps/{app_id}?chain_id=`) carries a complete Module manifest whose modules are the
 * ones the grant's permission was rebuilt with and whose paymaster is the grant's, every address,
 * code hash and source commit in it is the one the SDK's trust table holds for that chain and
 * role, and an active policy revision the grant repeats exactly, but for the permission groups the
 * person chose, which it holds whole and in order. Missing or mismatched data
 * answers `false`: the grant stays stored, and nothing may use it on the chain.
 *
 * The metadata is fluent-connect-service at 3bce7a922a8fb214c71b60cd13c71cd674477ec3
 * (`docs/session-grants.md`, `wire: metadata-response`). The manifest is that service's synthetic
 * fixture (`internal/servers/connect/testdata/session_module_manifests.fixture.json`): its
 * addresses are the ZeroDev and Kernel constants the permission vectors were compiled against,
 * and every code hash and commit is made up, so it proves nothing about deployed code. The trust
 * table the cases inject repeats that made-up provenance only to prove the comparison.
 *
 * The cases that inject no table read the one the SDK ships, which trusts the nine reviewed
 * modules of chain 20994. `REVIEWED_MODULES` states those modules on its own, so that an edit of
 * the shipped table alone fails here. Nothing is read from a chain.
 */
import { describe, expect, it } from "vitest";

import { isSessionGrantReadyForChain, readActiveOperationGasCeiling } from "./sessionGrantManifest";

type Grant = Parameters<typeof isSessionGrantReadyForChain>[0];

const APP_ID = "app_8908941315934a06b738c6804ce26132";
const APP_ORIGIN = "http://localhost:5173";
const ACCOUNT = "0xCfC4C807Ed404ae1a65fbe0EdaA09EF002E75838";
const BLEND = "0x83Fed707A8dDDC2535aE591CF19fB6C91D542D8E";
const ST_BLEND = "0xcd78874E6625557C3C50891969ac1040DE26E097";
const PAYMASTER = "0xC1f36BF0B66f8ac4Ac8a7477378fe9C718c57c56";
const KERNEL_FACTORY = "0x2577507b78c2008Ff367261CB6285d44ba5eF2E9";
const ONE = "0x0000000000000000000000000000000000000001";

/** The item at `index` of a fixture list, which every case here names by position. */
function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  expect(item, `fixture item ${index}`).toBeDefined();
  return item as T;
}

const RULES = [
  {
    target: BLEND,
    signature: "transfer(address,uint256)",
    selector: "0xa9059cbb",
    arguments: [
      { name: "to", type: "address", equals: "account" },
      { name: "amount", type: "uint256", equals: "0" },
    ],
    native_value_per_call: "0",
    registry_entry_id: "6f0e8d2a-4b1c-4e2f-9a3b-1c2d3e4f5a6b",
  },
  {
    target: ST_BLEND,
    signature: "deposit(uint256,address)",
    selector: "0x6e553f65",
    arguments: [
      { name: "assets", type: "uint256", equals: "0" },
      { name: "receiver", type: "address", equals: "account" },
    ],
    native_value_per_call: "0",
    registry_entry_id: "7a1f9e3b-5c2d-4f3a-8b4c-2d3e4f5a6b7c",
  },
];

const GRANT = {
  app_id: APP_ID,
  app_origin: APP_ORIGIN,
  chain_id: 20994,
  account: ACCOUNT,
  session_pubkey: {
    x: "0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296",
    y: "0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5",
  },
  revision: 1,
  policy: {
    rules: RULES,
    native_value_cap: { per_call: "0", per_period: "0" },
    token_caps: [{ token: BLEND, symbol: "BLEND", per_call: "0", per_period: "0" }],
    period: "utc_day",
    paymaster: PAYMASTER,
    permission_flag: "0x0002",
    valid_after: 1_800_000_000,
    valid_until: 1_800_003_600,
  },
  permission_id: "0xd41134e3",
  enable_signature: `0x${"ab".repeat(65)}`,
  init_code: "0x",
  action: { address: "0x0000000000000000000000000000000000000000", selector: "0xe9ae5c53" },
  validity: { valid_after: 1_800_000_000, valid_until: 1_800_003_600 },
};

const MODULES = [
  [
    "root_validator",
    "0x845ADb2C711129d4f3966735eD98a9F09fC4cE57",
    "https://github.com/zerodevapp/kernel",
  ],
  [
    "call_policy",
    "0x9a52283276A0ec8740DF50bF01B28A80D880eaf2",
    "https://github.com/zerodevapp/kernel-7579-plugins",
  ],
  ["paymaster", PAYMASTER, "https://github.com/pimlicolabs/singleton-paymaster"],
  [
    "gas_policy",
    "0xaeFC5AbC67FfD258abD0A3E54f65E70326F84b23",
    "https://github.com/zerodevapp/kernel-7579-plugins",
  ],
  [
    "entry_point",
    "0x0000000071727De22E5E9d8BAf0edAc6f37da032",
    "https://github.com/eth-infinitism/account-abstraction",
  ],
  [
    "webauthn_signer",
    "0x65DEeC8fEe717dc044D0CFD63cCf55F02cCaC2b3",
    "https://github.com/zerodevapp/kernel-7579-plugins",
  ],
  [
    "kernel_implementation",
    "0xd6CEDDe84be40893d153Be9d467CD6aD37875b28",
    "https://github.com/zerodevapp/kernel",
  ],
  [
    "timestamp_policy",
    "0xB9f8f524bE6EcD8C945b1b87f9ae5C192FdCE20F",
    "https://github.com/zerodevapp/kernel-7579-plugins",
  ],
  ["kernel_factory", KERNEL_FACTORY, "https://github.com/zerodevapp/kernel"],
].map(([role, address, source_repo], index) => ({
  role,
  address,
  code_hash: `0x${`f${index + 1}`.repeat(32)}`,
  source_repo,
  source_commit: `${index + 1}e`.repeat(20),
}));

const METADATA = {
  app_id: APP_ID,
  name: "Demo App",
  logo_url: null,
  origins: ["http://127.0.0.1:5173", APP_ORIGIN],
  session_keys: true,
  chain_id: 20994,
  policy_revision: {
    status: "active",
    revision: 1,
    rules: RULES,
    native_value_cap: { per_call: "0", per_period: "0" },
    token_caps: [{ token: BLEND, symbol: "BLEND", per_call: "0", per_period: "0" }],
    period: "utc_day",
    max_grant_lifetime_seconds: 86_400,
    paymaster: PAYMASTER,
  },
  module_manifest: {
    chain_id: 20994,
    kernel_version: "0.3.3",
    entry_point_version: "0.7",
    modules: MODULES,
  },
};

/** A fictional trust table of one chain: the fixture's own made-up hashes and commits. */
const FICTIONAL_MODULES = Object.fromEntries(
  MODULES.map(({ role, address, code_hash, source_commit }) => [
    role as string,
    { address: address as string, code_hash, source_commit },
  ]),
);
const FICTIONAL_TRUST = { 20994: FICTIONAL_MODULES };

/** The reviewed modules of chain 20994, written out: never derived from the table under test. */
const REVIEWED_MODULES = [
  {
    role: "root_validator",
    address: "0x845ADb2C711129d4f3966735eD98a9F09fC4cE57",
    code_hash: "0x2f8b585e669feb673b21af5666d38b5a9ef3c361cf29a48299240fa97c890708",
    source_repo: "https://github.com/zerodevapp/kernel",
    source_commit: "e18c700262224cc6853e58ae53f0609d68eed773",
  },
  {
    role: "call_policy",
    address: "0x9a52283276A0ec8740DF50bF01B28A80D880eaf2",
    code_hash: "0x99fc4b02bdbb9a5133728a2bfffb458bf8530b1b068d6d4334f69dcb454ace78",
    source_repo: "https://github.com/zerodevapp/kernel-7579-plugins",
    source_commit: "d4855f547176dbaa453c1768f527cbda67b17abc",
  },
  {
    role: "timestamp_policy",
    address: "0xB9f8f524bE6EcD8C945b1b87f9ae5C192FdCE20F",
    code_hash: "0x1e7146c888fec3f757e9ed5473b766cdb8a782e1e10c39f65cbc68f4ab83c4d2",
    source_repo: "https://github.com/zerodevapp/kernel-7579-plugins",
    source_commit: "6e4db072c03817846bc3f4a78176722f2428f705",
  },
  {
    role: "gas_policy",
    address: "0xaeFC5AbC67FfD258abD0A3E54f65E70326F84b23",
    code_hash: "0x906572ca775c1eebe7f038c0ca621fb6e53232916733659dbbe60ab8630550be",
    source_repo: "https://github.com/zerodevapp/kernel-7579-plugins",
    source_commit: "60e8429f7df510aaf87fb0ecf99f6dd87a2faa20",
  },
  {
    role: "webauthn_signer",
    address: "0x65DEeC8fEe717dc044D0CFD63cCf55F02cCaC2b3",
    code_hash: "0x62b28fd017f103166adc173fd9c173ff3f74238bcf1646fcca69bed4630f7380",
    source_repo: "https://github.com/fluentlabs-xyz/solidity-contracts",
    source_commit: "00e1309cf9643469b863b52d56759c8a861f1931",
  },
  {
    role: "paymaster",
    address: "0xC1f36BF0B66f8ac4Ac8a7477378fe9C718c57c56",
    code_hash: "0x20d941487e2a4337ee575ca973db269161cad885a8b735618f5f510e6ea75a95",
    source_repo: "https://github.com/pimlicolabs/singleton-paymaster",
    source_commit: "1e2305d1102242379b582142f62bd17add12b8c2",
  },
  {
    role: "entry_point",
    address: "0x0000000071727De22E5E9d8BAf0edAc6f37da032",
    code_hash: "0x8db5ff695839d655407cc8490bb7a5d82337a86a6b39c3f0258aa6c3b582fc58",
    source_repo: "https://github.com/eth-infinitism/account-abstraction",
    source_commit: "7af70c8993a6f42973f520ae0752386a5032abe7",
  },
  {
    role: "kernel_implementation",
    address: "0xd6CEDDe84be40893d153Be9d467CD6aD37875b28",
    code_hash: "0x8695a0f01916aa07d756f171089455798caa91e5a7d6a35dc2863675420a31a7",
    source_repo: "https://github.com/zerodevapp/kernel",
    source_commit: "cd697c7e21715d015e0643af22310a99aa17433b",
  },
  {
    role: "kernel_factory",
    address: "0x2577507b78c2008Ff367261CB6285d44ba5eF2E9",
    code_hash: "0xcc4b1b98f5716bf61042d87bfedd4709a5c9a597c41f3bb0e6fb6fe1a4ebd37a",
    source_repo: "https://github.com/zerodevapp/kernel",
    source_commit: "cd697c7e21715d015e0643af22310a99aa17433b",
  },
];
const REVIEWED_METADATA = {
  ...METADATA,
  module_manifest: { ...METADATA.module_manifest, modules: REVIEWED_MODULES },
};

type Metadata = typeof METADATA;
type Module = (typeof MODULES)[number];

function metadataWith(change: (metadata: Metadata) => void, base: Metadata = METADATA): Metadata {
  const metadata = structuredClone(base);
  change(metadata);
  return metadata;
}

function grantWith(change: (grant: typeof GRANT) => void): Grant {
  const grant = structuredClone(GRANT);
  change(grant);
  return grant as Grant;
}

const moduleOf = (metadata: Metadata, role: string) =>
  metadata.module_manifest.modules.find((module) => module.role === role) as Module;

/** Readiness against the fictional trust table. */
const ready = (grant: Grant, metadata: unknown) =>
  isSessionGrantReadyForChain(grant, metadata, FICTIONAL_TRUST);

/** The fictional trust table with one role's record changed. */
const trustWith = (role: string, change: Partial<(typeof FICTIONAL_MODULES)[string]>) => ({
  20994: {
    ...FICTIONAL_MODULES,
    [role]: { ...(FICTIONAL_MODULES[role] as (typeof FICTIONAL_MODULES)[string]), ...change },
  },
});

const ROLES = Object.keys(FICTIONAL_MODULES);

/**
 * Expects the shipped table to accept the reviewed manifest and to refuse it once changed. The
 * first half keeps a refusal from passing on a table that accepts nothing.
 */
function expectShippedRefusal(change: (metadata: Metadata) => void) {
  expect(
    isSessionGrantReadyForChain(GRANT as Grant, REVIEWED_METADATA),
    "the unchanged reviewed manifest",
  ).toBe(true);
  expect(isSessionGrantReadyForChain(GRANT as Grant, metadataWith(change, REVIEWED_METADATA))).toBe(
    false,
  );
}

describe("isSessionGrantReadyForChain with the trust table the SDK ships", () => {
  it("is ready with the nine reviewed modules of chain 20994", () => {
    expect(isSessionGrantReadyForChain(GRANT as Grant, REVIEWED_METADATA)).toBe(true);
  });

  it("is not ready with a manifest of made-up code hashes and commits", () => {
    expect(ready(GRANT as Grant, METADATA), "the same data with a trusted provenance").toBe(true);
    expect(isSessionGrantReadyForChain(GRANT as Grant, METADATA)).toBe(false);
  });

  describe.each(REVIEWED_MODULES.map((module) => module.role))("for %s", (role) => {
    it.each([
      ["address", ONE],
      ["code_hash", `0x${"ab".repeat(32)}`],
      ["source_commit", "ab".repeat(20)],
    ] as const)("is not ready when the manifest's %s is another one", (field, value) => {
      expectShippedRefusal((metadata) => {
        moduleOf(metadata, role)[field] = value;
      });
    });

    it("is not ready when the manifest lacks the role", () => {
      expectShippedRefusal(({ module_manifest }) => {
        module_manifest.modules = module_manifest.modules.filter((module) => module.role !== role);
      });
    });

    it("is not ready when the manifest names the role twice", () => {
      expectShippedRefusal((metadata) => {
        metadata.module_manifest.modules.push({ ...moduleOf(metadata, role) });
      });
    });
  });

  it.each<[string, (manifest: Metadata["module_manifest"]) => void]>([
    [
      "names an unknown role beside the nine",
      (manifest) => {
        manifest.modules.push({ ...at(manifest.modules, 0), role: "recovery_module" });
      },
    ],
    [
      "names another Kernel version",
      (manifest) => {
        manifest.kernel_version = "0.3.1";
      },
    ],
    [
      "names another EntryPoint version",
      (manifest) => {
        manifest.entry_point_version = "0.6";
      },
    ],
    [
      "names another chain",
      (manifest) => {
        manifest.chain_id = 20993;
      },
    ],
  ])("is not ready when the manifest %s", (_name, change) => {
    expectShippedRefusal((metadata) => change(metadata.module_manifest));
  });

  it("is not ready when the grant, the revision and the manifest agree on another paymaster", () => {
    const grant = grantWith((changed) => {
      changed.policy.paymaster = ONE;
    });
    const change = (metadata: Metadata) => {
      metadata.policy_revision.paymaster = ONE;
      moduleOf(metadata, "paymaster").address = ONE;
    };
    expect(
      isSessionGrantReadyForChain(
        grant,
        metadataWith(change),
        trustWith("paymaster", { address: ONE }),
      ),
      "the same paymaster with a table that trusts it",
    ).toBe(true);
    expect(isSessionGrantReadyForChain(GRANT as Grant, REVIEWED_METADATA)).toBe(true);
    expect(isSessionGrantReadyForChain(grant, metadataWith(change, REVIEWED_METADATA))).toBe(false);
  });

  it.each([20993, 25363])(
    "is not ready on chain %i, whose modules it does not trust",
    (chainId) => {
      const grant = grantWith((changed) => {
        changed.chain_id = chainId;
      });
      const change = (metadata: Metadata) => {
        metadata.chain_id = chainId;
        metadata.module_manifest.chain_id = chainId;
      };
      const trusted = { [chainId]: FICTIONAL_MODULES };
      expect(
        isSessionGrantReadyForChain(grant, metadataWith(change), trusted),
        "the same chain with a table that trusts it",
      ).toBe(true);
      expect(isSessionGrantReadyForChain(GRANT as Grant, REVIEWED_METADATA)).toBe(true);
      expect(isSessionGrantReadyForChain(grant, metadataWith(change, REVIEWED_METADATA))).toBe(
        false,
      );
    },
  );
});

describe("isSessionGrantReadyForChain against a trust table", () => {
  it("is not ready when the table holds another chain only", () => {
    const trusted = { 20993: FICTIONAL_MODULES };
    expect(isSessionGrantReadyForChain(GRANT as Grant, METADATA, trusted)).toBe(false);
  });

  it.each(ROLES)("is not ready when the table lacks %s", (role) => {
    const trusted = {
      20994: Object.fromEntries(
        Object.entries(FICTIONAL_MODULES).filter(([name]) => name !== role),
      ),
    };
    expect(isSessionGrantReadyForChain(GRANT as Grant, METADATA, trusted)).toBe(false);
  });

  it.each(ROLES)("is not ready when the trusted address of %s is another one", (role) => {
    const trusted = trustWith(role, { address: ONE });
    expect(isSessionGrantReadyForChain(GRANT as Grant, METADATA, trusted)).toBe(false);
  });

  it.each(ROLES)("is not ready when the manifest's well-formed code hash of %s differs", (role) => {
    const metadata = metadataWith((changed) => {
      moduleOf(changed, role).code_hash = `0x${"ab".repeat(32)}`;
    });
    expect(ready(GRANT as Grant, metadata)).toBe(false);
  });

  it.each(ROLES)(
    "is not ready when the manifest's well-formed source commit of %s differs",
    (role) => {
      const metadata = metadataWith((changed) => {
        moduleOf(changed, role).source_commit = "ab".repeat(20);
      });
      expect(ready(GRANT as Grant, metadata)).toBe(false);
    },
  );

  it.each(["code_hash", "source_commit"] as const)(
    "is ready again once the table's %s matches the manifest's",
    (field) => {
      const value = field === "code_hash" ? `0x${"ab".repeat(32)}` : "ab".repeat(20);
      const metadata = metadataWith((changed) => {
        moduleOf(changed, "call_policy")[field] = value;
      });
      const trusted = trustWith("call_policy", { [field]: value });
      expect(isSessionGrantReadyForChain(GRANT as Grant, metadata, trusted)).toBe(true);
    },
  );
});

describe("isSessionGrantReadyForChain", () => {
  it("is ready with a complete manifest of the rebuilt modules and the active revision the grant repeats", () => {
    expect(ready(GRANT as Grant, METADATA)).toBe(true);
  });

  it("is ready for an undeployed account whose init code calls the manifest's Kernel factory", () => {
    const grant = grantWith((changed) => {
      changed.init_code = `${KERNEL_FACTORY}ea6d13ac${"00".repeat(64)}`;
    });
    expect(ready(grant, METADATA)).toBe(true);
  });

  it.each([undefined, null, "metadata", {}])("is not ready with metadata %j", (metadata) => {
    expect(ready(GRANT as Grant, metadata)).toBe(false);
  });

  it("is not ready without a Module manifest", () => {
    const metadata: Partial<Metadata> = structuredClone(METADATA);
    delete metadata.module_manifest;
    expect(ready(GRANT as Grant, metadata)).toBe(false);
  });

  it.each(MODULES.map((module) => module.role))(
    "is not ready when the manifest lacks %s",
    (role) => {
      const metadata = metadataWith((changed) => {
        changed.module_manifest.modules = changed.module_manifest.modules.filter(
          (module) => module.role !== role,
        );
      });
      expect(ready(GRANT as Grant, metadata)).toBe(false);
    },
  );

  it.each<[string, (metadata: Metadata) => void]>([
    [
      "names a role twice",
      (metadata) =>
        void metadata.module_manifest.modules.push({ ...at(metadata.module_manifest.modules, 1) }),
    ],
    [
      "names an unknown role beside the nine",
      (metadata) =>
        void metadata.module_manifest.modules.push({
          ...at(metadata.module_manifest.modules, 0),
          role: "recovery_module",
        }),
    ],
    [
      "names another chain",
      (metadata) => {
        metadata.module_manifest.chain_id = 20993;
      },
    ],
    [
      "names another Kernel version",
      (metadata) => {
        metadata.module_manifest.kernel_version = "0.3.1";
      },
    ],
    [
      "names another EntryPoint version",
      (metadata) => {
        metadata.module_manifest.entry_point_version = "0.6";
      },
    ],
    [
      "has a zero module address",
      (metadata) => {
        moduleOf(metadata, "gas_policy").address = "0x0000000000000000000000000000000000000000";
      },
    ],
    [
      "has a zero code hash",
      (metadata) => {
        moduleOf(metadata, "call_policy").code_hash = `0x${"00".repeat(32)}`;
      },
    ],
    [
      "has a code hash that is not 32 bytes",
      (metadata) => {
        moduleOf(metadata, "call_policy").code_hash = "0xf2f2";
      },
    ],
    [
      "has a source commit that is not 40 lowercase hex",
      (metadata) => {
        moduleOf(metadata, "webauthn_signer").source_commit =
          "6E6E6E6E6E6E6E6E6E6E6E6E6E6E6E6E6E6E6E6E";
      },
    ],
    [
      "has a source repository that is not https",
      (metadata) => {
        moduleOf(metadata, "timestamp_policy").source_repo =
          "http://github.com/zerodevapp/kernel-7579-plugins";
      },
    ],
    [
      "names another Call policy module",
      (metadata) => {
        moduleOf(metadata, "call_policy").address = ONE;
      },
    ],
    [
      "names another Timestamp policy module",
      (metadata) => {
        moduleOf(metadata, "timestamp_policy").address = ONE;
      },
    ],
    [
      "names another Gas policy module",
      (metadata) => {
        moduleOf(metadata, "gas_policy").address = ONE;
      },
    ],
    [
      "names another WebAuthn signer",
      (metadata) => {
        moduleOf(metadata, "webauthn_signer").address = ONE;
      },
    ],
    [
      "names another EntryPoint",
      (metadata) => {
        moduleOf(metadata, "entry_point").address = ONE;
      },
    ],
    [
      "names another paymaster than the grant's",
      (metadata) => {
        moduleOf(metadata, "paymaster").address = ONE;
      },
    ],
  ])("is not ready when the manifest %s", (_name, change) => {
    expect(ready(GRANT as Grant, metadataWith(change))).toBe(false);
  });

  it.each<[string, (metadata: Metadata) => void]>([
    [
      "is for another App",
      (metadata) => {
        metadata.app_id = "app_00000000000000000000000000000000";
      },
    ],
    [
      "is for another chain",
      (metadata) => {
        metadata.chain_id = 20993;
      },
    ],
    [
      "has session keys off",
      (metadata) => {
        metadata.session_keys = false;
      },
    ],
    [
      "does not register the grant's App origin",
      (metadata) => {
        metadata.origins = ["http://127.0.0.1:5173"];
      },
    ],
    [
      "has no active revision",
      (metadata) => {
        metadata.policy_revision = { status: "absent" } as Metadata["policy_revision"];
      },
    ],
    [
      "has another active revision",
      (metadata) => {
        metadata.policy_revision.revision = 2;
      },
    ],
    [
      "allows a shorter lifetime than the grant's",
      (metadata) => {
        metadata.policy_revision.max_grant_lifetime_seconds = 3_599;
      },
    ],
    [
      "has another paymaster",
      (metadata) => {
        metadata.policy_revision.paymaster = ONE;
      },
    ],
    [
      "has another rule",
      (metadata) => {
        metadata.policy_revision.rules = [at(RULES, 0)];
      },
    ],
  ])("is not ready when the App's metadata %s", (_name, change) => {
    expect(ready(GRANT as Grant, metadataWith(change))).toBe(false);
  });

  it.each<[string, (grant: typeof GRANT) => void]>([
    [
      "a native value the revision does not allow",
      (grant) => {
        grant.policy.rules[0] = { ...at(RULES, 0), native_value_per_call: "1" };
      },
    ],
    [
      "a native value cap the revision does not set",
      (grant) => {
        grant.policy.native_value_cap.per_call = "1";
      },
    ],
    [
      "a token cap the revision does not set",
      (grant) => {
        at(grant.policy.token_caps, 0).per_period = "1";
      },
    ],
    [
      "another period",
      (grant) => {
        grant.policy.period = "utc_week";
      },
    ],
    [
      "an init code that calls another factory",
      (grant) => {
        grant.init_code = `${ONE}ea6d13ac${"00".repeat(64)}`;
      },
    ],
  ])("is not ready for a grant with %s", (_name, change) => {
    expect(ready(grantWith(change), METADATA)).toBe(false);
  });
});

describe("isSessionGrantReadyForChain with permission groups", () => {
  const rule = (base: (typeof RULES)[number], group: string, target = base.target) => ({
    ...base,
    group,
    target,
  });
  /** A revision of three groups, `send` holding two rules: what the service's metadata carries. */
  const SEND_BLEND = rule(at(RULES, 0), "send");
  const SEND_ST_BLEND = rule(at(RULES, 0), "send", ST_BLEND);
  const STAKE = rule(at(RULES, 1), "stake");
  const VOTE = rule(at(RULES, 0), "vote", ONE);
  const GROUPED = metadataWith((metadata) => {
    metadata.policy_revision.rules = [SEND_BLEND, SEND_ST_BLEND, STAKE, VOTE];
    Object.assign(metadata.policy_revision, {
      groups: ["send", "stake", "vote"].map((id) => ({ id, title: id, description: id })),
    });
  });
  const holding = (rules: object[], change: (grant: typeof GRANT) => void = () => {}) =>
    grantWith((grant) => {
      grant.policy.rules = structuredClone(rules) as typeof RULES;
      change(grant);
    });

  it.each<[string, object[]]>([
    ["one group of two rules", [SEND_BLEND, SEND_ST_BLEND]],
    ["one group of one rule", [STAKE]],
    ["two of the three groups", [SEND_BLEND, SEND_ST_BLEND, VOTE]],
    ["every group", [SEND_BLEND, SEND_ST_BLEND, STAKE, VOTE]],
  ])("is ready for a grant that holds %s in the revision's order", (_name, rules) => {
    expect(ready(holding(rules), GROUPED)).toBe(true);
  });

  it.each<[string, object[]]>([
    ["splits a group", [SEND_BLEND, STAKE]],
    ["reorders the groups", [STAKE, SEND_BLEND, SEND_ST_BLEND]],
    ["reorders a group's rules", [SEND_ST_BLEND, SEND_BLEND]],
    ["names a group the revision lacks", [STAKE, rule(at(RULES, 0), "trade", ONE)]],
    ["moves a rule to another group", [STAKE, { ...VOTE, group: "stake" }]],
    ["changes a rule of a chosen group", [{ ...STAKE, native_value_per_call: "1" }]],
    ["drops the rules' group", [at(RULES, 1)]],
    ["has no rule", []],
  ])("is not ready for a grant that %s", (_name, rules) => {
    expect(ready(holding(rules), GROUPED)).toBe(false);
  });

  it.each<[string, (grant: typeof GRANT) => void, (metadata: Metadata) => void]>([
    [
      "another revision",
      () => {},
      (metadata) => {
        metadata.policy_revision.revision = 2;
      },
    ],
    [
      "another period",
      (grant) => {
        grant.policy.period = "utc_week";
      },
      () => {},
    ],
    [
      "another paymaster",
      () => {},
      (metadata) => {
        metadata.policy_revision.paymaster = ONE;
      },
    ],
    [
      "another token cap",
      (grant) => {
        at(grant.policy.token_caps, 0).per_call = "1";
      },
      () => {},
    ],
    [
      "another native value cap",
      (grant) => {
        grant.policy.native_value_cap.per_call = "1";
      },
      () => {},
    ],
    [
      "a longer lifetime than the revision allows",
      () => {},
      (metadata) => {
        metadata.policy_revision.max_grant_lifetime_seconds = 3_599;
      },
    ],
    [
      "an unregistered App origin",
      () => {},
      (metadata) => {
        metadata.origins = [];
      },
    ],
    [
      "a manifest without its paymaster",
      () => {},
      (metadata) => {
        metadata.module_manifest.modules = metadata.module_manifest.modules.filter(
          (module) => module.role !== "paymaster",
        );
      },
    ],
  ])("is not ready for a grant of whole groups with %s", (_name, changeGrant, changeMetadata) => {
    expect(ready(holding([STAKE], changeGrant), metadataWith(changeMetadata, GROUPED))).toBe(false);
  });

  it("is not ready for a grant of some of the rules of a revision without groups", () => {
    for (const rules of [[at(RULES, 0)], [at(RULES, 1)]]) {
      expect(ready(holding(rules), METADATA)).toBe(false);
    }
    expect(ready(holding(RULES), METADATA)).toBe(true);
  });
});

describe("readActiveOperationGasCeiling", () => {
  const withCeiling = (max_operation_gas: unknown) => ({
    ...METADATA,
    policy_revision: { ...METADATA.policy_revision, max_operation_gas },
  });

  it("takes the active revision's max_operation_gas", () => {
    expect(readActiveOperationGasCeiling(withCeiling(900_000), APP_ID, 20994)).toBe(900_000n);
  });

  it("keeps 600,000 for a revision that sets no max_operation_gas", () => {
    expect(readActiveOperationGasCeiling(METADATA, APP_ID, 20994)).toBe(600_000n);
  });

  it.each([0, -1, 1.5, "900000", null, Number.MAX_SAFE_INTEGER + 2])(
    "keeps 600,000 for a max_operation_gas of %j",
    (value) => {
      expect(readActiveOperationGasCeiling(withCeiling(value), APP_ID, 20994)).toBe(600_000n);
    },
  );

  it("keeps 600,000 for the metadata of another chain", () => {
    expect(readActiveOperationGasCeiling(withCeiling(900_000), APP_ID, 1)).toBe(600_000n);
  });
});
