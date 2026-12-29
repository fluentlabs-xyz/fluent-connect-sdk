import "@fluent.xyz/connect/styles.css";
import { FluentWidget, type FluentWidgetConfig, useFluentWidget } from "@fluent.xyz/connect";

const config: FluentWidgetConfig = {
  appId: "app_fedcba9876543210fedcba9876543210",
  privyClientId: "client-WY6TBjkNm49yhyWAPjW4cj7z8NyqpvFvdiDrgxAtC7ht1",
  network: "testnet",
};

function Account() {
  const { status, widget } = useFluentWidget();
  if (status !== "connected") return <p>Connect to continue.</p>;
  return <p>Your account: {widget.account.address}</p>;
}

export function App() {
  return <FluentWidget config={config} mode="page" renderPage={() => <Account />} />;
}
