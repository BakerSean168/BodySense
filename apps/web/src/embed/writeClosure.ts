import { z } from "zod";
import type {
  AssessmentRelationInput,
  BodyDocument,
  EmbedBridge,
  RelationDTO,
  SelectionSnapshot,
  TaskPlanProposalInput,
  TaskProposalReceipt,
} from "./bridge";

// User ruling 2026-12-07: use the host UI's default importance for tasks this
// plugin proposes; the confirmation surface states it explicitly.
export const PROPOSED_TASK_IMPORTANCE = "Moderate" as const;
export const TASK_PROPOSAL_OPERATION = "task.propose";

export type WriteClosureErrorCode =
  | "plan_not_found"
  | "plan_schedule_unavailable"
  | "plan_not_schedulable"
  | "plan_name_unavailable"
  | "assessment_not_found"
  | "goal_not_selected"
  | "receipt_unavailable";

export class WriteClosureError extends Error {
  constructor(readonly code: WriteClosureErrorCode) {
    super(code);
    this.name = "WriteClosureError";
  }
}

const PlanSchedulePayload = z
  .object({
    mode: z.enum(["calendar", "frequency_only"]),
    timeZone: z.string().optional(),
    occurrences: z
      .array(
        z
          .object({
            occurrenceId: z.string().min(1),
            templateId: z.string().min(1),
            localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();
type PlanSchedulePayload = z.infer<typeof PlanSchedulePayload>;

export type PlanScheduleView =
  | {
      mode: "calendar" | "frequency_only";
      occurrenceCount: number;
      earliestDate: string | null;
    }
  | { mode: "unavailable" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function payloadObject(plan: BodyDocument): Record<string, unknown> | null {
  const payload = plan.data?.payload;
  return isRecord(payload) ? payload : null;
}

function readPlanSchedule(plan: BodyDocument): PlanSchedulePayload {
  const payload = payloadObject(plan);
  if (!payload) throw new WriteClosureError("plan_schedule_unavailable");
  const content = payload.content;
  const raw =
    (content && typeof content === "object"
      ? (content as { schedule?: unknown }).schedule
      : undefined) ?? payload.schedule;
  const parsed = PlanSchedulePayload.safeParse(raw);
  if (!parsed.success) throw new WriteClosureError("plan_schedule_unavailable");
  return parsed.data;
}

function earliestDate(schedule: PlanSchedulePayload): string | null {
  const dates = (schedule.occurrences ?? [])
    .map((occurrence) => occurrence.localDate)
    .toSorted();
  return dates[0] ?? null;
}

// A read-only view for the confirmation surface; it never throws on missing
// payload so the UI can explain the state instead of rendering a failure.
export function planScheduleView(plan: BodyDocument): PlanScheduleView {
  if (!plan.data) return { mode: "unavailable" };
  try {
    const schedule = readPlanSchedule(plan);
    return {
      mode: schedule.mode,
      occurrenceCount: schedule.occurrences?.length ?? 0,
      earliestDate:
        schedule.mode === "calendar" ? earliestDate(schedule) : null,
    };
  } catch {
    return { mode: "unavailable" };
  }
}

// Only calendar plans with a concrete occurrence become a task proposal. The
// user ruling keeps frequency_only plans out of task scheduling entirely.
export function buildTaskProposal(plan: BodyDocument): TaskPlanProposalInput {
  if (!plan.data) throw new WriteClosureError("plan_not_found");
  const schedule = readPlanSchedule(plan);
  if (schedule.mode !== "calendar")
    throw new WriteClosureError("plan_not_schedulable");
  const date = earliestDate(schedule);
  if (!date) throw new WriteClosureError("plan_schedule_unavailable");
  const name = plan.data.summary.trim();
  if (!name) throw new WriteClosureError("plan_name_unavailable");
  return {
    name,
    schedule: { kind: "OneTime", date, timing: { kind: "AllDay" } },
    importance: PROPOSED_TASK_IMPORTANCE,
  };
}

export function selectedGoalId(
  selection: SelectionSnapshot | null,
): string | null {
  const goal = selection?.entities.find((entity) => entity.kind === "goal");
  return goal?.id ?? null;
}

export function assessmentRelation(
  goalId: string,
  assessmentId: string,
): AssessmentRelationInput {
  return {
    subject: { type: "goal", id: goalId },
    relationType: "references",
    object: {
      type: "external",
      pluginId: "bodysense.body",
      datasetId: "bodysense.body",
      objectType: "assessment",
      objectId: assessmentId,
    },
  };
}

export async function linkAssessmentToGoal(
  bridge: EmbedBridge,
  goalId: string | null,
  assessmentId: string,
): Promise<RelationDTO> {
  if (!goalId) throw new WriteClosureError("goal_not_selected");
  return bridge.linkGoalToAssessment(assessmentRelation(goalId, assessmentId));
}

export async function linkLatestAssessmentToGoal(
  bridge: EmbedBridge,
  goalId: string | null,
): Promise<RelationDTO> {
  if (!goalId) throw new WriteClosureError("goal_not_selected");
  const assessment = await bridge.readAssessment();
  if (assessment.status !== "user_confirmed" || !assessment.data)
    throw new WriteClosureError("assessment_not_found");
  return linkAssessmentToGoal(bridge, goalId, assessment.data.id);
}

export type PlanConfirmation =
  | { kind: "proposed"; receipt: TaskProposalReceipt }
  | { kind: "linked"; relation: RelationDTO };

// Explicit user confirmation only. The outbox is checked first; a recorded
// receipt short-circuits without calling the host again. A failed host proposal
// never writes a receipt, so a later click can retry.
export async function confirmTrainingPlan(
  bridge: EmbedBridge,
  plan: BodyDocument,
  goalId: string | null,
): Promise<PlanConfirmation> {
  if (!plan.data) throw new WriteClosureError("plan_not_found");
  const schedule = readPlanSchedule(plan);
  if (schedule.mode === "frequency_only") {
    return {
      kind: "linked",
      relation: await linkLatestAssessmentToGoal(bridge, goalId),
    };
  }
  const key = {
    planId: plan.data.id,
    planRevision: plan.revision,
    operation: TASK_PROPOSAL_OPERATION,
  };
  const existing = await bridge.getTaskProposal(key);
  if (existing.status === "proposed") {
    if (!existing.data) throw new WriteClosureError("receipt_unavailable");
    return { kind: "proposed", receipt: existing.data };
  }
  const proposal = await bridge.proposeTask(buildTaskProposal(plan));
  const recorded = await bridge.recordTaskProposal({
    ...key,
    sourceRevision: plan.source,
    receipt: proposal,
  });
  if (!recorded.data) throw new WriteClosureError("receipt_unavailable");
  return { kind: "proposed", receipt: recorded.data };
}
