import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { BridgeError } from "./bridge";
import type { BodyDocument, EmbedBridge, SelectionSnapshot } from "./bridge";
import { WriteClosurePanel } from "./WriteClosurePanel";

const calendarPlan: BodyDocument = {
  source: "bodysense.body/training_plan/p1",
  asOf: "2026-12-05T00:00:00Z",
  revision: 5,
  status: "user_confirmed",
  data: {
    id: "p1",
    summary: "Neck plan",
    planStatus: "active",
    payload: {
      content: {
        schedule: {
          mode: "calendar",
          timeZone: "Asia/Shanghai",
          occurrences: [
            { occurrenceId: "o1", templateId: "t1", localDate: "2026-12-10" },
          ],
        },
      },
    },
  },
};
const frequencyPlan: BodyDocument = {
  ...calendarPlan,
  data: {
    id: "p2",
    summary: "Frequency plan",
    planStatus: "active",
    payload: { content: { schedule: { mode: "frequency_only" } } },
  },
};
const assessment = {
  source: "bodysense.body/assessment/a2",
  asOf: "2026-12-01T00:00:00Z",
  revision: 12,
  status: "user_confirmed",
  data: { id: "a2", summary: "latest assessment", payload: {} },
};
const receipt = {
  id: "tp_abc",
  planId: "p1",
  planRevision: 5,
  operation: "task.propose",
  sourceRevision: calendarPlan.source,
  receipt: {},
  status: "proposed",
  createdAt: "2026-12-07T00:00:00Z",
};
const selection: SelectionSnapshot = {
  revision: 1,
  entities: [{ kind: "goal", id: "goal-1" }],
};
const noneContext = {
  source: "bodysense.body/context_write",
  asOf: "2026-12-07T00:00:00Z",
  revision: 0,
  status: "none",
  data: null,
};
const hostRevision = "a".repeat(64);
function writtenContext(domainRevision: number) {
  return {
    source: "bodysense.body/context_write",
    asOf: "2026-12-07T00:00:00Z",
    revision: domainRevision,
    status: "written",
    data: {
      id: "cw_abc",
      objectType: "assessment",
      objectId: "a2",
      domainRevision,
      operation: "context.write",
      sourceRef: "assessment:a2",
      hostRevision,
      receipt: {
        datasetId: "bodysense.body",
        objectType: "assessment",
        objectId: "a2",
        layer: "daily",
        status: "user_confirmed",
        sourceRef: "assessment:a2",
        observedAt: assessment.asOf,
        revision: hostRevision,
        content: assessment.data.summary,
      },
      status: "written",
      createdAt: "2026-12-07T00:00:00Z",
    },
  };
}

function stub(plan: BodyDocument) {
  return {
    readTrainingPlan: vi.fn().mockResolvedValue(plan),
    readAssessment: vi.fn().mockResolvedValue(assessment),
    getTaskProposal: vi.fn().mockResolvedValue({
      source: "bodysense.body/task_proposal",
      asOf: "2026-12-07T00:00:00Z",
      revision: 0,
      status: "none",
      data: null,
    }),
    proposeTask: vi.fn().mockImplementation(async (input: unknown) => input),
    recordTaskProposal: vi.fn().mockResolvedValue({
      source: "bodysense.body/task_proposal",
      asOf: "2026-12-07T00:00:00Z",
      revision: 5,
      status: "proposed",
      data: receipt,
    }),
    linkGoalToAssessment: vi.fn().mockResolvedValue({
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
    }),
    getContextWrite: vi.fn().mockResolvedValue(noneContext),
    writeOwnContext: vi.fn().mockResolvedValue({
      datasetId: "bodysense.body",
      objectType: "assessment",
      objectId: "a2",
      layer: "daily",
      status: "user_confirmed",
      sourceRef: "assessment:a2",
      observedAt: assessment.asOf,
      revision: hostRevision,
      content: assessment.data.summary,
    }),
    recordContextWrite: vi
      .fn()
      .mockImplementation(async (input: { domainRevision: number }) =>
        writtenContext(input.domainRevision),
      ),
  };
}

function renderPanel(bridge: EmbedBridge, selected: SelectionSnapshot | null) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <WriteClosurePanel bridge={bridge} selection={selected} />
    </QueryClientProvider>,
  );
}

describe("write-closure confirmation entry", () => {
  it("proposes a calendar plan and shows a proposal, not a generated task", async () => {
    const bridge = stub(calendarPlan);
    renderPanel(bridge as unknown as EmbedBridge, selection);

    expect(await screen.findByText("Neck plan")).toBeVisible();
    expect(screen.getByText(/一般（Moderate）/)).toBeVisible();
    expect(screen.getByText(/提案/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "确认并生成任务安排" }));

    expect(await screen.findByText(/已提案（回执 tp_abc）/)).toBeVisible();
    expect(screen.getByText(/这不是已生成的任务/)).toBeVisible();
    expect(bridge.proposeTask).toHaveBeenCalledTimes(1);
    expect(bridge.recordTaskProposal).toHaveBeenCalledTimes(1);
  });

  it("only links a frequency-only plan and says no task arrangement is made", async () => {
    const bridge = stub(frequencyPlan);
    renderPanel(bridge as unknown as EmbedBridge, selection);

    expect(await screen.findByText("Frequency plan")).toBeVisible();
    expect(
      screen.getByText(/本次只把最近一次已确认评估关联到当前目标/),
    ).toBeVisible();
    fireEvent.click(
      screen.getByRole("button", {
        name: "关联到当前目标（不生成任务安排）",
      }),
    );

    expect(
      await screen.findByText(/已关联当前目标与最近一次已确认评估/),
    ).toBeVisible();
    expect(bridge.linkGoalToAssessment).toHaveBeenCalledTimes(1);
    expect(bridge.proposeTask).not.toHaveBeenCalled();
  });

  it("disables goal-bound actions and explains the missing selection", async () => {
    const bridge = stub(frequencyPlan);
    renderPanel(bridge as unknown as EmbedBridge, null);

    expect(await screen.findByText(/未选择目标，关联按钮已禁用/)).toBeVisible();
    expect(
      screen.getByRole("button", {
        name: "关联到当前目标（不生成任务安排）",
      }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "关联到当前目标" }),
    ).toBeDisabled();
  });
});

describe("assessment context write entry", () => {
  it("writes the confirmed assessment once and shows the host receipt", async () => {
    const bridge = stub(calendarPlan);
    renderPanel(bridge as unknown as EmbedBridge, selection);

    expect(await screen.findByText("latest assessment")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "确认并写入上下文" }));

    expect(await screen.findByText(/已写入上下文（宿主版本/)).toBeVisible();
    expect(screen.getByText(new RegExp(hostRevision))).toBeVisible();
    expect(bridge.writeOwnContext).toHaveBeenCalledTimes(1);
    expect(bridge.writeOwnContext).toHaveBeenCalledWith({
      datasetId: "bodysense.body",
      objectType: "assessment",
      objectId: "a2",
      revision: null,
      status: "user_confirmed",
      sourceRef: "assessment:a2",
      observedAt: assessment.asOf,
      layer: "daily",
      summary: "latest assessment",
    });
    expect(bridge.recordContextWrite).toHaveBeenCalledWith({
      objectType: "assessment",
      objectId: "a2",
      domainRevision: 12,
      operation: "context.write",
      sourceRef: "assessment:a2",
      hostRevision,
      receipt: expect.objectContaining({ revision: hostRevision }),
    });
  });

  it("shows an already-written state without calling the host", async () => {
    const bridge = stub(calendarPlan);
    bridge.getContextWrite.mockResolvedValue(writtenContext(12));
    renderPanel(bridge as unknown as EmbedBridge, selection);

    expect(await screen.findByText(/已写入上下文（宿主版本/)).toBeVisible();
    expect(
      screen.getByRole("button", { name: "确认并写入上下文" }),
    ).toBeDisabled();
    expect(bridge.writeOwnContext).not.toHaveBeenCalled();
  });

  it("explains a missing confirmed assessment and never writes", async () => {
    const bridge = stub(calendarPlan);
    bridge.readAssessment.mockResolvedValue({
      source: "bodysense.body/assessment/a2",
      asOf: "2026-12-01T00:00:00Z",
      revision: 0,
      status: "not_found",
      data: null,
    });
    renderPanel(bridge as unknown as EmbedBridge, selection);

    expect(
      await screen.findByText("暂无已确认的评估，无法写入上下文。"),
    ).toBeVisible();
    expect(bridge.writeOwnContext).not.toHaveBeenCalled();
  });

  it("shows a stale-context message when the host reports CONFLICT", async () => {
    const bridge = stub(calendarPlan);
    bridge.getContextWrite.mockResolvedValue(writtenContext(11));
    bridge.writeOwnContext.mockRejectedValue(
      new BridgeError("tool_call_failed", {
        code: "BRIDGE_TARGET_REJECTED",
        message: "Host rejected the capability call",
        details: "CONFLICT",
      }),
    );
    renderPanel(bridge as unknown as EmbedBridge, selection);

    fireEvent.click(
      await screen.findByRole("button", { name: "确认并写入上下文" }),
    );
    expect(
      await screen.findByText("上下文版本已过期、请重新读取后确认。"),
    ).toBeVisible();
    expect(bridge.recordContextWrite).not.toHaveBeenCalled();
  });
});
