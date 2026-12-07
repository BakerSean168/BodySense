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
  PROPOSED_TASK_IMPORTANCE,
  WriteClosureError,
  confirmTrainingPlan,
  linkAssessmentToGoal,
  planScheduleView,
  selectedGoalId,
} from "./writeClosure";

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
      case "goal_not_selected":
        return "未选择目标：请先在 MemoFlow 中选择一个目标。";
      case "receipt_unavailable":
        return "提案回执不可用，请重试。";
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
}: {
  bridge: EmbedBridge;
  selection: SelectionSnapshot | null;
}) {
  const plan = useQuery({
    queryKey: ["bodysense", "write", "plan"],
    queryFn: () => bridge.readTrainingPlan(),
  });
  const assessment = useQuery({
    queryKey: ["bodysense", "write", "assessment"],
    queryFn: () => bridge.readAssessment(),
  });
  const [planAction, setPlanAction] = useState<PlanAction>({ status: "idle" });
  const [assessmentAction, setAssessmentAction] = useState<AssessmentAction>({
    status: "idle",
  });
  const goalId = selectedGoalId(selection);
  const schedule = plan.data ? planScheduleView(plan.data) : null;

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

  return (
    <section aria-labelledby="write-closure-title" className="mt-8 space-y-6">
      <h2 id="write-closure-title">确认与关联</h2>
      <article aria-labelledby="training-plan-confirm-title">
        <h3 id="training-plan-confirm-title">训练计划</h3>
        {plan.isPending && <p role="status">正在读取训练计划…</p>}
        {plan.isError && <p role="alert">训练计划读取失败。</p>}
        {plan.data && plan.data.status === "not_found" && (
          <p>暂无已确认的训练计划。</p>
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
                  任务重要性使用宿主默认「一般（{PROPOSED_TASK_IMPORTANCE}）」。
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
              <p role="alert">未选择目标：请先在 MemoFlow 中选择一个目标。</p>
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
            {planAction.status === "pending" && <p role="status">正在处理…</p>}
            {planAction.status === "error" && (
              <p role="alert">{planAction.message}</p>
            )}
            {planAction.status === "proposed" && (
              <p role="status">
                已提案（回执 {planAction.receipt.id}）。这不是已生成的任务；请在
                MemoFlow 侧确认。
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
      <article aria-labelledby="assessment-link-title">
        <h3 id="assessment-link-title">评估</h3>
        {assessment.isPending && <p role="status">正在读取评估…</p>}
        {assessment.isError && <p role="alert">评估读取失败。</p>}
        {assessment.data && assessment.data.status === "not_found" && (
          <p>暂无已确认的评估。</p>
        )}
        {assessment.data?.data && (
          <>
            <p>{assessment.data.data.summary}</p>
            <p>修订 {assessment.data.revision}</p>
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
          </>
        )}
      </article>
    </section>
  );
}
