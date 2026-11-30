import "@fluent.xyz/connect/styles.css";

import type { Preview } from "@storybook/react-vite";
import {
  FluentPortalContainerProvider,
  WIDGET_STYLE_SCOPE,
} from "@fluent.xyz/connect/internal/portalContainer";
import { FluentWidgetNetworkProvider } from "@fluent.xyz/connect/internal/widgetNetworkContext";

import { ComponentPage } from "../src/ComponentPage";

/** The two widths every state is shown at: a desktop window and a phone. */
const VIEWPORTS = {
  desktop: { name: "Desktop", styles: { width: "1280px", height: "800px" } },
  mobile: { name: "Mobile", styles: { width: "390px", height: "844px" } },
};

/**
 * The project annotations: each story renders inside the widget's style scope, Network context
 * and portal root, as it does inside `<FluentWidget>`, with no login and no service.
 */
const preview: Preview = {
  decorators: [
    (Story) => (
      <FluentWidgetNetworkProvider network="testnet">
        <FluentPortalContainerProvider>
          <div className={WIDGET_STYLE_SCOPE}>
            <div className="min-h-screen bg-background p-6">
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
    // Each component's one sidebar entry opens this page instead of the default Docs page.
    docs: { page: ComponentPage },
  },
};

export default preview;
