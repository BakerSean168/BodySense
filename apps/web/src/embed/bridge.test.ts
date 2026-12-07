import { afterEach, describe, expect, it, vi } from "vitest";
import { BridgeError, EmbedBridge } from "./bridge";
import {
  FakeHost,
  HostFailure,
  SESSION,
  connect,
  type HostCall,
} from "./testHost";

const summary = {
  source: "bodysense.body",
  asOf: "2026-12-07T00:00:00Z",
  revision: 15,
  status: "available",
  data: {
    factCount: 2,
    measurementCount: 2,
    episodeCount: 2,
    restrictionCount: 2,
    assetsAvailable: false,
  },
};
const assessment = {
  source: "bodysense.body/assessment/a2",
  asOf: "2026-12-01T00:00:00Z",
  revision: 12,
  status: "user_confirmed",
  data: { id: "a2", summary: "latest summary", payload: { k: 2 } },
};
const plan = {
  source: "bodysense.body/training_plan/p2",
  asOf: "2026-12-02T00:00:00Z",
  revision: 15,
  status: "user_confirmed",
  data: {
    id: "p2",
    summary: "plan two",
    payload: { w: 2 },
    planStatus: "paused",
  },
};
const notFound = {
  source: "bodysense.body/assessment/missing",
  asOf: "2026-12-07T00:00:00Z",
  revision: 0,
  status: "not_found",
  data: null,
};

const live: Array<{ bridge: EmbedBridge; host: FakeHost }> = [];

function open(onCall: (call: HostCall) => unknown | Promise<unknown>) {
  const host = new FakeHost({ onCall });
  const bridge = new EmbedBridge(() => {});
  live.push({ bridge, host });
  return { bridge, host };
}

afterEach(() => {
  for (const { bridge, host } of live.splice(0)) {
    bridge.dispose();
    host.restore();
  }
  vi.useRealTimers();
});

describe("frozen capability reads", () => {
  it("reads the summary with an empty input through protocol 1", async () => {
    const { bridge, host } = open(() => summary);
    await connect(bridge, host);

    await expect(bridge.readBodySummary()).resolves.toEqual(summary);

    expect(host.calls).toEqual([
      { capability: "plugin.bodysense.body.summary", input: {} },
    ]);
    const request = host.frozenRequests.find((e) => e.method === "callTool");
    expect(request).toMatchObject({
      protocol: 1,
      session: SESSION,
      method: "callTool",
      params: { capability: "plugin.bodysense.body.summary", input: {} },
    });
    expect(host.envelopes.some((e) => e.protocol === "memoflow/1")).toBe(false);
  });

  it("reads the latest assessment when id is omitted and a named one otherwise", async () => {
    const { bridge, host } = open(() => assessment);
    await connect(bridge, host);

    await expect(bridge.readAssessment()).resolves.toEqual(assessment);
    await expect(bridge.readAssessment("a1")).resolves.toEqual(assessment);

    expect(host.calls.map((call) => call.input)).toEqual([{}, { id: "a1" }]);
    expect(host.calls.map((call) => call.capability)).toEqual([
      "plugin.bodysense.body.assessment.get",
      "plugin.bodysense.body.assessment.get",
    ]);
  });

  it("reads the latest training plan and keeps planStatus", async () => {
    const { bridge, host } = open(() => plan);
    await connect(bridge, host);

    const result = await bridge.readTrainingPlan("p1");

    expect(result.data?.planStatus).toBe("paused");
    expect(host.calls).toEqual([
      {
        capability: "plugin.bodysense.body.training_plan.get",
        input: { id: "p1" },
      },
    ]);
  });

  it("passes not_found through as null data and revision 0", async () => {
    const { bridge, host } = open(() => notFound);
    await connect(bridge, host);

    const result = await bridge.readAssessment("missing");

    expect(result).toMatchObject({
      status: "not_found",
      revision: 0,
      data: null,
    });
  });

  it("rejects an empty id without reaching the host", async () => {
    const { bridge, host } = open(() => assessment);
    await connect(bridge, host);

    await expect(bridge.readAssessment("")).rejects.toMatchObject({
      code: "invalid_input",
    });
    expect(host.calls).toEqual([]);
  });

  it("propagates the host rejection receipt", async () => {
    const { bridge, host } = open(() => {
      throw new HostFailure(
        "BRIDGE_TARGET_REJECTED",
        "Unavailable",
        "UNAVAILABLE",
      );
    });
    await connect(bridge, host);

    const failure = bridge.readBodySummary();
    await expect(failure).rejects.toBeInstanceOf(BridgeError);
    await expect(failure).rejects.toMatchObject({
      code: "tool_call_failed",
      details: { code: "BRIDGE_TARGET_REJECTED", details: "UNAVAILABLE" },
    });
  });

  it("rejects a projection that does not match the kernel shape", async () => {
    const { bridge, host } = open(() => ({
      source: "bodysense",
      asOf: null,
      revision: null,
      status: "UNAVAILABLE",
      error: { code: "UNAVAILABLE" },
    }));
    await connect(bridge, host);

    await expect(bridge.readBodySummary()).rejects.toMatchObject({
      code: "tool_result_invalid",
    });
  });

  it("stops waiting after the shared 15 second timeout", async () => {
    vi.useFakeTimers();
    const { bridge, host } = open(() => new Promise(() => {}));
    await connect(bridge, host);

    const pending = bridge.readAssessment();
    const settled = expect(pending).rejects.toMatchObject({
      code: "tool_call_timeout",
    });
    await vi.advanceTimersByTimeAsync(15000);
    await settled;
  });

  it("refuses reads before initialize", async () => {
    const { bridge, host } = open(() => summary);
    host.install();

    await expect(bridge.readBodySummary()).rejects.toMatchObject({
      code: "bridge_not_initialized",
    });
    expect(host.calls).toEqual([]);
  });
});
