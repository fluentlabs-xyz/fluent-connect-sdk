import type { ReactNode } from "react";

import type { FluentPrivyAdapter } from "./privyAdapter";
import {
  SessionKeyAuthContext,
  type SessionKeySettings,
  useSessionKeyAuthState,
} from "./hooks/useSessionKeyAuth";

const refuse = async (): Promise<never> => {
  throw new Error("Direct login is off: the session key opt-in signs in with the wallet.");
};
const noop = () => {};

const SIGNED_OUT = {
  ready: true,
  authenticated: false,
  user: null,
  login: noop,
  logout: async () => {},
  getAccessToken: async () => null,
  unlinkPasskey: refuse,
};
const NO_WALLETS = { ready: true, wallets: [] };
const NO_IDENTITY_TOKEN = { identityToken: null };
const NO_USER = { user: null, refreshUser: async () => null };
const SIGN_MESSAGE = { signMessage: refuse };
const SIGN_TYPED_DATA = { signTypedData: refuse };
const LINK_ACCOUNT = { linkTwitter: noop };
const LINK_PASSKEY = { linkWithPasskey: refuse };
const SIWE = { generateSiweMessage: refuse, loginWithSiwe: refuse };
const MODAL_STATUS = { isOpen: false };
const CREATE_WALLET = { createWallet: refuse };
const EMAIL = { sendCode: refuse, loginWithCode: refuse, state: { status: "initial" } };
const OAUTH = { initOAuth: refuse, state: { status: "initial" } };
const PASSKEY = { loginWithPasskey: refuse, state: { status: "initial" } };

/**
 * The login provider seam with Direct login off, for the session key opt-in: every hook answers
 * as a provider with nobody signed in, and every action refuses. Nothing of the login provider's
 * SDK is mounted or called, so it starts no session, iframe or request of its own.
 *
 * The values carry only the members the widget reads; the cast is safe because nothing under
 * this provider reads another one.
 */
export const sessionAuthAdapter = {
  PrivyProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
  Captcha: () => null,
  usePrivy: () => SIGNED_OUT,
  useWallets: () => NO_WALLETS,
  useIdentityToken: () => NO_IDENTITY_TOKEN,
  useUser: () => NO_USER,
  useSignMessage: () => SIGN_MESSAGE,
  useSignTypedData: () => SIGN_TYPED_DATA,
  useLinkAccount: () => LINK_ACCOUNT,
  useLinkWithPasskey: () => LINK_PASSKEY,
  useLoginWithSiwe: () => SIWE,
  useModalStatus: () => MODAL_STATUS,
  useCreateWallet: () => CREATE_WALLET,
  useLoginWithEmail: () => EMAIL,
  useLoginWithOAuth: () => OAUTH,
  useLoginWithPasskey: () => PASSKEY,
  useLoginWithTelegram: () => ({ login: refuse, state: { status: "initial" } }),
} as unknown as FluentPrivyAdapter;

/** Holds the App's session under the session key opt-in for the widget below it. */
export function SessionKeyAuthProvider({
  settings,
  children,
}: {
  settings: SessionKeySettings;
  children: ReactNode;
}) {
  const auth = useSessionKeyAuthState(settings);
  return <SessionKeyAuthContext.Provider value={auth}>{children}</SessionKeyAuthContext.Provider>;
}
