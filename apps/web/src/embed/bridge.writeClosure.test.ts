import { afterEach, describe, expect, it } from "vitest";
import { BridgeError, EmbedBridge } from "./bridge";
import type { AssessmentRelationInput, TaskPlanProposalInput } from "./bridge";
import { FakeHost, HostFailure, connect, type HostCall } from "./testHost";

const live: Array<{ bridge: EmbedBridge; host: FakeHost }> = [];

function open(
  onCall: (call: HostCall) => unknown,
  hostContext?: () => unknown,
) {
  const host = new FakeHost({ onCall, hostContext });
  const bridge = new EmbedBridge(() => {});
  live.push({ bridge, host });
  return { bridge, host };
}

afterEach(() => {
  for (const { bridge, host } of live.splice(0)) {
    bridge.dispose();
    host.restore();
  }
});

const proposal: TaskPlanProposalInput = {
  name: "Neck plan",
  schedule: {
    kind: "OneTime",
    date: "2026-12-10",
    timing: { kind: "AllDay" },
  },
  importance: "Moderate",
};
const relation = {
  id: "rel-1",
  subject: { type: "goal", id: "goal-1" },
  relationType: "references",
  object: {
    type: "external",
    pluginId: "bodysense.body",
    datasetId: "bodysense.body",
    objectType: "assessment",
    objectId: "a2",
  },
  createdAt: 1765000000000,
};
const receipt = {
  id: "tp_abc",
  planId: "p1",
  planRevision: 5,
  operation: "task.propose",
  sourceRevision: "bodysense.body/training_plan/p1",
  receipt: proposal,
  status: "proposed",
  createdAt: "2026-12-07T00:00:00Z",
};
const projection = {
  source: "bodysense.body/task_proposal",
  asOf: "2026-12-07T00:00:00Z",
  revision: 5,
  status: "proposed",
  data: receipt,
};

describe("write-closure bridge methods", () => {
  it("proposes a task through the task contract shape", async () => {
    const { bridge, host } = open(() => proposal);
    await connect(bridge, host);

    await expect(bridge.proposeTask(proposal)).resolves.toEqual(proposal);
    expect(host.calls).toEqual([
      { capability: "memoflow.task.propose", input: proposal },
    ]);
  });

  it("rejects malformed proposal input without calling the host", async () => {
    const { bridge, host } = open(() => proposal);
    await connect(bridge, host);

    await expect(
      bridge.proposeTask({ ...proposal, importance: "Urgent" } as never),
    ).rejects.toMatchObject({ code: "invalid_input" });
    expect(host.calls).toEqual([]);
  });

  it("rejects a proposal response that does not match the contract", async () => {
    const { bridge, host } = open(() => ({
      ...proposal,
      importance: "Urgent",
    }));
    await connect(bridge, host);

    await expect(bridge.proposeTask(proposal)).rejects.toMatchObject({
      code: "tool_result_invalid",
    });
  });

  it("links only a selected goal to an own assessment", async () => {
    const input: AssessmentRelationInput = {
      subject: { type: "goal", id: "goal-1" },
      relationType: "references",
      object: {
        type: "external",
        pluginId: "bodysense.body",
        datasetId: "bodysense.body",
        objectType: "assessment",
        objectId: "a2",
      },
    };
    const { bridge, host } = open(() => relation);
    await connect(bridge, host);

    await expect(bridge.linkGoalToAssessment(input)).resolves.toEqual(relation);
    expect(host.calls).toEqual([
      { capability: "memoflow.relation.link:selected", input },
    ]);
  });

  it("refuses a relation that is not the goal-assessment write path", async () => {
    const { bridge, host } = open(() => relation);
    await connect(bridge, host);

    await expect(
      bridge.linkGoalToAssessment({
        subject: { type: "goal", id: "goal-1" },
        relationType: "related",
        object: {
          type: "external",
          pluginId: "bodysense.body",
          datasetId: "bodysense.body",
          objectType: "assessment",
          objectId: "a2",
        },
      } as never),
    ).rejects.toMatchObject({ code: "invalid_input" });
    expect(host.calls).toEqual([]);
  });

  it("surfaces the host error receipt instead of swallowing it", async () => {
    const { bridge, host } = open(() => {
      throw new HostFailure(
        "BRIDGE_TARGET_REJECTED",
        "Unavailable",
        "NOT_AUTHORIZED",
      );
    });
    await connect(bridge, host);

    const error = await bridge.proposeTask(proposal).catch((e) => e);
    expect(error).toBeInstanceOf(BridgeError);
    expect(error).toMatchObject({
      code: "tool_call_failed",
      details: { code: "BRIDGE_TARGET_REJECTED", details: "NOT_AUTHORIZED" },
    });
  });

  it("reads and records the outbox receipt", async () => {
    const { bridge, host } = open(({ capability }) =>
      capability.endsWith(".get") ? projection : projection,
    );
    await connect(bridge, host);

    const key = { planId: "p1", planRevision: 5, operation: "task.propose" };
    await expect(bridge.getTaskProposal(key)).resolves.toEqual(projection);
    await expect(
      bridge.recordTaskProposal({
        ...key,
        sourceRevision: "bodysense.body/training_plan/p1",
        receipt: proposal,
      }),
    ).resolves.toEqual(projection);
    expect(host.calls.map((call) => call.capability)).toEqual([
      "plugin.bodysense.body.task_proposal.get",
      "plugin.bodysense.body.task_proposal.record",
    ]);
  });

  it("reads the host selection and tracks selectionChanged pushes", async () => {
    const selection = {
      revision: 3,
      entities: [{ kind: "goal", id: "goal-1", label: "Goal" }],
    };
    const { bridge, host } = open(
      () => {
        throw new Error("no capability call expected");
      },
      () => ({
        plugin: { id: "bodysense.body", version: "0.1.0" },
        capabilities: ["goal.read:selected"],
        datasets: [
          {
            id: "bodysense.body",
            objectTypes: ["assessment"],
            layers: ["daily"],
          },
        ],
        selection,
      }),
    );
    await connect(bridge, host);

    await expect(bridge.readHostContext()).resolves.toMatchObject({
      selection,
    });
    expect(bridge.selection).toEqual(selection);
    expect(host.contextRequests).toHaveLength(1);

    host.pushSelection({
      revision: 4,
      entities: [{ kind: "goal", id: "goal-2" }],
    });
    expect(bridge.selection).toEqual({
      revision: 4,
      entities: [{ kind: "goal", id: "goal-2" }],
    });
  });

  it("rejects an invalid hostContext result", async () => {
    const { bridge, host } = open(
      () => ({}),
      () => ({ selection: { revision: -1, entities: [] } }),
    );
    await connect(bridge, host);
    await expect(bridge.readHostContext()).rejects.toMatchObject({
      code: "tool_result_invalid",
    });
  });
});
