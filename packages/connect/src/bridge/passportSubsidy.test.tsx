/**
 * @vitest-environment jsdom
 *
 * The Passport subsidy hook on its own: it quotes only a complete transfer, validates every
 * answer the service gives, confirms a broadcast with the quoted fee and reports the hash with
 * the same operation id, retrying only the report. A missing session, a failed quote or an
 * ineligible answer leaves ordinary pricing in place; a changed fee or a refused confirmation
 * asks for another quote and another press.
 */
import { act, cleanup, render } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Hash } from "viem";

import type { OrderDepositQuote } from "./orderDepositApi";
import { PassportSession, usePassportSubsidy, type Session } from "./passportSubsidy";

const sender = "0x8077c0aa108B77A4c0848471B88f97f4fB8fA4Df";
const recipient = "0x1ccF23916C572379630b067e9a0CbBddb56C5e72";
const asset = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const hash = `0x${"4".repeat(64)}` as Hash;
const API = "https://service.test";

type Params = Parameters<typeof usePassportSubsidy>[0];
type QuoteBody = Record<string, unknown>;

const terms = {
  eligible: true,
  quote_id: "q1",
  expires_at: "2027-01-15T12:01:00Z",
  policy_version: 3,
  original_fee_usd_cents: 500,
  covered_usd_cents: 400,
  user_fee_usd_cents: 100,
  remaining: 2,
  resets_at: "2027-02-01T00:00:00Z",
  mode: "reimbursement",
  reason: null,
};

const order: OrderDepositQuote = {
  providerQuoteId: "provider-1",
  amountIn: 1_000_000n,
  amountOut: 900_000n,
  fillSeconds: 60,
  payloads: [],
};

const base: Params = {
  direction: "inbound",
  source: 1,
  destination: 25363,
  sender,
  recipient,
  asset,
  amount: 1_000_000n,
  fee: 100n,
  fast: false,
  compatible: true,
  refreshFee: async () => {},
};

function sessionWith(getAuthToken: () => Promise<string>): Session {
  return { subject: "subject-1", api: API, getAuthToken };
}

const defaultSession = sessionWith(async () => "session-token");

function stubPassport(
  handler: (path: string, body: QuoteBody, token: string) => Response | Promise<Response>,
) {
  const calls: { path: string; body: QuoteBody; token: string }[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const prefix = `${API}/passport/subsidies/`;
    if (!url.startsWith(prefix)) throw new Error(`unexpected request: ${url}`);
    const path = url.slice(prefix.length);
    const token = new Headers(init?.headers).get("authorization")?.replace(/^Bearer /, "") ?? "";
    const body = JSON.parse(String(init?.body ?? "null")) as QuoteBody;
    calls.push({ path, body, token });
    return handler(path, body, token);
  });
  vi.stubGlobal("fetch", fetch);
  return { calls, fetch };
}

type Slot = { current?: ReturnType<typeof usePassportSubsidy> };

function Probe({ params, slot }: { params: Params; slot: Slot }) {
  const subsidy = usePassportSubsidy(params);
  // The hook activates the quote in its effect. A render can yield before that happens.
  useEffect(() => {
    slot.current = subsidy;
  }, [slot, subsidy]);
  return <>{subsidy.details}</>;
}

function mount(overrides: Partial<Params> = {}, passportSession: Session | null = defaultSession) {
  const session = passportSession === null ? undefined : passportSession;
  const initial = { ...base, ...overrides };
  const slot: Slot = {};
  const display = (params: Params): ReactNode => (
    <PassportSession.Provider value={session}>
      <Probe params={params} slot={slot} />
    </PassportSession.Provider>
  );
  const view = render(display(initial));
  return {
    ...view,
    get current() {
      if (!slot.current) throw new Error("the subsidy hook has not rendered");
      return slot.current;
    },
    rerender(next: Partial<Params>) {
      view.rerender(display({ ...initial, ...next }));
    },
  };
}

async function waitForQuote(result: { current: ReturnType<typeof usePassportSubsidy> }) {
  await vi.waitFor(() => expect(result.current.loading).toBe(false));
}

async function confirm(
  result: { current: ReturnType<typeof usePassportSubsidy> },
  fee: bigint,
): Promise<ReturnType<NonNullable<ReturnType<typeof usePassportSubsidy>["confirm"]>> | undefined> {
  let report: Awaited<ReturnType<NonNullable<ReturnType<typeof usePassportSubsidy>["confirm"]>>>;
  await act(async () => {
    report = await result.current.confirm?.(fee);
  });
  return report;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-15T12:00:00Z"));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the Passport subsidy quote", () => {
  it.each<Partial<Params>>([
    {},
    { order },
    { direction: "withdrawal", fast: true },
    { direction: "withdrawal", asset: "native" },
  ])("skips reimbursement with a funded session for %o", (params) => {
    const getAuthToken = vi.fn(async () => "session-token");
    const view = mount(params, { ...defaultSession, getAuthToken, funded: true });
    expect(view.current.confirm).toBeUndefined();
    expect(view.current.details).toBeNull();
    expect(getAuthToken).not.toHaveBeenCalled();
  });

  it("leaves ordinary pricing alone without a session", () => {
    const { calls } = stubPassport(() => Response.json(terms));
    const view = mount({}, null);

    expect(view.current.loading).toBe(false);
    expect(view.current.details).toBeNull();
    expect(view.current.confirm).toBeUndefined();
    expect(view.container.textContent).toBe("");
    expect(calls).toHaveLength(0);
  });

  it.each(["sender", "recipient", "asset", "amount", "fee"] as const)(
    "leaves ordinary pricing alone when %s is missing",
    (key) => {
      const { calls } = stubPassport(() => Response.json(terms));
      const view = mount({ [key]: undefined });

      expect(view.current.loading).toBe(false);
      expect(view.current.details).toBeNull();
      expect(view.current.confirm).toBeUndefined();
      expect(calls).toHaveLength(0);
    },
  );

  it.each<{ label: string; overrides: Partial<Params>; expected: QuoteBody }>([
    {
      label: "canonical",
      overrides: {},
      expected: {
        direction: "inbound",
        route: "canonical",
        source_chain_id: 1,
        destination_chain_id: 25363,
        sender,
        recipient,
        asset,
        amount_atomic: "1000000",
        fee_asset: "native",
        fee_atomic: "100",
      },
    },
    {
      label: "fast path",
      overrides: { fast: true, direction: "withdrawal", source: 25363, destination: 1 },
      expected: {
        direction: "withdrawal",
        route: "fast_path",
        source_chain_id: 25363,
        destination_chain_id: 1,
        sender,
        recipient,
        asset,
        amount_atomic: "1000000",
        fee_asset: "native",
        fee_atomic: "100",
      },
    },
    {
      label: "order",
      overrides: { order },
      expected: {
        direction: "inbound",
        route: "m0",
        source_chain_id: 1,
        destination_chain_id: 25363,
        sender,
        recipient,
        asset,
        amount_atomic: "1000000",
        fee_asset: asset,
        fee_atomic: "100000",
        provider_quote_id: "provider-1",
      },
    },
  ])("quotes the $label route with its asset and fee units", async ({ overrides, expected }) => {
    const { calls } = stubPassport(() => Response.json(terms));
    const view = mount(overrides);

    await waitForQuote(view);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({ path: "quote", body: expected, token: "session-token" });
  });

  it.each([
    {
      label: "incompatible token decimals",
      overrides: { order, compatible: false },
    },
    {
      label: "no provider quote reference",
      overrides: { order: { ...order, providerQuoteId: undefined } },
    },
    {
      label: "a quote for another amount",
      overrides: { order, amount: 2_000_000n },
    },
    {
      label: "a quote whose fee leaves nothing out",
      overrides: { order: { ...order, amountOut: order.amountIn } },
    },
  ])("does not quote an order with $label", ({ overrides }) => {
    const { calls } = stubPassport(() => Response.json(terms));
    const view = mount(overrides);

    expect(view.current.loading).toBe(false);
    expect(view.current.details).toBeNull();
    expect(view.current.confirm).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it("shows the loading state while the quote is pending, then the fee and allowance", async () => {
    let deliver: ((response: Response) => void) | undefined;
    const { calls } = stubPassport(
      () =>
        new Promise<Response>((resolve) => {
          deliver = resolve;
        }),
    );
    const view = mount();

    expect(view.current.loading).toBe(true);
    expect(view.container.textContent).toContain("Checking coverage…");
    await vi.waitFor(() => expect(deliver).toBeDefined());

    await act(async () => {
      deliver?.(Response.json({ ...terms, remaining: 2 }));
    });
    await waitForQuote(view);

    expect(calls).toHaveLength(1);
    expect(view.current.loading).toBe(false);
    expect(view.container.querySelector('[role="status"]')).toBeTruthy();
    expect(view.container.textContent).toContain("Upfront fee $5.00");
    expect(view.container.textContent).toContain("Projected reimbursement $4.00");
    expect(view.container.textContent).toContain("Estimated net fee $1.00 · Gas separate");
    expect(view.container.textContent).toContain("2 monthly uses left");
  });

  it("uses the singular for one monthly use left", async () => {
    stubPassport(() => Response.json({ ...terms, remaining: 1 }));
    const view = mount();

    await waitForQuote(view);
    expect(view.container.textContent).toContain("1 monthly use left");
    expect(view.container.textContent).not.toContain("1 monthly uses left");
  });

  it.each([
    {
      label: "an exhausted allowance",
      response: {
        eligible: false,
        reason: "quota_exhausted",
        remaining: 0,
        resets_at: terms.resets_at,
      },
      expected: "Monthly allowance used. Standard fee applies.",
    },
    {
      label: "an unsupported route",
      response: {
        eligible: false,
        reason: "unsupported_route",
        remaining: 3,
        resets_at: terms.resets_at,
      },
      expected: "Coverage unavailable. Standard fee applies.",
    },
  ])(
    "offers ordinary pricing for $label without confirming a subsidy",
    async ({ response, expected }) => {
      const { calls } = stubPassport(() => Response.json(response));
      const view = mount();

      await waitForQuote(view);
      expect(view.container.textContent).toContain(expected);
      expect(view.container.textContent).toContain("monthly use");
      expect(view.current.discounted).toBe(false);

      const report = await confirm(view, base.fee!);
      expect(report).toBeTypeOf("function");
      expect(calls.map((call) => call.path)).toEqual(["quote"]);
    },
  );

  it.each([
    {
      label: "expired allowance reset",
      response: { ...terms, resets_at: "2027-01-15T11:59:00Z" },
    },
    {
      label: "no remaining uses on an eligible quote",
      response: { ...terms, remaining: 0 },
    },
    {
      label: "a blank quote id",
      response: { ...terms, quote_id: "   " },
    },
    {
      label: "an expired quote",
      response: { ...terms, expires_at: "2027-01-15T11:59:00Z" },
    },
    {
      label: "another subsidy mode",
      response: { ...terms, mode: "cashback" },
    },
    {
      label: "a negative policy version",
      response: { ...terms, policy_version: -1 },
    },
    {
      label: "no reimbursement",
      response: { ...terms, covered_usd_cents: 0, user_fee_usd_cents: 500 },
    },
    {
      label: "an arithmetic mismatch",
      response: { ...terms, user_fee_usd_cents: 50 },
    },
    {
      label: "a fractional cent value",
      response: { ...terms, original_fee_usd_cents: 500.5 },
    },
    {
      label: "an ineligible answer without a reason",
      response: { eligible: false, reason: null, remaining: 0, resets_at: terms.resets_at },
    },
  ])("treats a quote with $label as unavailable", async ({ response }) => {
    const { calls } = stubPassport(() => Response.json(response));
    const view = mount();

    await waitForQuote(view);
    expect(view.container.textContent).toContain("Coverage unavailable. Standard fee applies.");
    expect(view.current.discounted).toBe(false);
    const report = await confirm(view, base.fee!);
    expect(report).toBeTypeOf("function");
    expect(calls.map((call) => call.path)).toEqual(["quote"]);
  });

  it.each([
    {
      label: "an HTTP failure",
      response: () => Promise.resolve(new Response("no", { status: 503 })),
    },
    { label: "a network failure", response: () => Promise.reject(new Error("offline")) },
    {
      label: "a malformed answer",
      response: () => Promise.resolve(new Response("not json", { status: 200 })),
    },
  ])("treats $label as unavailable and keeps ordinary pricing", async ({ response }) => {
    const { calls } = stubPassport(() => response());
    const view = mount();

    await waitForQuote(view);
    expect(view.container.textContent).toContain("Coverage unavailable. Standard fee applies.");
    const report = await confirm(view, base.fee!);
    expect(report).toBeTypeOf("function");
    expect(calls.map((call) => call.path)).toEqual(["quote"]);
  });

  it.each([
    { label: "returns an empty token", getToken: async () => "" },
    {
      label: "throws while reading the token",
      getToken: async () => {
        throw new Error("no session");
      },
    },
  ])("treats a session that $label as unavailable", async ({ getToken }) => {
    const { calls } = stubPassport(() => Response.json(terms));
    const view = mount({}, sessionWith(getToken));

    await waitForQuote(view);
    expect(view.container.textContent).toContain("Coverage unavailable. Standard fee applies.");
    expect(view.current.confirm).toBeTypeOf("function");
    expect(calls).toHaveLength(0);
  });

  it("ignores a quote that arrives after the transfer amount changes", async () => {
    let deliverFirst: ((response: Response) => void) | undefined;
    const { calls } = stubPassport((_path, body) => {
      if (body.amount_atomic === "1000000") {
        return new Promise<Response>((resolve) => {
          deliverFirst = resolve;
        });
      }
      return Response.json({
        ...terms,
        quote_id: "q2",
        covered_usd_cents: 200,
        user_fee_usd_cents: 300,
      });
    });
    const view = mount();

    await vi.waitFor(() => expect(deliverFirst).toBeDefined());
    view.rerender({ amount: 2_000_000n });
    await waitForQuote(view);
    expect(view.container.textContent).toContain("Projected reimbursement $2.00");

    await act(async () => {
      deliverFirst?.(Response.json({ ...terms, quote_id: "q1", covered_usd_cents: 400 }));
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(view.container.textContent).toContain("Projected reimbursement $2.00");
    expect(view.container.textContent).not.toContain("Projected reimbursement $4.00");
    expect(calls.filter((call) => call.path === "quote")).toHaveLength(2);
  });
});

describe("confirming and reporting a Passport subsidy", () => {
  it("confirms with a fresh token and retries the report with the same operation id", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ now: new Date("2027-01-15T12:00:00Z") });
    const getToken = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce("quote-token")
      .mockResolvedValueOnce("confirm-token");
    let reports = 0;
    const { calls } = stubPassport((path) => {
      if (path === "quote") return Response.json(terms);
      if (path === "confirm")
        return Response.json({
          authorization_id: "authorization-1",
          remaining: 1,
          expires_at: "2027-01-15T12:02:00Z",
        });
      reports += 1;
      return reports === 1
        ? new Response("busy", { status: 503 })
        : Response.json({ status: "pending" }, { status: 202 });
    });
    const view = mount({}, sessionWith(getToken));
    await waitForQuote(view);

    const report = await confirm(view, base.fee!);
    expect(report).toBeTypeOf("function");
    expect(getToken).toHaveBeenCalledTimes(2);
    expect(calls.map((call) => call.path)).toEqual(["quote", "confirm"]);
    expect(calls[0]?.token).toBe("quote-token");
    expect(calls[1]?.token).toBe("confirm-token");
    expect(calls[1]?.body).toEqual({
      direction: "inbound",
      route: "canonical",
      source_chain_id: 1,
      destination_chain_id: 25363,
      sender,
      recipient,
      asset,
      amount_atomic: "1000000",
      fee_asset: "native",
      fee_atomic: "100",
      quote_id: "q1",
      operation_id: expect.any(String),
    });
    const operationId = calls[1]?.body.operation_id;

    await act(async () => {
      report?.(hash);
      await Promise.resolve();
    });
    expect(calls.filter((call) => call.path === "submissions")).toHaveLength(1);
    expect(calls.at(-1)?.token).toBe("confirm-token");
    expect(calls.at(-1)?.body).toEqual({
      authorization_id: "authorization-1",
      operation_id: operationId,
      tx_hash: hash,
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(999);
    });
    expect(calls.filter((call) => call.path === "submissions")).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    const receipts = calls.filter((call) => call.path === "submissions");
    expect(receipts).toHaveLength(2);
    expect(receipts[1]?.body).toEqual(receipts[0]?.body);
    expect(receipts[1]?.token).toBe("confirm-token");
  });

  it("retries a failed report at one, four and sixteen seconds, then stops", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ now: new Date("2027-01-15T12:00:00Z") });
    const { calls } = stubPassport((path) => {
      if (path === "quote") return Response.json(terms);
      if (path === "confirm")
        return Response.json({
          authorization_id: "authorization-1",
          remaining: 1,
          expires_at: "2027-01-15T12:02:00Z",
        });
      return new Response("unavailable", { status: 500 });
    });
    const view = mount();
    await waitForQuote(view);
    const report = await confirm(view, base.fee!);
    expect(report).toBeTypeOf("function");

    const reports = () => calls.filter((call) => call.path === "submissions").length;
    await act(async () => {
      report?.(hash);
      await Promise.resolve();
    });
    expect(reports()).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(999);
    });
    expect(reports()).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(reports()).toBe(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3999);
    });
    expect(reports()).toBe(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(reports()).toBe(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15999);
    });
    expect(reports()).toBe(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(reports()).toBe(4);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(reports()).toBe(4);
  });

  it("requotes after a 409 and keeps the operation id for the second confirmation", async () => {
    let quotes = 0;
    let confirms = 0;
    const { calls } = stubPassport((path) => {
      if (path === "quote") {
        quotes += 1;
        return Response.json(
          quotes === 1
            ? { ...terms, quote_id: "q1", covered_usd_cents: 400 }
            : { ...terms, quote_id: "q2", covered_usd_cents: 300, user_fee_usd_cents: 200 },
        );
      }
      if (path === "confirm") {
        confirms += 1;
        return confirms === 1
          ? Response.json({ reason: "requote_required" }, { status: 409 })
          : Response.json({
              authorization_id: "authorization-2",
              remaining: 1,
              expires_at: "2027-01-15T12:02:00Z",
            });
      }
      return Response.json({ status: "pending" }, { status: 202 });
    });
    const view = mount();
    await waitForQuote(view);

    expect(await confirm(view, base.fee!)).toBeUndefined();
    await vi.waitFor(() => expect(quotes).toBe(2));
    await waitForQuote(view);
    expect(view.container.textContent).toContain(
      "Terms updated. Review the fee and submit again to accept.",
    );
    expect(view.container.textContent).toContain("Projected reimbursement $3.00");
    expect(view.container.textContent).toContain("Estimated net fee $2.00 · Gas separate");

    const report = await confirm(view, base.fee!);
    expect(report).toBeTypeOf("function");
    const confirmations = calls.filter((call) => call.path === "confirm");
    expect(confirmations).toHaveLength(2);
    expect(confirmations[0]?.body.operation_id).toEqual(expect.any(String));
    expect(confirmations[1]?.body.operation_id).toBe(confirmations[0]?.body.operation_id);
    expect(confirmations[0]?.body.quote_id).toBe("q1");
    expect(confirmations[1]?.body.quote_id).toBe("q2");
    expect(calls.filter((call) => call.path === "submissions")).toHaveLength(0);
  });

  it("requotes an expired quote before asking the service to confirm", async () => {
    let quotes = 0;
    const { calls } = stubPassport((path) => {
      if (path === "quote") {
        quotes += 1;
        return Response.json(
          quotes === 1
            ? { ...terms, quote_id: "q1", expires_at: "2027-01-15T12:01:00Z" }
            : { ...terms, quote_id: "q2", expires_at: "2027-01-15T12:05:00Z" },
        );
      }
      return Response.json({
        authorization_id: "authorization-2",
        remaining: 1,
        expires_at: "2027-01-15T12:06:00Z",
      });
    });
    const view = mount();
    await waitForQuote(view);

    vi.setSystemTime(new Date("2027-01-15T12:02:00Z"));
    expect(await confirm(view, base.fee!)).toBeUndefined();
    await vi.waitFor(() => expect(quotes).toBe(2));
    await waitForQuote(view);
    expect(calls.some((call) => call.path === "confirm")).toBe(false);
    expect(view.container.textContent).toContain(
      "Terms updated. Review the fee and submit again to accept.",
    );

    const report = await confirm(view, base.fee!);
    expect(report).toBeTypeOf("function");
    expect(
      calls.filter((call) => call.path === "confirm").map((call) => call.body.quote_id),
    ).toEqual(["q2"]);
  });

  it("stops on a changed fee, refreshes it and quotes again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let quotes = 0;
    const { calls } = stubPassport((path) => {
      if (path === "quote") {
        quotes += 1;
        return Response.json(
          quotes === 1
            ? { ...terms, quote_id: "q1" }
            : {
                ...terms,
                quote_id: "q2",
                original_fee_usd_cents: 600,
                covered_usd_cents: 400,
                user_fee_usd_cents: 200,
              },
        );
      }
      return Response.json({
        authorization_id: "authorization-2",
        remaining: 1,
        expires_at: "2027-01-15T12:02:00Z",
      });
    });
    const refreshFee = vi.fn(async () => {});
    const view = mount({ refreshFee });
    await waitForQuote(view);
    expect(calls.filter((call) => call.path === "quote")).toHaveLength(1);

    expect(await confirm(view, 200n)).toBeUndefined();
    expect(refreshFee).toHaveBeenCalledTimes(1);
    // No quote is made at the stale fee: the hook waits for the parent to supply the new one.
    expect(calls.filter((call) => call.path === "quote")).toHaveLength(1);
    expect(calls.some((call) => call.path === "confirm")).toBe(false);

    view.rerender({ fee: 200n, refreshFee });
    await vi.waitFor(() => expect(quotes).toBe(2));
    await waitForQuote(view);
    const quotesSent = calls.filter((call) => call.path === "quote");
    expect(quotesSent).toHaveLength(2);
    expect(quotesSent[1]?.body.fee_atomic).toBe("200");
    expect(view.container.textContent).toContain(
      "Terms updated. Review the fee and submit again to accept.",
    );

    const report = await confirm(view, 200n);
    expect(report).toBeTypeOf("function");
    expect(
      calls.filter((call) => call.path === "confirm").map((call) => call.body.fee_atomic),
    ).toEqual(["200"]);
  });

  it.each([
    {
      label: "no authorization id",
      response: { remaining: 1, expires_at: "2027-01-15T12:02:00Z" },
    },
    {
      label: "a blank authorization id",
      response: { authorization_id: "  ", remaining: 1, expires_at: "2027-01-15T12:02:00Z" },
    },
    {
      label: "a fractional remaining count",
      response: { authorization_id: "a1", remaining: 1.5, expires_at: "2027-01-15T12:02:00Z" },
    },
    {
      label: "an expired authorization",
      response: { authorization_id: "a1", remaining: 1, expires_at: "2027-01-15T11:59:00Z" },
    },
  ])("treats $label as an unavailable confirmation", async ({ response }) => {
    const { calls } = stubPassport((path) =>
      path === "quote" ? Response.json(terms) : Response.json(response),
    );
    const view = mount();
    await waitForQuote(view);

    expect(await confirm(view, base.fee!)).toBeUndefined();
    expect(calls.filter((call) => call.path === "confirm")).toHaveLength(1);
    expect(calls.some((call) => call.path === "submissions")).toBe(false);
    expect(view.container.textContent).toContain(
      "Terms updated. Review the fee and submit again to accept.",
    );
    expect(view.container.textContent).toContain("Coverage unavailable. Standard fee applies.");

    const ordinary = await confirm(view, base.fee!);
    expect(ordinary).toBeTypeOf("function");
    expect(calls.filter((call) => call.path === "confirm")).toHaveLength(1);
  });

  it("treats a failed confirmation request as unavailable and asks for another press", async () => {
    const { calls } = stubPassport((path) =>
      path === "quote" ? Response.json(terms) : new Response("failed", { status: 500 }),
    );
    const view = mount();
    await waitForQuote(view);

    expect(await confirm(view, base.fee!)).toBeUndefined();
    expect(calls.some((call) => call.path === "submissions")).toBe(false);
    expect(view.container.textContent).toContain("Coverage unavailable. Standard fee applies.");
    expect(await confirm(view, base.fee!)).toBeTypeOf("function");
    expect(calls.filter((call) => call.path === "confirm")).toHaveLength(1);
  });

  it("treats a session lost before confirmation as unavailable", async () => {
    const getToken = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce("quote-token")
      .mockResolvedValueOnce("");
    const { calls } = stubPassport(() => Response.json(terms));
    const view = mount({}, sessionWith(getToken));
    await waitForQuote(view);

    expect(await confirm(view, base.fee!)).toBeUndefined();
    expect(calls.some((call) => call.path === "confirm")).toBe(false);
    expect(view.container.textContent).toContain("Coverage unavailable. Standard fee applies.");
  });

  it("ignores a confirmation that returns after the transfer terms change", async () => {
    let deliverConfirm: ((response: Response) => void) | undefined;
    const { calls } = stubPassport((path, body) => {
      if (path === "quote")
        return Response.json(
          body.amount_atomic === "1000000"
            ? { ...terms, quote_id: "q1" }
            : { ...terms, quote_id: "q2" },
        );
      if (path === "confirm") {
        return new Promise<Response>((resolve) => {
          deliverConfirm = resolve;
        });
      }
      return Response.json({ status: "pending" }, { status: 202 });
    });
    const view = mount();
    await waitForQuote(view);

    let pending: Promise<unknown> | undefined;
    act(() => {
      pending = view.current.confirm?.(base.fee!);
    });
    await vi.waitFor(() => expect(deliverConfirm).toBeDefined());

    view.rerender({ amount: 2_000_000n });
    await vi.waitFor(() => expect(calls.filter((call) => call.path === "quote")).toHaveLength(2));
    await waitForQuote(view);

    await act(async () => {
      deliverConfirm?.(
        Response.json({
          authorization_id: "a1",
          remaining: 1,
          expires_at: "2027-01-15T12:02:00Z",
        }),
      );
      await pending;
    });
    expect(calls.some((call) => call.path === "submissions")).toBe(false);
  });
});
