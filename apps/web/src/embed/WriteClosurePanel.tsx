import {
  TrainingEmptyScene,
  TrainingWindowFrame,
} from "@/features/body-canvas/windows/training/TrainingPlanWindow";
import { DiagnosisWindowFrame } from "@/features/body-canvas/windows/diagnosis/DiagnosisWindow";
import {
  EmptyScene as DiagnosisEmptyScene,
  LoadingScene as DiagnosisLoadingScene,
} from "@/features/body-canvas/windows/diagnosis/DiagnosisOutcomeScenes";
import { WindowLoading } from "@/features/body-canvas/components/WindowLoading";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/Button";
import { BridgeError } from "./bridge";
import type {
  EmbedBridge,
  RelationDTO,
  SelectionSnapshot,
  TaskProposalReceipt,
} from "./bridge";
import {
  CONTEXT_WRITE_OPERATION,
  PROPOSED_TASK_IMPORTANCE,
  WriteClosureError,
  confirmAssessmentContext,
  confirmTrainingPlan,
  linkAssessmentToGoal,
  planScheduleView,
  selectedGoalId,
} from "./writeClosure";
import type { ContextWriteReceipt } from "./bridge";

type PlanAction =
  | { status: "idle" }
  | { status: "pending" }
  | { status: "proposed"; receipt: TaskProposalReceipt }
  | { status: "linked"; relation: RelationDTO }
  | { status: "error"; message: string };

type AssessmentAction =
  | { status: "idle" }
  | { status: "pending" }
  | { status: "linked"; relation: RelationDTO }
  | { status: "error"; message: string };

type ContextAction =
  | { status: "idle" }
  | { status: "pending" }
  | { status: "written"; receipt: ContextWriteReceipt }
  | { status: "error"; message: string };

function describeError(error: unknown): string {
  if (error instanceof WriteClosureError) {
    switch (error.code) {
      case "plan_not_found":
        return "没有可确认的已确认训练计划。";
      case "plan_schedule_unavailable":
        return "训练计划没有可用的具体日期，无法生成任务安排。";
      case "plan_not_schedulable":
        return "该计划未选择具体日期，不生成任务安排。";
      case "plan_name_unavailable":
        return "训练计划缺少标题，无法生成任务提案。";
      case "assessment_not_found":
        return "没有可关联的已确认评估。";
      case "assessment_summary_invalid":
        return "评估摘要为空或超出上下文写入上限（8000 字），未写入。";
      case "goal_not_selected":
        return "未选择目标：请先在 MemoFlow 中选择一个目标。";
      case "receipt_unavailable":
        return "提案回执不可用，请重试。";
      case "context_write_conflict":
        return "上下文版本已过期、请重新读取后确认。";
      case "context_revision_ahead":
        return "已有的上下文写入比当前评估更新，请重新读取后再确认。";
      case "context_receipt_unavailable":
        return "上下文写入回执不可用，请重试。";
    }
  }
  if (error instanceof BridgeError)
    return `与 MemoFlow 的调用失败（${error.code}${
      error.details ? ` / ${error.details.code}` : ""
    }）。`;
  return "操作失败，请重试。";
}

export function WriteClosurePanel({
  bridge,
  selection,
  section = "all",
}: {
  bridge: EmbedBridge;
  selection: SelectionSnapshot | null;
  section?: "all" | "training" | "assessment";
}) {
  const showTraining = section !== "assessment";
  const showAssessment = section !== "training";
  const plan = useQuery({
    queryKey: ["bodysense", "write", "plan"],
    queryFn: () => bridge.readTrainingPlan(),
    enabled: showTraining,
  });
  const assessment = useQuery({
    queryKey: ["bodysense", "write", "assessment"],
    queryFn: () => bridge.readAssessment(),
    enabled: showAssessment,
  });
  const [planAction, setPlanAction] = useState<PlanAction>({ status: "idle" });
  const [assessmentAction, setAssessmentAction] = useState<AssessmentAction>({
    status: "idle",
  });
  const [contextAction, setContextAction] = useState<ContextAction>({
    status: "idle",
  });
  const goalId = selectedGoalId(selection);
  const schedule = plan.data ? planScheduleView(plan.data) : null;
  const assessmentId = assessment.data?.data?.id;
  const contextReceipt = useQuery({
    queryKey: [
      "bodysense",
      "write",
      "context",
      assessmentId,
      assessment.data?.revision,
    ],
    enabled: showAssessment && Boolean(assessmentId),
    queryFn: () =>
      bridge.getContextWrite({
        objectType: "assessment",
        objectId: assessmentId as string,
        operation: CONTEXT_WRITE_OPERATION,
      }),
  });
  const recordedReceipt =
    contextReceipt.data?.status === "written" &&
    contextReceipt.data.data &&
    contextReceipt.data.data.domainRevision === assessment.data?.revision
      ? contextReceipt.data.data
      : null;
  const writtenReceipt =
    contextAction.status === "written"
      ? contextAction.receipt
      : recordedReceipt;

  const canConfirm =
    plan.data !== undefined &&
    plan.data.data !== null &&
    schedule !== null &&
    schedule.mode !== "unavailable" &&
    (schedule.mode === "calendar"
      ? schedule.earliestDate !== null
      : goalId !== null);

  const confirm = async () => {
    if (!plan.data) return;
    setPlanAction({ status: "pending" });
    try {
      const result = await confirmTrainingPlan(bridge, plan.data, goalId);
      setPlanAction(
        result.kind === "proposed"
          ? { status: "proposed", receipt: result.receipt }
          : { status: "linked", relation: result.relation },
      );
    } catch (error) {
      setPlanAction({ status: "error", message: describeError(error) });
    }
  };

  const linkAssessment = async () => {
    if (!goalId || !assessment.data?.data) return;
    setAssessmentAction({ status: "pending" });
    try {
      const relation = await linkAssessmentToGoal(
        bridge,
        goalId,
        assessment.data.data.id,
      );
      setAssessmentAction({ status: "linked", relation });
    } catch (error) {
      setAssessmentAction({ status: "error", message: describeError(error) });
    }
  };

  const confirmContext = async () => {
    if (!assessment.data) return;
    setContextAction({ status: "pending" });
    try {
      const result = await confirmAssessmentContext(bridge, assessment.data);
      setContextAction({ status: "written", receipt: result.receipt });
      void contextReceipt.refetch();
    } catch (error) {
      setContextAction({ status: "error", message: describeError(error) });
    }
  };

  return (
    <section aria-label="确认与关联" className="body-plugin-closure">
      {section === "all" && <h2>确认与关联</h2>}
      {showTraining && (
        <TrainingWindowFrame
          scene={
            plan.isPending
              ? "loading"
              : plan.isError
                ? "error"
                : plan.data?.data
                  ? "accepted"
                  : "empty"
          }
        >
          <article className="body-plugin-document">
            {plan.isPending && <WindowLoading label="正在读取训练计划" />}
            {plan.isError && (
              <div role="alert">
                <p>训练计划读取失败。</p>
                <button
                  type="button"
                  className="body-plugin-secondary"
                  onClick={() => void plan.refetch()}
                >
                  重试
                </button>
              </div>
            )}
            {plan.data && plan.data.status === "not_found" && (
              <TrainingEmptyScene description="暂无已确认的训练计划。" />
            )}
            {plan.data?.data && (
              <>
                <p>{plan.data.data.summary}</p>
                <p>
                  修订 {plan.data.revision} · {plan.data.data.planStatus ?? ""}
                </p>
                {schedule?.mode === "frequency_only" && (
                  <>
                    <p>计划模式：按频率（未选择具体日期）</p>
                    <p>
                      该计划未选择具体日期，本次只把最近一次已确认评估关联到当前目标，
                      不生成任务安排。
                    </p>
                  </>
                )}
                {schedule?.mode === "calendar" && (
                  <>
                    <p>计划模式：日历</p>
                    <p>
                      最早日期：{schedule.earliestDate ?? "无"} · 共{" "}
                      {schedule.occurrenceCount} 个计划日
                    </p>
                    <p>
                      任务重要性使用宿主默认「一般（{PROPOSED_TASK_IMPORTANCE}
                      ）」。
                    </p>
                    <p>
                      本次提交的是<strong>提案</strong>，不是已生成的任务；需在
                      MemoFlow 侧确认后才会生成任务。
                    </p>
                  </>
                )}
                {schedule?.mode === "unavailable" && (
                  <p role="alert">训练计划缺少可解析的日程，无法确认。</p>
                )}
                {schedule?.mode === "frequency_only" && !goalId && (
                  <p role="alert">
                    未选择目标：请先在 MemoFlow 中选择一个目标。
                  </p>
                )}
                <Button
                  type="button"
                  disabled={!canConfirm || planAction.status === "pending"}
                  onClick={() => void confirm()}
                >
                  {schedule?.mode === "frequency_only"
                    ? "关联到当前目标（不生成任务安排）"
                    : "确认并生成任务安排"}
                </Button>
                {planAction.status === "pending" && (
                  <p role="status">正在处理…</p>
                )}
                {planAction.status === "error" && (
                  <p role="alert">{planAction.message}</p>
                )}
                {planAction.status === "proposed" && (
                  <p role="status">
                    已提案（回执 {planAction.receipt.id}
                    ）。这不是已生成的任务；请在 MemoFlow 侧确认。
                  </p>
                )}
                {planAction.status === "linked" && (
                  <p role="status">
                    已关联当前目标与最近一次已确认评估（关系{" "}
                    {planAction.relation.id}）。
                  </p>
                )}
              </>
            )}
          </article>
        </TrainingWindowFrame>
      )}
      {showAssessment && (
        <DiagnosisWindowFrame>
          <article className="body-plugin-document">
            {assessment.isPending && <DiagnosisLoadingScene />}
            {assessment.isError && (
              <div role="alert">
                <p>评估读取失败。</p>
                <button
                  type="button"
                  className="body-plugin-secondary"
                  onClick={() => void assessment.refetch()}
                >
                  重试
                </button>
              </div>
            )}
            {assessment.data && assessment.data.status === "not_found" && (
              <DiagnosisEmptyScene description="暂无已确认的评估，无法写入上下文。" />
            )}
            {assessment.data?.data && (
              <>
                <p>{assessment.data.data.summary}</p>
                <p>修订 {assessment.data.revision}</p>
                <p>观察时间 {assessment.data.asOf}</p>
                {!goalId && (
                  <p role="status">
                    未选择目标，关联按钮已禁用。请先在 MemoFlow 中选择一个目标。
                  </p>
                )}
                <Button
                  type="button"
                  disabled={
                    !goalId ||
                    assessmentAction.status === "pending" ||
                    !assessment.data.data
                  }
                  onClick={() => void linkAssessment()}
                >
                  关联到当前目标
                </Button>
                {assessmentAction.status === "pending" && (
                  <p role="status">正在关联…</p>
                )}
                {assessmentAction.status === "error" && (
                  <p role="alert">{assessmentAction.message}</p>
                )}
                {assessmentAction.status === "linked" && (
                  <p role="status">
                    已关联到当前目标（关系 {assessmentAction.relation.id}）。
                  </p>
                )}
                <div className="space-y-2 border-t pt-4">
                  <p>
                    确认后，本次评估摘要会原样写入 daily 上下文（保留约 90
                    天）。
                  </p>
                  <Button
                    type="button"
                    disabled={
                      !assessment.data.data ||
                      contextAction.status === "pending" ||
                      writtenReceipt !== null
                    }
                    onClick={() => void confirmContext()}
                  >
                    确认并写入上下文
                  </Button>
                  {contextAction.status === "pending" && (
                    <p role="status">正在写入上下文…</p>
                  )}
                  {contextAction.status === "error" && (
                    <p role="alert">{contextAction.message}</p>
                  )}
                  {writtenReceipt && (
                    <p role="status">
                      已写入上下文（宿主版本 {writtenReceipt.hostRevision} ·
                      来源 {writtenReceipt.sourceRef} · 层{" "}
                      {writtenReceipt.receipt.layer}
                      ）。
                    </p>
                  )}
                </div>
              </>
            )}
          </article>
        </DiagnosisWindowFrame>
      )}
    </section>
  );
}
