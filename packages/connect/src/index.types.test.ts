// @vitest-environment node
/**
 * The shape of the types `@fluent.xyz/connect` keeps in its public API.
 *
 * Each case reads a type the way a builder's compiler sees it on `src/index.ts`, through the
 * census `test/apiCensus.ts` builds with the TypeScript checker: the members a type has, the
 * annotation each is written with, the literals of a union. Nothing is faked.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { apiCensus, type CensusMember, type CensusRow } from "../test/apiCensus";

let rows: CensusRow[] = [];

// Building the program over the package takes several seconds, more under load.
beforeAll(() => {
  rows = apiCensus();
}, 180_000);

function row(name: string): CensusRow {
  const found = rows.find((candidate) => candidate.name === name);
  expect(found, `${name} is exported`).toBeDefined();
  return found as CensusRow;
}

/** The direct members of an exported type, by name. */
function membersOf(name: string): Map<string, CensusMember> {
  const owner = row(name);
  return new Map(
    owner.members
      .filter((member) => member.path.split(".").length === 2)
      .map((member) => [member.name, member]),
  );
}

function memberAt(memberPath: string): CensusMember | undefined {
  const owner = row(memberPath.split(".")[0] ?? "");
  return owner.members.find((member) => member.path === memberPath);
}

describe("FluentBatchApi", () => {
  it("is FluentSignApi & {…}, with no permission API in its declaration, members or reach", () => {
    const api = row("FluentBatchApi");
    expect(api.declaration.text).toMatch(/FluentBatchApi\s*=\s*FluentSignApi\s*&/);
    expect(api.declaration.text).not.toContain("FluentPermission");
    const members = membersOf("FluentBatchApi");
    expect(members.has("createPermissionSession")).toBe(false);
    expect(members.has("policies")).toBe(false);
    const permissionRefs = api.closure.filter((ref) => /Permission/.test(ref.name));
    expect(permissionRefs.map((ref) => ref.name)).toEqual([]);
  });
});

describe("FluentBatchOperation.execute", () => {
  it("takes one optional FluentBatchOperationExecuteOptions argument and no executor", () => {
    const execute = membersOf("FluentBatchOperation").get("execute");
    expect(execute?.parameters).toEqual([
      { name: expect.any(String), optional: true, typeText: "FluentBatchOperationExecuteOptions" },
    ]);
  });
});

describe("FluentWidgetProps", () => {
  it("has debugLogging and no showDebugPayload", () => {
    const props = membersOf("FluentWidgetProps");
    expect(props.has("debugLogging")).toBe(true);
    expect(props.has("showDebugPayload")).toBe(false);
  });
});

describe("FluentWidgetRenderContext", () => {
  it("has status and the widget API, and neither connecting nor connectedAddress", () => {
    const context = membersOf("FluentWidgetRenderContext");
    expect(context.get("status")?.typeText).toBe("FluentWidgetStatus");
    expect(context.get("widget")?.typeText).toBe("FluentBatchApi");
    expect(membersOf("FluentWidgetAccount").has("address")).toBe(true);
    expect(context.has("connecting")).toBe(false);
    expect(context.has("connectedAddress")).toBe(false);
  });
});

describe("FluentWidgetAccount", () => {
  it("has address and no signerAddress", () => {
    const account = membersOf("FluentWidgetAccount");
    expect(account.has("address")).toBe(true);
    expect(account.has("signerAddress")).toBe(false);
  });
});

describe("FluentBatchCallInput", () => {
  it("has method and no functionName", () => {
    const call = membersOf("FluentBatchCallInput");
    expect(call.has("method")).toBe(true);
    expect(call.has("functionName")).toBe(false);
  });
});

describe("AccountAvatarProps", () => {
  it("has userAvatarUrl and no userLogoUrl, and names no Privy in its declaration", () => {
    const props = membersOf("AccountAvatarProps");
    expect(props.has("userAvatarUrl")).toBe(true);
    expect(props.has("userLogoUrl")).toBe(false);
    expect(row("AccountAvatarProps").declaration.text).not.toMatch(/privy/i);
  });
});

describe("FluentTokenDefinition", () => {
  it("describes a token without the two capabilities the widget strips from host tokens", () => {
    const token = membersOf("FluentTokenDefinition");
    for (const field of ["chainId", "address", "name", "symbol", "decimals"]) {
      expect(token.has(field), field).toBe(true);
    }
    expect(token.has("gasPriority")).toBe(false);
    expect(token.has("native")).toBe(false);
  });
});

describe("FluentChainDefinition", () => {
  it("is a declared object type, not inferred from a schema", () => {
    const chain = row("FluentChainDefinition");
    expect(chain.declaration.text).not.toContain("z.infer");
    expect(chain.declaration.text).not.toContain("typeof");
    expect(membersOf("FluentChainDefinition").has("chainId")).toBe(true);
  });
});

describe("FluentWidgetConfig.assets", () => {
  it("is Partial<FluentWidgetAssets>, a declared type", () => {
    expect(membersOf("FluentWidgetConfig").get("assets")?.typeText).toBe(
      "Partial<FluentWidgetAssets>",
    );
    expect(row("FluentWidgetConfig").declaration.text).not.toContain("typeof");
    expect(row("FluentWidgetAssets").declaration.text).not.toContain("typeof");
  });
});

describe("FluentSigningMode", () => {
  it(
    'is "prompt" | "silent", and FluentBatchOperationExecuteOptions.confirmation ' + "takes it",
    () => {
      expect(row("FluentSigningMode").literals).toEqual(["prompt", "silent"]);
      expect(membersOf("FluentBatchOperationExecuteOptions").get("confirmation")?.typeText).toBe(
        "FluentSigningMode",
      );
    },
  );
});

describe("the widget object", () => {
  it("has signingMode of type FluentSigningMode and no confirmationMode", () => {
    const widget = membersOf("FluentBatchApi");
    expect(widget.get("signingMode")?.typeText).toBe("FluentSigningMode");
    expect(widget.has("confirmationMode")).toBe(false);
  });

  it("has an experimental requestConsent that takes nothing and resolves with nothing", () => {
    const requestConsent = membersOf("FluentBatchApi").get("requestConsent");
    expect(requestConsent?.typeText).toBe("() => Promise<void>");
    expect(requestConsent?.text).toContain("@experimental");
  });
});

describe("FluentBatchOperationExecuteOptions.signal", () => {
  it("is an optional experimental AbortSignal", () => {
    const signal = membersOf("FluentBatchOperationExecuteOptions").get("signal");
    expect(signal?.typeText).toBe("AbortSignal");
    expect(signal?.text).toContain("@experimental");
  });
});

describe("FluentGasPayment.sponsorship's TSDoc", () => {
  it("names only fields FluentExecuteResult has", () => {
    const tsdoc = membersOf("FluentGasPayment").get("sponsorship")?.tsdoc ?? "";
    expect(tsdoc).not.toBe("");
    expect(tsdoc).not.toContain("sponsorshipReason");
    const resultFields = membersOf("FluentExecuteResult");
    // A field a result is said to report is written `field: value` or `result.field`.
    const claimed = [
      ...[...tsdoc.matchAll(/`(\w+):/g)].map((match) => match[1] ?? ""),
      ...[...tsdoc.matchAll(/\bresult\.(\w+)/g)].map((match) => match[1] ?? ""),
    ];
    expect(claimed.filter((field) => !resultFields.has(field))).toEqual([]);
  });
});

describe("FluentWidgetSession", () => {
  it("is { account: { address: Address; type: FluentAccountType }; issuedAt: number }", () => {
    const session = row("FluentWidgetSession");
    expect(session.members.map((member) => member.path).sort()).toEqual([
      "FluentWidgetSession.account",
      "FluentWidgetSession.account.address",
      "FluentWidgetSession.account.type",
      "FluentWidgetSession.issuedAt",
    ]);
    expect(memberAt("FluentWidgetSession.account.address")?.typeText).toBe("Address");
    expect(memberAt("FluentWidgetSession.account.type")?.typeText).toBe("FluentAccountType");
    expect(memberAt("FluentWidgetSession.issuedAt")?.typeText).toBe("number");
    expect(session.members.every((member) => !member.optional)).toBe(true);
  });

  it("documents issuedAt as the local time the widget built the snapshot", () => {
    const tsdoc = memberAt("FluentWidgetSession.issuedAt")?.tsdoc ?? "";
    expect(tsdoc).toMatch(/local/i);
    expect(tsdoc).toMatch(/snapshot/i);
  });
});

describe("the widget's stored session", () => {
  it(
    "is a type no export names: no exported type carries a field only the stored " + "session has",
    () => {
      const storedOnly = new Set(["idToken", "authorizationSession", "sessionPrivateKey"]);
      const carrying = rows.flatMap((candidate) =>
        candidate.members
          .filter((member) => storedOnly.has(member.name))
          .map((member) => member.path),
      );
      expect(carrying).toEqual([]);
    },
  );
});

describe("FluentWidgetConfig", () => {
  it("has no scopes", () => {
    expect(membersOf("FluentWidgetConfig").has("scopes")).toBe(false);
  });
});

describe("FluentWidgetConfig with the session key opt-in", () => {
  it("lets a config with sessionKeys leave privyClientId out, whose TSDoc names the opt-in", () => {
    const privyClientId = membersOf("FluentWidgetConfig").get("privyClientId");
    expect(privyClientId?.optional).toBe(true);
    expect(privyClientId?.typeText).toBe("string");
    expect(privyClientId?.tags).toContain("experimental");
    expect(privyClientId?.tsdoc).toContain("sessionKeys");
  });

  it("has sessionKeys, redirectUri and walletLoginUrl as optional @experimental members", () => {
    const members = membersOf("FluentWidgetConfig");
    const shapes = ["sessionKeys", "redirectUri", "walletLoginUrl"].map((name) => {
      const member = members.get(name);
      return {
        name,
        optional: member?.optional,
        typeText: member?.typeText,
        experimental: member?.tags.includes("experimental"),
      };
    });
    expect(shapes).toEqual([
      { name: "sessionKeys", optional: true, typeText: "boolean", experimental: true },
      { name: "redirectUri", optional: true, typeText: "string", experimental: true },
      { name: "walletLoginUrl", optional: true, typeText: "string", experimental: true },
    ]);
  });

  it("adds consent_required and unsupported_host to FluentAuthErrorCode", () => {
    expect(row("FluentAuthErrorCode").literals).toEqual(
      expect.arrayContaining(["consent_required", "unsupported_host"]),
    );
  });
});

describe("FluentAuthErrorCode", () => {
  it("names the six SDK codes and none of the Privy or nonce codes", () => {
    const codes = row("FluentAuthErrorCode").literals;
    expect(codes).toEqual(
      expect.arrayContaining([
        "invalid_login_credential",
        "login_credential_missing",
        "no_signer",
        "challenge_unknown",
        "challenge_used",
        "challenge_expired",
      ]),
    );
    const old = [
      "invalid_privy_token",
      "privy_token_missing",
      "no_embedded_wallet",
      "nonce_unknown",
      "nonce_used",
      "nonce_expired",
    ];
    expect(codes.filter((code) => old.includes(code))).toEqual([]);
  });
});

describe("FluentWidgetConfigErrorCode", () => {
  it(
    "includes missing_option, invalid_option and removed_option beside the source and " +
      "chain-check codes",
    () => {
      expect(row("FluentWidgetConfigErrorCode").literals).toEqual(
        expect.arrayContaining([
          "invalid_fee_source",
          "invalid_receipt_source",
          "invalid_chain_check_before_sign",
          "missing_option",
          "invalid_option",
          "removed_option",
        ]),
      );
    },
  );
});
