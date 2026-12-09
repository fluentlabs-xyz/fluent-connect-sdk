import { formatUnits } from "viem";

import { connectRecovery, type RecoveryAsset, type RecoverySession } from "./core";
import {
  NETWORKS,
  parseRecoveryData,
  RecoveryError,
  type RecoveryData,
  type RecoveryChainId,
  type RecoveryField,
} from "./profile";

function element<T extends HTMLElement>(id: string) {
  return document.getElementById(id) as T;
}
const input = (id: string) => element<HTMLInputElement>(id);
const button = (id: string) => element<HTMLButtonElement>(id);
const networkChoice = element<HTMLSelectElement>("network");
const chosenChainId = () => Number(networkChoice.value) as RecoveryChainId;
const chosenNetwork = () => NETWORKS[chosenChainId()];
let recovery: RecoveryData | null = null;
let session: RecoverySession | null = null;
let asset: RecoveryAsset | null = null;
let deployed = false;
let busy = false;
let plan: Awaited<ReturnType<RecoverySession["prepareTransfer"]>> | null = null;
const identityPrompt = element("identity").textContent;
const FIELDS: RecoveryField[] = ["data", "rpc", "key", "token", "recipient", "amount"];
/** Where an error with no input of its own goes: under the button that failed. */
type ActionSlot = "setup" | "account" | "transfer";
type ErrorSlot = RecoveryField | ActionSlot;
const ACTION_SLOTS: ActionSlot[] = ["setup", "account", "transfer"];

function showError(slot: ErrorSlot, message: string) {
  element(`${slot}-error`).textContent = message;
  if ((FIELDS as string[]).includes(slot)) {
    const field = input(slot);
    if (message) field.setAttribute("aria-invalid", "true");
    else field.removeAttribute("aria-invalid");
  }
}
function clearErrors() {
  for (const slot of [...FIELDS, ...ACTION_SLOTS]) showError(slot, "");
}

function sync() {
  element<HTMLFieldSetElement>("setup").disabled = busy || !!session;
  element<HTMLFieldSetElement>("transfer").disabled = busy || !session || !deployed;
  element("account").hidden = !session;
  element("review").hidden = !plan;
  button("activate").hidden = deployed;
  ["activate", "refresh", "send", "cancel", "clear"].forEach((id) => {
    button(id).disabled = busy;
  });
  button("max").disabled = busy || !asset;
}
function clearPlan() {
  plan = null;
  sync();
}
/** `slot` takes errors with no input of their own; `unknownSlot`, unexpected ones. */
async function run(action: () => Promise<void>, slot: ErrorSlot, unknownSlot: ErrorSlot = slot) {
  if (busy) return;
  busy = true;
  clearErrors();
  element("status").textContent = "Working…";
  sync();
  try {
    await action();
  } catch (error) {
    // Never display raw RPC/SDK errors or serialize a signer.
    if (error instanceof RecoveryError) showError(error.field ?? slot, error.message);
    else
      showError(
        unknownSlot,
        "The operation could not be completed. Check your RPC connection and transaction status before trying again.",
      );
    plan = null;
  } finally {
    busy = false;
    element("status").textContent = "";
    sync();
  }
}
async function refresh() {
  if (!session || !recovery) return;
  const state = await session.inspect();
  deployed = state.deployed;
  element("balances").textContent =
    `Fluent ID: ${recovery.account}\nETH held by the Fluent ID: ${formatUnits(state.balance, 18)}\nSigner ETH for gas: ${formatUnits(state.ownerBalance, 18)}\nAccount: ${deployed ? "active" : "not deployed yet"}`;
  element("gas-note").textContent =
    `Transactions are signed by the Signer ${recovery.owner}. Gas is paid in ETH from the Signer's address, separately from the funds in your Fluent ID. Top up the Signer on ${chosenNetwork().name} if needed. Account activation also needs the Signer's ETH.`;
  asset = await session.readAsset(input("token").value.trim());
  element("asset").textContent =
    `${formatUnits(asset.balance, asset.decimals)} ${asset.symbol} held by the Fluent ID`;
}
function review(next: NonNullable<typeof plan>) {
  plan = next;
  element("review-text").textContent =
    `${next.summary}\nNetwork: ${chosenNetwork().name}\nMaximum gas cost: ${formatUnits(next.fee, 18)} ETH, paid by the Signer's address.\nFunds stay at the Fluent ID's address until you confirm a transfer.`;
}

function chooseNetwork(chainId: RecoveryChainId) {
  networkChoice.value = String(chainId);
  input("rpc").value = NETWORKS[chainId].rpc;
  showError("rpc", "");
}

networkChoice.addEventListener("change", () => chooseNetwork(chosenChainId()));
input("data").addEventListener("change", () => {
  run(async () => {
    recovery = null;
    element("identity").textContent = "";
    input("key").value = "";
    const file = input("data").files?.[0];
    if (!file || file.size > 16_384)
      throw new RecoveryError("Choose a Recovery data file smaller than 16 KB.");
    recovery = parseRecoveryData(await file.text());
    chooseNetwork(recovery.chainId);
    element("identity").textContent = `Fluent ID: ${recovery.account}\nSigner: ${recovery.owner}`;
  }, "data");
});
button("connect").addEventListener("click", () => {
  run(
    async () => {
      try {
        if (!recovery) throw new RecoveryError("Select your Recovery data first.", "data");
        const candidate = connectRecovery(
          recovery,
          input("rpc").value.trim(),
          input("key").value.trim(),
          chosenChainId(),
        );
        await candidate.inspect();
        session = candidate;
        await refresh();
      } finally {
        input("key").value = "";
      }
    },
    "setup",
    "rpc",
  );
});
button("refresh").addEventListener("click", () => {
  clearPlan();
  run(refresh, "account");
});
button("load-token").addEventListener("click", () => {
  clearPlan();
  run(refresh, "token");
});
FIELDS.forEach((id) => {
  input(id).addEventListener("input", () => showError(id, ""));
});
input("token").addEventListener("input", () => {
  asset = null;
  element("asset").textContent = "";
  clearPlan();
});
["recipient", "amount"].forEach((id) => {
  input(id).addEventListener("input", clearPlan);
});
button("max").addEventListener("click", () => {
  if (asset) input("amount").value = formatUnits(asset.balance, asset.decimals);
  clearPlan();
});
button("activate").addEventListener("click", () => {
  clearPlan();
  run(async () => {
    if (session) review(await session.prepareActivation());
  }, "account");
});
button("prepare").addEventListener("click", () => {
  clearPlan();
  run(async () => {
    if (session)
      review(
        await session.prepareTransfer(
          input("token").value.trim(),
          input("recipient").value.trim(),
          input("amount").value.trim(),
        ),
      );
  }, "transfer");
});
button("cancel").addEventListener("click", clearPlan);
// A failed send hides the review section, so its errors go by the action before it.
button("send").addEventListener("click", () => {
  run(
    async () => {
      if (!plan || !session) return;
      const transaction = plan;
      plan = null;
      // Earlier transactions stay listed: one of them may still be unconfirmed.
      const line = document.createElement("span");
      const show = (state: string, hash: string) => {
        const link = document.createElement("a");
        link.href = `${chosenNetwork().explorer}/tx/${hash}`;
        link.textContent = hash;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        line.replaceChildren(`${state}: `, link, "\n");
      };
      const hash = await transaction.send((signed) => {
        show("Signed", signed);
        element("transaction").append(line);
      });
      show("Submitted", hash);
      show("Confirmed", await session.wait(hash));
      await refresh();
    },
    deployed ? "transfer" : "account",
  );
});
button("clear").addEventListener("click", () => {
  recovery = null;
  session = null;
  asset = null;
  plan = null;
  deployed = false;
  ["data", "rpc", "key", "token", "recipient", "amount"].forEach((id) => {
    input(id).value = "";
  });
  networkChoice.value = "";
  element("identity").textContent = identityPrompt;
  ["balances", "asset", "transaction"].forEach((id) => {
    element(id).textContent = "";
  });
  clearErrors();
  sync();
});
Object.entries(NETWORKS).forEach(([chainId, { name }]) => {
  networkChoice.add(new Option(name, chainId));
});
// Nothing is chosen until Recovery data is loaded.
networkChoice.value = "";
element("back").hidden = window.location.protocol === "file:";
sync();
