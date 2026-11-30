import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { DepositSwapActivityDetail } from "@fluent.xyz/connect/internal/components/DepositSwapActivityDetail";
import type {
  FluentDepositSwap,
  FluentDepositSwapState,
} from "@fluent.xyz/connect/internal/widget/hooks/useFluentDepositSwap";

import { EXTERNAL_WALLET, FLUENT_ID, hash, priceOf, track } from "../fixtures";
import { DESKTOP, GALLERY, MOBILE, StatePanels } from "../states";

const startedAt = Date.parse("2026-09-25T10:05:00Z");

/** 0.0001 ETH bridged, swapped for 0.418025 USDnr. */
const leg = {
  from: { symbol: "ETH", decimals: 18, amount: 100_000_000_000_000n },
  to: { symbol: "USDnr", decimals: 6, amount: 418_025n },
  deposit: { sentHash: hash("a1b2"), startedAt },
};

const deposit = {
  sentHash: hash("a1b2"),
  sender: EXTERNAL_WALLET,
  from: { symbol: "ETH", decimals: 18 },
  to: { symbol: "USDnr", decimals: 6 },
  expected: 100_000_000_000_000n,
  startedAt,
};

const phases = {
  Bridging: { phase: "bridging", deposit },
  "Bridging, slow": { phase: "bridging", deposit },
  "Bridge failed": { phase: "bridge_failed", deposit, message: "The deposit reverted." },
  Swapping: { phase: "swapping", leg },
  Settled: { phase: "settled", leg, hash: hash("e5f6"), userOpHash: hash("c3d4") },
  Declined: { phase: "declined", leg },
  "Swap failed": { phase: "error", leg, message: "The swap reverted." },
} satisfies Record<string, FluentDepositSwapState>;

type Phase = keyof typeof phases;

/** A Two-step deposit's Transfer page in the drawer's width, at one of its phases. */
function ExampleDetail({
  phase = "Settled",
  onOpenBridgePage = () => {},
}: {
  phase?: Phase;
  onOpenBridgePage?: () => void;
}) {
  const depositSwap: FluentDepositSwap = {
    state: phases[phase],
    slow: phase === "Bridging, slow",
    available: true,
    begin: () => false,
    run: async () => {},
    reset: () => {},
  };
  return (
    <div className="dark flex w-full max-w-sm flex-col text-foreground">
      <DepositSwapActivityDetail
        depositSwap={depositSwap}
        account={FLUENT_ID}
        network="testnet"
        priceOf={priceOf}
        track={track}
        onOpenBridgePage={onOpenBridgePage}
      />
    </div>
  );
}

const states = Object.fromEntries(
  (Object.keys(phases) as Phase[]).map((phase) => [phase, () => <ExampleDetail phase={phase} />]),
) as Record<Phase, () => React.JSX.Element>;

const meta: Meta = { title: "Activity/DepositSwapActivityDetail", tags: ["!dev"] };
export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  name: "DepositSwapActivityDetail",
  tags: ["autodocs"],
  ...GALLERY,
  render: (_args, { title }) => <StatePanels title={title} states={states} />,
};
export const Playground: StoryObj<typeof ExampleDetail> = {
  name: "Playground",
  tags: ["autodocs"],
  args: { phase: "Swap failed", onOpenBridgePage: fn() },
  argTypes: { phase: { control: "select", options: Object.keys(phases) } },
  render: (args) => <ExampleDetail {...args} />,
};
export const BridgingDesktop: Story = {
  name: "Bridging · Desktop",
  ...DESKTOP,
  render: states.Bridging,
};
export const BridgingMobile: Story = {
  name: "Bridging · Mobile",
  ...MOBILE,
  render: states.Bridging,
};
export const BridgingSlowDesktop: Story = {
  name: "Bridging, slow · Desktop",
  ...DESKTOP,
  render: states["Bridging, slow"],
};
export const BridgingSlowMobile: Story = {
  name: "Bridging, slow · Mobile",
  ...MOBILE,
  render: states["Bridging, slow"],
};
export const BridgeFailedDesktop: Story = {
  name: "Bridge failed · Desktop",
  ...DESKTOP,
  render: states["Bridge failed"],
};
export const BridgeFailedMobile: Story = {
  name: "Bridge failed · Mobile",
  ...MOBILE,
  render: states["Bridge failed"],
};
export const SwappingDesktop: Story = {
  name: "Swapping · Desktop",
  ...DESKTOP,
  render: states.Swapping,
};
export const SwappingMobile: Story = {
  name: "Swapping · Mobile",
  ...MOBILE,
  render: states.Swapping,
};
export const SettledDesktop: Story = {
  name: "Settled · Desktop",
  ...DESKTOP,
  render: states.Settled,
};
export const SettledMobile: Story = { name: "Settled · Mobile", ...MOBILE, render: states.Settled };
export const DeclinedDesktop: Story = {
  name: "Declined · Desktop",
  ...DESKTOP,
  render: states.Declined,
};
export const DeclinedMobile: Story = {
  name: "Declined · Mobile",
  ...MOBILE,
  render: states.Declined,
};
export const SwapFailedDesktop: Story = {
  name: "Swap failed · Desktop",
  ...DESKTOP,
  render: states["Swap failed"],
};
export const SwapFailedMobile: Story = {
  name: "Swap failed · Mobile",
  ...MOBILE,
  render: states["Swap failed"],
};
