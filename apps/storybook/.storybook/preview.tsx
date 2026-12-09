import "@fluent.xyz/connect/styles.css";

import type { Preview } from "@storybook/react-vite";
import {
  FluentPortalContainerProvider,
  WIDGET_STYLE_SCOPE,
} from "@fluent.xyz/connect/internal/portalContainer";
import { FluentWidgetNetworkProvider } from "@fluent.xyz/connect/internal/widgetNetworkContext";

/** The two widths every state is shown at: a desktop window and a phone. */
const VIEWPORTS = {
  desktop: { name: "Desktop", styles: { width: "1280px", height: "800px" } },
  mobile: { name: "Mobile", styles: { width: "390px", height: "844px" } },
};

/**
 * The width a gallery and the clickable account show their frames at, chosen in the toolbar:
 * `desktop`, `mobile` or `both`. `src/states.tsx` reads it; a value it does not know shows Desktop.
 */
const PRESENTATION = {
  description: "The width the galleries and the clickable account show",
  toolbar: {
    title: "Presentation",
    items: [
      { value: "desktop", title: "Desktop" },
      { value: "mobile", title: "Mobile" },
      { value: "both", title: "Both" },
    ],
    dynamicTitle: true,
  },
};

/**
 * The project annotations: each story renders inside the widget's style scope, Network context
 * and portal root, as it does inside `<FluentWidget>`, with no login and no service. In the story
 * view mode it fills the viewport; rendered inline on a docs page it is only as tall as its content.
 */
const preview: Preview = {
  decorators: [
    (Story, { viewMode }) => (
      <FluentWidgetNetworkProvider network="testnet">
        <FluentPortalContainerProvider>
          <div className={WIDGET_STYLE_SCOPE}>
            <div className={`bg-background p-6 ${viewMode === "story" ? "min-h-screen" : ""}`}>
              <Story />
            </div>
          </div>
        </FluentPortalContainerProvider>
      </FluentWidgetNetworkProvider>
    ),
  ],
  globalTypes: { presentation: PRESENTATION },
  initialGlobals: { presentation: "desktop" },
  parameters: {
    layout: "fullscreen",
    // The sidebar opens on the whole product: the clickable account, then every component.
    options: { storySort: { order: ["Catalog", ["Clickable UI", "Component map", "*"]] } },
    viewport: { options: VIEWPORTS },
    // An axe-core violation fails the story's browser test, not only shows in the panel.
    a11y: { test: "error" },
  },
};

export default preview;
