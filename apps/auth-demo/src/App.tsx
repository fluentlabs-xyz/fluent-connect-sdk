import { FluentWidget } from "@fluent.xyz/connect";

import { AuthPanel } from "./components/AuthPanel";
import { Stage2aPanel } from "./components/Stage2aPanel";
import { FLUENT_WIDGET_CONFIG } from "./consts";

export default function App() {
  return (
    <main className="page-shell">
      <FluentWidget
        config={FLUENT_WIDGET_CONFIG}
        mode="page"
        renderPage={(ctx) => (
          <>
            <AuthPanel ctx={ctx} />
            <Stage2aPanel ctx={ctx} />
          </>
        )}
      />
    </main>
  );
}
