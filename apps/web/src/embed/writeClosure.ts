import { z } from "zod";
import { BridgeError } from "./bridge";
import type {
  AssessmentRelationInput,
  BodyDocument,
  ContextWriteReceipt,
  EmbedBridge,
  RelationDTO,
  SelectionSnapshot,
  TaskPlanProposalInput,
  TaskProposalReceipt,
  WriteOwnContextInput,
} from "./bridge";

// User ruling 2026-12-07: use the host UI's default importance for tasks this
// plugin proposes; the confirmation surface states it explicitly.
export const PROPOSED_TASK_IMPORTANCE = "Moderate" as const;
export const TASK_PROPOSAL_OPERATION = "task.propose";
// The daily layer keeps a 90-day window; digest is the long-term summary layer
// and is intentionally not written by this slice.
export const CONTEXT_WRITE_OPERATION = "context.write";
export const CONTEXT_WRITE_LAYER = "daily" as const;
export const CONTEXT_SUMMARY_LIMIT = 8000;

export type WriteClosureErrorCode =
  | "plan_not_found"
  | "plan_schedule_unavailable"
  | "plan_not_schedulable"
  | "plan_name_unavailable"
  | "assessment_not_found"
  | "assessment_summary_invalid"
  | "goal_not_selected"
  | "receipt_unavailable"
  | "context_write_conflict"
  | "context_revision_ahead"
  | "context_receipt_unavailable";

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

// Only a confirmed assessment can become a context document. The summary is
// taken verbatim from the kernel projection: no payload merge, no rewriting.
export function buildAssessmentContextWrite(
  assessment: BodyDocument,
  baseHostRevision: string | null,
): WriteOwnContextInput {
  if (!assessment.data || assessment.status !== "user_confirmed")
    throw new WriteClosureError("assessment_not_found");
  const summary = assessment.data.summary;
  if (summary.length === 0 || summary.length > CONTEXT_SUMMARY_LIMIT)
    throw new WriteClosureError("assessment_summary_invalid");
  const objectId = assessment.data.id;
  return {
    datasetId: "bodysense.body",
    objectType: "assessment",
    objectId,
    revision: baseHostRevision,
    status: "user_confirmed",
    sourceRef: `assessment:${objectId}`,
    observedAt: assessment.asOf,
    layer: CONTEXT_WRITE_LAYER,
    summary,
  };
}

export type AssessmentContextWrite = {
  kind: "written";
  receipt: ContextWriteReceipt;
  /** False when a receipt for this revision already existed. */
  wrote: boolean;
};

// Explicit user confirmation only. The kernel outbox is checked first: a
// receipt for the displayed domain revision short-circuits without calling the
// host; an older receipt supplies the host-minted revision for the update
// write. A failed or conflicting host write never records a receipt.
export async function confirmAssessmentContext(
  bridge: EmbedBridge,
  assessment: BodyDocument,
): Promise<AssessmentContextWrite> {
  if (!assessment.data || assessment.status !== "user_confirmed")
    throw new WriteClosureError("assessment_not_found");
  const objectId = assessment.data.id;
  const latest = await bridge.getContextWrite({
    objectType: "assessment",
    objectId,
    operation: CONTEXT_WRITE_OPERATION,
  });
  let baseHostRevision: string | null = null;
  if (latest.status === "written" && latest.data) {
    if (latest.data.domainRevision === assessment.revision) {
      return { kind: "written", receipt: latest.data, wrote: false };
    }
    if (latest.data.domainRevision > assessment.revision) {
      // A newer receipt exists than the projection being confirmed; using it
      // as an update base would silently move backwards.
      throw new WriteClosureError("context_revision_ahead");
    }
    baseHostRevision = latest.data.hostRevision;
  }
  const input = buildAssessmentContextWrite(assessment, baseHostRevision);
  let written;
  try {
    written = await bridge.writeOwnContext(input);
  } catch (error) {
    if (
      error instanceof BridgeError &&
      error.code === "tool_call_failed" &&
      error.details?.details === "CONFLICT"
    ) {
      throw new WriteClosureError("context_write_conflict");
    }
    throw error;
  }
  const recorded = await bridge.recordContextWrite({
    objectType: "assessment",
    objectId,
    domainRevision: assessment.revision,
    operation: CONTEXT_WRITE_OPERATION,
    sourceRef: input.sourceRef,
    hostRevision: written.revision,
    receipt: written,
  });
  if (recorded.status !== "written" || !recorded.data)
    throw new WriteClosureError("context_receipt_unavailable");
  return { kind: "written", receipt: recorded.data, wrote: true };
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
