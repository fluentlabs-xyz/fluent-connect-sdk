"use client";

import "@fluent.xyz/connect/styles.css";
import { FluentWidget, type FluentWidgetConfig, useFluentWidget } from "@fluent.xyz/connect";
import { useEffect, useState } from "react";

function Account() {
  const { status, widget } = useFluentWidget();
  if (status !== "connected") return <p>Connect to continue.</p>;
  return <p>Your account: {widget.account.address}</p>;
}

export function FluentLogin() {
  const [config, setConfig] = useState<FluentWidgetConfig | null>(null);
  useEffect(() => {
    setConfig({
      appId: "app_0123456789abcdef0123456789abcdef",
      network: "testnet",
      sessionKeys: true,
      redirectUri: `${window.location.origin}/`,
      walletLoginUrl: "https://fluent-connect-wallet.vercel.app/login",
    });
  }, []);
  if (!config) return null;
  return <FluentWidget config={config} mode="page" renderPage={() => <Account />} />;
}
