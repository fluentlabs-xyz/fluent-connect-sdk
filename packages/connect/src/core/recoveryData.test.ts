import { getValidatorAddress } from "@zerodev/ecdsa-validator";
import { getEntryPoint, KERNEL_V3_3, KernelVersionToAddressesMap } from "@zerodev/sdk/constants";
import { describe, expect, it } from "vitest";

import { PROFILE } from "../recovery/profile";
import { createFluentRecoveryData, getFluentRecoveryDataFileName } from "./recoveryData";

const FLUENT_ID = "0x092AE7564C6611a114C20C6df766B5B35A52334A";
const SIGNER = "0x1111111111111111111111111111111111111111";

describe("the Recovery tool's account profile", () => {
  it("names the Kernel, EntryPoint and validator the widget builds a Fluent ID with", () => {
    const entryPoint = getEntryPoint("0.7");
    const kernel = KernelVersionToAddressesMap[KERNEL_V3_3];

    expect(PROFILE).toEqual({
      kernelVersion: KERNEL_V3_3,
      entryPoint: entryPoint.address,
      implementation: kernel.accountImplementationAddress,
      factory: kernel.factoryAddress,
      validator: getValidatorAddress(entryPoint, KERNEL_V3_3),
      initCodeHash: kernel.initCodeHash,
      index: "0",
    });
  });
});

describe("createFluentRecoveryData", () => {
  it.each([20994, 25363])("names the Fluent ID, its Signer and chain %i", (chainId) => {
    const data = createFluentRecoveryData({
      chainId,
      fluentIdAddress: FLUENT_ID.toLowerCase(),
      signerAddress: SIGNER,
    });

    expect(data).toEqual({
      format: "fluent-aa-recovery",
      version: 1,
      chainId,
      account: FLUENT_ID,
      owner: SIGNER,
      kernelVersion: PROFILE.kernelVersion,
      entryPoint: PROFILE.entryPoint,
      implementation: PROFILE.implementation,
      factory: PROFILE.factory,
      validator: PROFILE.validator,
      index: PROFILE.index,
    });
  });

  it("is saved under the Fluent ID's address", () => {
    const data = createFluentRecoveryData({
      chainId: 20994,
      fluentIdAddress: FLUENT_ID,
      signerAddress: SIGNER,
    });

    expect(data && getFluentRecoveryDataFileName(data)).toBe(`fluent-aa-${FLUENT_ID}.json`);
  });

  it.each([
    ["a chain the Recovery tool does not open", { chainId: 1 }],
    ["no Fluent ID address", { fluentIdAddress: undefined }],
    ["no Signer address", { signerAddress: undefined }],
    ["a Fluent ID address that is not one", { fluentIdAddress: "0x1234" }],
    ["a Signer that is the Fluent ID itself", { signerAddress: FLUENT_ID.toLowerCase() }],
  ])("returns nothing for %s", (_, override) => {
    expect(
      createFluentRecoveryData({
        chainId: 20994,
        fluentIdAddress: FLUENT_ID,
        signerAddress: SIGNER,
        ...override,
      }),
    ).toBeUndefined();
  });
});
