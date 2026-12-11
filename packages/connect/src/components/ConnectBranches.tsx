import { FluentConnectView } from "@fluent.xyz/connect-ui";

/**
 * Returns the dialog's lead line, under the brand lockup: what the Fluent methods do (log in,
 * or sign up) and for which App, by its `appName`, or "this app" without one.
 */
export function connectDescription(appName?: string) {
  return `Log in or sign up to ${appName?.trim() || "this app"}`;
}

const termsOfUseUrl = "https://cdn.fluent.xyz/docs/fluent-connect-sdk-terms-of-use.pdf";
const privacyPolicyUrl = "https://cdn.fluent.xyz/docs/fluent-connect-sdk-privacy-policy.pdf";

/*
 * The colour and underline are `!` because an App's own `a` rule is unlayered and so beats
 * any utility in this package's layers, whatever its specificity. See `ui/button.tsx`. The
 * colour comes from `--link` / `--link-hover` (`theme.css`), so an App restyles these links
 * through the theme rather than through `a`.
 */
function ConsentLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="whitespace-nowrap text-(--link)! underline! underline-offset-2 hover:text-(--link-hover)!"
    >
      {children}
    </a>
  );
}

/**
 * The benefits line shared by the Fluent methods and the quieter consent line under it, drawn at
 * the foot of the connect view's panel.
 */
export function FluentBranchFooter() {
  return (
    <div className="flex flex-col gap-0.5 pt-0.5 text-center text-[11px] leading-4">
      <p className="text-white/60">Gasless transactions and faster signing.</p>
      <p className="-mx-5 text-balance text-[10px] text-white/40">
        By continuing, you agree to our <ConsentLink href={termsOfUseUrl}>Terms of Use</ConsentLink>{" "}
        and <ConsentLink href={privacyPolicyUrl}>Privacy Policy</ConsentLink>.
      </p>
    </div>
  );
}

/**
 * The Fluent methods' panel on its own, as the connect dialog draws it: the Presentation
 * package's connect view in the widget's appearance, without its brand header, holding the
 * methods it is given over the benefits and consent lines. `wallet` sits off the panel, past the
 * view's divider.
 */
export function FluentBranch({
  children,
  wallet,
}: {
  children: React.ReactNode;
  wallet?: React.ReactNode;
}) {
  return (
    <FluentConnectView
      appearance="widget"
      title={null}
      methods={[]}
      onSelectMethod={() => undefined}
      panelContent={children}
      panelFooter={<FluentBranchFooter />}
    >
      {wallet}
    </FluentConnectView>
  );
}

/** The classes of the wallet row: `Button`'s secondary variant, one step quieter. */
export const walletRowClassName =
  "bg-transparent text-white/85 ring-1 ring-inset ring-white/10 hover:bg-white/5 hover:text-white";

export function WalletBranchNote() {
  return (
    <p className="text-center text-[11px] leading-4 text-white/45">
      Manual signing required. Gas fees may apply.
    </p>
  );
}
