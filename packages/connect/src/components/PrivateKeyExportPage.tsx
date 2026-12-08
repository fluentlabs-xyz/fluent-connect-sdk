import { Check, ChevronDown, Download, TriangleAlert } from "lucide-react";
import { useState, type MouseEvent } from "react";

import {
  FLUENT_RECOVERY_TOOL_FILE_NAME,
  FLUENT_RECOVERY_TOOL_URL,
  getFluentRecoveryDataFileName,
  type FluentRecoveryData,
} from "../core/recoveryData";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";

const CARD = "flex flex-col gap-2 rounded-xl bg-foreground/5 p-3";
const NOTE = "m-0 text-sm leading-relaxed text-foreground/60";

/** Hands the browser a file to save under `fileName`. */
function saveFile(file: Blob, fileName: string) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  // Revoked late: a browser reads the URL after the click returns.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface PrivateKeyExportPageProps {
  /**
   * The Fluent ID's Recovery data, for its download. Absent where there is none to give (a
   * chain the Recovery tool does not open), and the download is then disabled.
   */
  recoveryData?: FluentRecoveryData;
  /** Runs once the person has acknowledged the warning and pressed Continue. */
  onContinue: () => void;
}

/**
 * The Private key page of the wallet menu: what the Signer's key is and is not, the Recovery
 * data and Recovery tool to save beside it, and the acknowledgement Continue waits for. The key
 * itself is never on this page: Continue hands over to the Signer's provider.
 */
export function PrivateKeyExportPage({ recoveryData, onContinue }: PrivateKeyExportPageProps) {
  const [acknowledged, setAcknowledged] = useState(false);
  const [toolBusy, setToolBusy] = useState(false);
  const [toolError, setToolError] = useState<string | null>(null);

  // Fetched and saved, because `download` on a link to another origin is ignored. Where the
  // fetch is refused (offline, an App's `connect-src`), the tool opens in a tab to save from.
  const downloadRecoveryTool = async (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    if (toolBusy) return;
    setToolError(null);
    setToolBusy(true);
    try {
      const response = await fetch(FLUENT_RECOVERY_TOOL_URL);
      if (!response.ok) throw new Error(`Recovery tool answered ${response.status}`);
      saveFile(await response.blob(), FLUENT_RECOVERY_TOOL_FILE_NAME);
    } catch {
      const tab = globalThis.window?.open(
        FLUENT_RECOVERY_TOOL_URL,
        "_blank",
        "noopener,noreferrer",
      );
      if (!tab) setToolError("Could not download the recovery tool. Try again.");
    } finally {
      setToolBusy(false);
    }
  };

  return (
    <div className="flex w-full flex-col gap-3 text-sm">
      <div className="flex gap-2.5 rounded-xl bg-destructive/10 p-3 text-destructive">
        <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span className="leading-relaxed">
          Anyone with this key can take your funds. Never share it, and never paste it into a
          website you don&apos;t trust.
        </span>
      </div>

      <div className={CARD}>
        <span className="font-medium">Your funds aren&apos;t at this key&apos;s address</span>
        <p className={NOTE}>
          Your funds are held in a smart account, which has its own address. This key controls that
          account, but importing it into MetaMask or another wallet won&apos;t show your balance.
        </p>
        <p className={NOTE}>
          To move your funds, use the recovery tool with this key and your account address.
          You&apos;ll need ETH on the key&apos;s address to pay for gas.
        </p>
      </div>

      <details className="group rounded-xl bg-foreground/5">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 p-3 [&::-webkit-details-marker]:hidden">
          <span className="flex flex-col gap-1">
            <span className="font-medium">Recovery kit (optional)</span>
            <span className={cn(NOTE, "group-open:hidden")}>
              Everything you need to move your funds yourself.
            </span>
          </span>
          <ChevronDown
            className="size-4 shrink-0 text-foreground/60 transition-transform group-open:rotate-180"
            aria-hidden
          />
        </summary>
        <div className="flex flex-col gap-2 px-3 pb-3">
          <p className={NOTE}>
            Save these two files with your private key. Together they let you move your funds
            yourself.
          </p>
          <div>
            <span className="font-medium">Recovery data</span>
            <p className={NOTE}>Your account address and network.</p>
          </div>
          <div>
            <span className="font-medium">Recovery tool</span>
            <p className={NOTE}>A standalone tool that sends your tokens using your key.</p>
          </div>
          <div className="grid grid-cols-2 gap-2 pt-1">
            <Button
              variant="secondary"
              disabled={!recoveryData}
              onClick={() => {
                if (!recoveryData) return;
                saveFile(
                  new Blob([JSON.stringify(recoveryData, null, 2)], { type: "application/json" }),
                  getFluentRecoveryDataFileName(recoveryData),
                );
              }}
            >
              <Download aria-hidden />
              Recovery data
            </Button>
            <Button
              variant="secondary"
              href={FLUENT_RECOVERY_TOOL_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(event) => void downloadRecoveryTool(event)}
            >
              <Download aria-hidden />
              Recovery tool
            </Button>
          </div>
          {toolError ? (
            <p className="m-0 text-xs text-destructive" role="status">
              {toolError}
            </p>
          ) : null}
          <p className="m-0 text-xs leading-relaxed text-foreground/50">
            The recovery data contains public details only. Your private key is never included.
          </p>
        </div>
      </details>

      <button
        type="button"
        aria-pressed={acknowledged}
        className="flex items-center gap-3 rounded-xl border border-foreground/10 p-3 text-left transition-colors hover:bg-foreground/5"
        onClick={() => setAcknowledged((value) => !value)}
      >
        <span
          className={cn(
            "flex size-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors",
            acknowledged
              ? "border-primary bg-primary text-primary-foreground"
              : "border-foreground/30",
          )}
          aria-hidden
        >
          {acknowledged ? <Check className="size-3" strokeWidth={3} /> : null}
        </span>
        I understand and want to see my private key
      </button>

      <Button className="w-full" disabled={!acknowledged} onClick={onContinue}>
        Continue
      </Button>
    </div>
  );
}
