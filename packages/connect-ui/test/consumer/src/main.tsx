/**
 * An external App of `@fluent.xyz/connect-ui`: it renders every root export from the installed
 * tarball with its own state standing in for a wallet controller, and records each callback in
 * `window.__fluentLog` for the browser test. It imports the package, React and nothing else.
 */
import * as FluentUi from "@fluent.xyz/connect-ui";
import {
  FluentButton,
  FluentConnectView,
  FluentField,
  FluentLabel,
  FluentReviewDialog,
  FluentSpinner,
  FluentUiProvider,
} from "@fluent.xyz/connect-ui";
import "@fluent.xyz/connect-ui/styles.css";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import { probes } from "./assertions";

window.__fluentLog = [];
window.__fluentExports = Object.keys(FluentUi).sort();
window.__fluentProbe = probes;

function log(name: string, detail?: unknown) {
  window.__fluentLog.push(detail === undefined ? { name } : { name, detail });
}

const ACCOUNT = "0x1234567890abcdef1234567890abcdef12345678";

function Primitives() {
  const [email, setEmail] = useState("");
  const [showError, setShowError] = useState(false);
  const continueRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    log("button:ref", continueRef.current instanceof HTMLButtonElement);
  }, []);

  return (
    <section aria-label="Primitives">
      <FluentField
        label="Recovery email"
        type="email"
        autoComplete="email"
        value={email}
        onChange={(event) => {
          setEmail(event.target.value);
          log("field:change", event.target.value);
        }}
        error={showError ? "Enter a valid email" : undefined}
      />
      <FluentButton type="button" variant="outline" onClick={() => setShowError((on) => !on)}>
        Toggle field error
      </FluentButton>
      <FluentLabel htmlFor="plain-input">Plain label</FluentLabel>
      <input id="plain-input" />
      <FluentSpinner />
      <FluentButton
        ref={continueRef}
        type="button"
        data-testid="continue"
        onClick={() => log("button:click")}
      >
        Continue
      </FluentButton>
      <FluentButton type="button" disabled aria-busy="true" onClick={() => log("loading:click")}>
        <FluentSpinner aria-hidden="true" />
        Sending
      </FluentButton>
    </section>
  );
}

function Connect() {
  const [email, setEmail] = useState("");
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  return (
    <section aria-label="Connect">
      <FluentConnectView
        methods={[
          { id: "google", label: "Continue with Google" },
          { id: "x", label: "Continue with X" },
          { id: "passkey", label: "Continue with passkey", disabled: true },
        ]}
        onSelectMethod={(id) => log("connect:select", id)}
        email={email}
        onEmailChange={(value) => {
          setEmail(value);
          log("connect:email", value);
        }}
        onEmailSubmit={() => log("connect:submit", email)}
        pending={pending}
        status={pending ? "Waiting for Google" : "Choose how to continue"}
        error={failed ? "Login failed. Try again." : undefined}
      >
        <FluentButton type="button" variant="secondary" onClick={() => log("connect:child")}>
          Connect with other wallets
        </FluentButton>
      </FluentConnectView>
      <FluentButton type="button" variant="outline" onClick={() => setPending((on) => !on)}>
        Toggle pending
      </FluentButton>
      <FluentButton type="button" variant="outline" onClick={() => setFailed((on) => !on)}>
        Toggle error
      </FluentButton>
    </section>
  );
}

type ReviewKind = "consent" | "disabled" | "default";

function Review() {
  const [kind, setKind] = useState<ReviewKind | null>(null);
  const close = () => {
    log("review:cancel");
    setKind(null);
  };

  return (
    <section aria-label="Review">
      <FluentButton type="button" onClick={() => setKind("consent")}>
        Open review
      </FluentButton>
      <FluentButton type="button" onClick={() => setKind("disabled")}>
        Open review with confirm disabled
      </FluentButton>
      <FluentButton type="button" onClick={() => setKind("default")}>
        Open default review
      </FluentButton>
      {kind === null ? null : (
        <FluentReviewDialog
          eyebrow={kind === "default" ? "Signature" : "Session key"}
          title={kind === "default" ? "Sign this message" : "Allow this app"}
          account={ACCOUNT}
          footnote="You can revoke it in settings."
          confirmLabel={kind === "default" ? undefined : "Allow"}
          confirmDisabled={kind === "disabled"}
          onCancel={close}
          onConfirm={(event) =>
            log("review:confirm", {
              trusted: event.nativeEvent.isTrusted,
              type: event.type,
              tag: event.currentTarget.tagName,
            })
          }
        >
          <p>Review body: two calls to the vault</p>
        </FluentReviewDialog>
      )}
    </section>
  );
}

function App() {
  const [provider, setProvider] = useState(true);

  useEffect(() => {
    window.__fluentSetProvider = setProvider;
    window.__fluentReady = true;
  }, []);

  return (
    <>
      <div data-testid="unscoped" className="h-10">
        Unscoped text
      </div>
      <button type="button" onClick={() => log("outside:click")}>
        Outside action
      </button>
      <button type="button" onClick={() => setProvider((on) => !on)}>
        Toggle provider
      </button>
      {provider ? (
        <FluentUiProvider>
          <Primitives />
          <Connect />
          <Review />
        </FluentUiProvider>
      ) : null}
    </>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
