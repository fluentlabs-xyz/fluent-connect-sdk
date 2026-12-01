import type { Decorator } from "@storybook/react-vite";
import {
  type FluentPrivyAdapter,
  FluentPrivyProvider,
} from "@fluent.xyz/connect/internal/widget/privyAdapter";
import { createContext, type ReactNode, useContext } from "react";

/*
 * A stand-in for `@privy-io/react-auth` 2.25.0, the widget's login SDK, served through the
 * widget's own seam: `FluentPrivyProvider` with an `adapter`. It reaches no Privy host and signs
 * nothing in. Its hooks answer with the session the story declares, as Privy's do once its
 * session has loaded: `usePrivy` reports `ready`, `authenticated` and the `user`, `useWallets`
 * no wallet (the Signer is read from the user's linked accounts), `useModalStatus` no security
 * prompt open. Every login, link, signing or wallet action rejects, so a press that would reach
 * Privy shows the dialog's error instead.
 */

/** The Privy session a story renders under. */
export type PrivySession = {
  /** Privy has loaded; until then the dialog's methods are disabled. */
  ready: boolean;
  /** A Privy user is signed in. */
  authenticated: boolean;
  /** The signed-in user's Privy id. */
  userId?: string;
  /** The signed-in user already has a Signer, Privy's embedded Ethereum wallet. */
  hasSigner?: boolean;
};

const refused = async (): Promise<never> => {
  throw new Error("The Storybook does not sign in.");
};

const SIGNED_OUT: PrivySession = { ready: true, authenticated: false };

const SessionContext = createContext<PrivySession>(SIGNED_OUT);

/** The Privy user of the story's session, or `null` while none is signed in. */
function useStubUser() {
  const session = useContext(SessionContext);
  if (!session.authenticated || !session.userId) return null;
  const signer = { type: "wallet", walletClientType: "privy", chainType: "ethereum" };
  return { id: session.userId, linkedAccounts: session.hasSigner ? [signer] : [] };
}

/**
 * The Privy SDK `FluentPrivyProvider` takes, one for every story: its hooks read the story's
 * session from context, so its `PrivyProvider` never changes and never remounts the story.
 */
const ADAPTER = {
  PrivyProvider: ({ children }: { children?: ReactNode }) => children,
  Captcha: () => null,
  usePrivy: () => {
    const session = useContext(SessionContext);
    return {
      ready: session.ready,
      authenticated: session.authenticated,
      user: useStubUser(),
      login: refused,
      logout: refused,
      getAccessToken: async () => null,
    };
  },
  useWallets: () => ({ ready: useContext(SessionContext).ready, wallets: [] }),
  useModalStatus: () => ({ isOpen: false }),
  useUser: () => ({ user: useStubUser(), refreshUser: refused }),
  useIdentityToken: () => ({ identityToken: null }),
  useCreateWallet: () => ({ createWallet: refused }),
  useLoginWithEmail: () => ({
    sendCode: refused,
    loginWithCode: refused,
    state: { status: "initial" },
  }),
  useLoginWithOAuth: () => ({ initOAuth: refused, loading: false, state: { status: "initial" } }),
  useLoginWithPasskey: () => ({ loginWithPasskey: refused, state: { status: "initial" } }),
  useLinkWithPasskey: () => ({ linkWithPasskey: refused, state: { status: "initial" } }),
  useLinkAccount: () => ({ linkTwitter: refused, linkGoogle: refused, linkPasskey: refused }),
  useLoginWithSiwe: () => ({ generateSiweMessage: refused, loginWithSiwe: refused }),
  useSignMessage: () => ({ signMessage: refused }),
  useSignTypedData: () => ({ signTypedData: refused }),
  // The stub implements the members the widget calls, not Privy's whole return types.
} as unknown as FluentPrivyAdapter;

/**
 * Renders the story under the Privy session in `parameters.privy`, signed out and loaded when
 * the story declares none.
 */
export const withPrivyStub: Decorator = (Story, { parameters }) => (
  <SessionContext.Provider value={(parameters.privy ?? SIGNED_OUT) as PrivySession}>
    <FluentPrivyProvider
      adapter={ADAPTER}
      // The public App id `apps/widget-preview` commits; the stub provider ignores it.
      appId="app_8908941315934a06b738c6804ce26132"
    >
      <Story />
    </FluentPrivyProvider>
  </SessionContext.Provider>
);
