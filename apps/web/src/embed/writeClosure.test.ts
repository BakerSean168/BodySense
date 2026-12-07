import { describe, expect, it, vi } from "vitest";
import type {
  BodyDocument,
  EmbedBridge,
  RelationDTO,
  TaskProposalProjection,
  TaskProposalReceipt,
} from "./bridge";
import {
  WriteClosureError,
  buildTaskProposal,
  confirmTrainingPlan,
  linkAssessmentToGoal,
  planScheduleView,
  selectedGoalId,
  TASK_PROPOSAL_OPERATION,
} from "./writeClosure";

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
            { occurrenceId: "o2", templateId: "t1", localDate: "2026-12-12" },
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
  data: { id: "a2", summary: "latest", payload: {} },
};
const relation: RelationDTO = {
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
const receipt: TaskProposalReceipt = {
  id: "tp_abc",
  planId: "p1",
  planRevision: 5,
  operation: TASK_PROPOSAL_OPERATION,
  sourceRevision: calendarPlan.source,
  receipt: {},
  status: "proposed",
  createdAt: "2026-12-07T00:00:00Z",
};
const proposed: TaskProposalProjection = {
  source: "bodysense.body/task_proposal",
  asOf: "2026-12-07T00:00:00Z",
  revision: 5,
  status: "proposed",
  data: receipt,
};
const none: TaskProposalProjection = {
  source: "bodysense.body/task_proposal",
  asOf: "2026-12-07T00:00:00Z",
  revision: 0,
  status: "none",
  data: null,
};

type StubBridge = {
  readAssessment: ReturnType<typeof vi.fn>;
  getTaskProposal: ReturnType<typeof vi.fn>;
  proposeTask: ReturnType<typeof vi.fn>;
  recordTaskProposal: ReturnType<typeof vi.fn>;
  linkGoalToAssessment: ReturnType<typeof vi.fn>;
};

function bridge(overrides: Partial<StubBridge> = {}): EmbedBridge & StubBridge {
  const base: StubBridge = {
    readAssessment: vi.fn().mockResolvedValue(assessment),
    getTaskProposal: vi.fn().mockResolvedValue(none),
    proposeTask: vi.fn().mockImplementation(async (input: unknown) => input),
    recordTaskProposal: vi.fn().mockResolvedValue(proposed),
    linkGoalToAssessment: vi.fn().mockResolvedValue(relation),
  };
  return { ...base, ...overrides } as unknown as EmbedBridge & StubBridge;
}

describe("plan schedule projection", () => {
  it("reads the calendar mode and the earliest occurrence", () => {
    expect(planScheduleView(calendarPlan)).toEqual({
      mode: "calendar",
      occurrenceCount: 2,
      earliestDate: "2026-12-10",
    });
    expect(planScheduleView(frequencyPlan)).toEqual({
      mode: "frequency_only",
      occurrenceCount: 0,
      earliestDate: null,
    });
    expect(
      planScheduleView({
        ...calendarPlan,
        data: { ...calendarPlan.data!, payload: {} },
      }),
    ).toEqual({ mode: "unavailable" });
  });

  it("builds only a calendar-plan one-time all-day proposal", () => {
    expect(buildTaskProposal(calendarPlan)).toEqual({
      name: "Neck plan",
      schedule: {
        kind: "OneTime",
        date: "2026-12-10",
        timing: { kind: "AllDay" },
      },
      importance: "Moderate",
    });
    for (const plan of [
      frequencyPlan,
      {
        ...calendarPlan,
        data: {
          ...calendarPlan.data!,
          payload: {
            content: {
              schedule: { mode: "calendar", timeZone: "Asia/Shanghai" },
            },
          },
        },
      },
      { ...calendarPlan, data: null },
    ]) {
      expect(() => buildTaskProposal(plan)).toThrow(WriteClosureError);
    }
  });

  it("takes the first selected goal and never invents one", () => {
    expect(
      selectedGoalId({
        revision: 1,
        entities: [
          { kind: "task", id: "t1" },
          { kind: "goal", id: "g1" },
        ],
      }),
    ).toBe("g1");
    expect(selectedGoalId({ revision: 1, entities: [] })).toBeNull();
    expect(selectedGoalId(null)).toBeNull();
  });
});

describe("explicit plan confirmation", () => {
  it("proposes once, records the receipt, and returns the proposed state", async () => {
    const b = bridge();
    const result = await confirmTrainingPlan(b, calendarPlan, "goal-1");
    expect(result).toMatchObject({
      kind: "proposed",
      receipt: { id: "tp_abc" },
    });
    expect(b.getTaskProposal).toHaveBeenCalledWith({
      planId: "p1",
      planRevision: 5,
      operation: TASK_PROPOSAL_OPERATION,
    });
    expect(b.proposeTask).toHaveBeenCalledTimes(1);
    expect(b.recordTaskProposal).toHaveBeenCalledWith({
      planId: "p1",
      planRevision: 5,
      operation: TASK_PROPOSAL_OPERATION,
      sourceRevision: calendarPlan.source,
      receipt: expect.objectContaining({ name: "Neck plan" }),
    });
  });

  it("does not call the host again when a receipt already exists", async () => {
    const b = bridge({ getTaskProposal: vi.fn().mockResolvedValue(proposed) });
    const result = await confirmTrainingPlan(b, calendarPlan, null);
    expect(result).toMatchObject({ kind: "proposed" });
    expect(b.proposeTask).not.toHaveBeenCalled();
    expect(b.recordTaskProposal).not.toHaveBeenCalled();
  });

  it("leaves no receipt when the host proposal fails", async () => {
    const b = bridge({
      proposeTask: vi.fn().mockRejectedValue(new Error("host down")),
    });
    await expect(confirmTrainingPlan(b, calendarPlan, null)).rejects.toThrow(
      "host down",
    );
    expect(b.recordTaskProposal).not.toHaveBeenCalled();
  });

  it("links the latest confirmed assessment for a frequency-only plan", async () => {
    const b = bridge();
    const result = await confirmTrainingPlan(b, frequencyPlan, "goal-1");
    expect(result).toMatchObject({ kind: "linked", relation: { id: "rel-1" } });
    expect(b.proposeTask).not.toHaveBeenCalled();
    expect(b.getTaskProposal).not.toHaveBeenCalled();
    expect(b.linkGoalToAssessment).toHaveBeenCalledWith({
      subject: { type: "goal", id: "goal-1" },
      relationType: "references",
      object: {
        type: "external",
        pluginId: "bodysense.body",
        datasetId: "bodysense.body",
        objectType: "assessment",
        objectId: "a2",
      },
    });
  });

  it("fails closed without a plan, an assessment or a selected goal", async () => {
    await expect(
      confirmTrainingPlan(bridge(), { ...calendarPlan, data: null }, null),
    ).rejects.toMatchObject({ code: "plan_not_found" });
    await expect(
      confirmTrainingPlan(
        bridge({
          readAssessment: vi.fn().mockResolvedValue({
            ...assessment,
            data: null,
            status: "not_found",
          }),
        }),
        frequencyPlan,
        "goal-1",
      ),
    ).rejects.toMatchObject({ code: "assessment_not_found" });
    await expect(
      confirmTrainingPlan(bridge(), frequencyPlan, null),
    ).rejects.toMatchObject({ code: "goal_not_selected" });
  });

  it("links a displayed assessment to the current goal", async () => {
    const b = bridge();
    await expect(linkAssessmentToGoal(b, "goal-1", "a2")).resolves.toEqual(
      relation,
    );
    await expect(linkAssessmentToGoal(b, null, "a2")).rejects.toMatchObject({
      code: "goal_not_selected",
    });
  });
});
