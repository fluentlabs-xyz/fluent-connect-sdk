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
  parameters: {
    layout: "fullscreen",
    viewport: { options: VIEWPORTS },
    // An axe-core violation fails the story's browser test, not only shows in the panel.
    a11y: { test: "error" },
  },
};

export default preview;
