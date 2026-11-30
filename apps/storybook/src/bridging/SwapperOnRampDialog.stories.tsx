import type { Meta, StoryObj } from "@storybook/react-vite";
import { type ComponentProps, useEffect, useState } from "react";
import { SwapperOnRampDialog } from "@fluent.xyz/connect/internal/components/SwapperOnRampDialog";
import { Button } from "@fluent.xyz/connect/internal/ui/button";

import { FLUENT_ID, token } from "../fixtures";
import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

type SwapperConfig = NonNullable<ComponentProps<typeof SwapperOnRampDialog>["config"]>;

/**
 * The on-ramp for USDnr to the Fluent ID. `iframeUrl`, which `SwapperIframe` reads beside the
 * config, points the frame at a blank page instead of Swapper Finance: the story shows the
 * widget's dialog around the on-ramp, and the on-ramp itself is Swapper's.
 */
const config: SwapperConfig & { iframeUrl: string } = {
  integratorId: "storybook",
  dstChainId: "20994",
  dstTokenAddr: token("USDnr").address ?? "",
  depositWalletAddress: FLUENT_ID,
  iframeUrl: "about:blank",
};

/** The wallet menu's on-ramp button and the dialog it opens; the dialog's close closes it. */
function ExampleOnRamp({ open = true }: { open?: boolean }) {
  const [shown, setShown] = useState(open);
  useEffect(() => setShown(open), [open]);
  return (
    <>
      <Button onClick={() => setShown(true)}>Get USDnr</Button>
      <SwapperOnRampDialog config={shown ? config : null} onClose={() => setShown(false)} />
    </>
  );
}

const states = {
  Closed: () => <ExampleOnRamp open={false} />,
  Open: () => <ExampleOnRamp />,
};

const meta: Meta = { title: "Bridging/SwapperOnRampDialog", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "SwapperOnRampDialog",
  tags: ["autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof ExampleOnRamp> = {
  name: "Playground",
  tags: ["autodocs"],
  // Closed at first: the open dialog is modal and would hide the page's props table from it.
  args: { open: false },
  render: (args) => <ExampleOnRamp {...args} />,
};
export const ClosedDesktop: Story = { name: "Closed · Desktop", ...DESKTOP, render: states.Closed };
export const ClosedMobile: Story = { name: "Closed · Mobile", ...MOBILE, render: states.Closed };
export const OpenDesktop: Story = { name: "Open · Desktop", ...DESKTOP, render: states.Open };
export const OpenMobile: Story = { name: "Open · Mobile", ...MOBILE, render: states.Open };
