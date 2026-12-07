import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EmbedBridge } from "./bridge";
import type { SelectionSnapshot } from "./bridge";
import { FakeHost, HostFailure, connect, type HostCall } from "./testHost";
import {
  TASK_PROPOSAL_OPERATION,
  confirmTrainingPlan,
  linkAssessmentToGoal,
  linkLatestAssessmentToGoal,
  selectedGoalId,
} from "./writeClosure";

const BIN = process.env.BODYSENSE_KERNEL_BIN;
const SCHEMA = resolvePath(
  dirname(fileURLToPath(import.meta.url)),
  "../../../api/internal/localbody/schema.sql",
);
const CAPABILITIES: Record<string, string> = {
  "plugin.bodysense.body.summary": "bodysense_body_summary",
  "plugin.bodysense.body.assessment.get": "bodysense_assessment_get",
  "plugin.bodysense.body.training_plan.get": "bodysense_training_plan_get",
  "plugin.bodysense.body.task_proposal.get": "bodysense_task_proposal_get",
  "plugin.bodysense.body.task_proposal.record":
    "bodysense_task_proposal_record",
};

type JsonRpc = {
  id?: number;
  result?: {
    isError?: boolean;
    content?: Array<{ text?: string }>;
    structuredContent?: unknown;
  };
  error?: unknown;
};

class Kernel {
  private buffer = "";
  private nextId = 1;
  private closed = false;
  private readonly pending = new Map<number, (message: JsonRpc) => void>();

  private constructor(private readonly child: ChildProcess) {
    child.stdout!.setEncoding("utf8");
    child.stdout!.on("data", (chunk: string) => this.onData(chunk));
    child.stdin!.on("error", () => {});
  }

  static async start(dataDir: string, assetsDir: string): Promise<Kernel> {
    if (!BIN) throw new Error("BODYSENSE_KERNEL_BIN is required");
    const child = spawn(
      BIN,
      ["--data-dir", dataDir, "--assets-dir", assetsDir],
      { stdio: ["pipe", "pipe", "ignore"] },
    );
    const kernel = new Kernel(child);
    await kernel.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "bodysense-write-closure-driver", version: "0" },
    });
    kernel.notify("notifications/initialized", {});
    return kernel;
  }

  async tool(name: string, args: Record<string, unknown>): Promise<unknown> {
    const result = (await this.request("tools/call", {
      name,
      arguments: args,
    })) as NonNullable<JsonRpc["result"]>;
    if (result.isError) throw new Error(JSON.stringify(result.content));
    if (result.structuredContent !== undefined) return result.structuredContent;
    return JSON.parse(result.content?.[0]?.text ?? "null");
  }

  close() {
    this.closed = true;
    this.child.stdin?.end();
    this.child.kill();
  }

  private notify(method: string, params: unknown) {
    this.child.stdin?.write(
      JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n",
    );
  }

  private request(method: string, params: unknown): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error("kernel stopped"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, (message) => {
        if (message.error) reject(new Error(JSON.stringify(message.error)));
        else resolve(message.result);
      });
      this.child.stdin?.write(
        JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n",
      );
    });
  }

  private onData(chunk: string) {
    this.buffer += chunk;
    let index = this.buffer.indexOf("\n");
    while (index >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (line) {
        const message = JSON.parse(line) as JsonRpc;
        if (message.id !== undefined) {
          this.pending.get(message.id)?.(message);
          this.pending.delete(message.id);
        }
      }
      index = this.buffer.indexOf("\n");
    }
  }
}

async function openSqlite(specifier: "node:sqlite") {
  return (await import(
    /* @vite-ignore */ specifier
  )) as typeof import("node:sqlite");
}

type Seeded = {
  plan: string;
  summary: string;
  mode: "calendar" | "frequency_only";
  occurrences?: Array<{
    occurrenceId: string;
    templateId: string;
    localDate: string;
  }>;
  revision: number;
};

const PLANS: Seeded[] = [
  {
    plan: "p1",
    summary: "Neck plan",
    mode: "calendar",
    occurrences: [
      { occurrenceId: "o2", templateId: "t1", localDate: "2026-12-12" },
      { occurrenceId: "o1", templateId: "t1", localDate: "2026-12-10" },
    ],
    revision: 5,
  },
  {
    plan: "p4",
    summary: "Shoulder plan",
    mode: "calendar",
    occurrences: [
      { occurrenceId: "o3", templateId: "t1", localDate: "2026-12-15" },
    ],
    revision: 8,
  },
  {
    plan: "p5",
    summary: "Walk plan",
    mode: "frequency_only",
    revision: 9,
  },
];

async function seed(dataDir: string) {
  await mkdir(dataDir, { recursive: true });
  const { DatabaseSync } = await openSqlite("node:sqlite");
  const db = new DatabaseSync(path.join(dataDir, "body.sqlite"));
  db.exec(await readFile(SCHEMA, "utf8"));
  const insertPlan = db.prepare(
    "INSERT INTO training_plans VALUES (?,?,?,?,?,?,?)",
  );
  for (const plan of PLANS) {
    const payload = JSON.stringify({
      content: {
        schedule:
          plan.mode === "calendar"
            ? {
                mode: "calendar",
                timeZone: "Asia/Shanghai",
                occurrences: plan.occurrences,
              }
            : { mode: "frequency_only" },
      },
    });
    insertPlan.run(
      plan.plan,
      plan.summary,
      payload,
      "user_confirmed",
      "active",
      "2026-12-05T00:00:00Z",
      plan.revision,
    );
  }
  insertPlan.run(
    "draft-plan",
    "Draft plan",
    JSON.stringify({ content: { schedule: { mode: "frequency_only" } } }),
    "draft",
    "active",
    "2026-12-06T00:00:00Z",
    10,
  );
  db.exec(
    "INSERT INTO assessments VALUES ('a1','older assessment','{}','user_confirmed','2026-11-01T00:00:00Z',11)",
  );
  db.exec(
    "INSERT INTO assessments VALUES ('a2','latest assessment','{}','user_confirmed','2026-12-01T00:00:00Z',12)",
  );
  db.exec(
    "INSERT INTO assessments VALUES ('a3','draft assessment','{}','draft','2026-12-05T00:00:00Z',13)",
  );
  db.close();
}

async function outboxCount(dataDir: string, planId: string) {
  const { DatabaseSync } = await openSqlite("node:sqlite");
  const db = new DatabaseSync(path.join(dataDir, "body.sqlite"), {
    readOnly: true,
  });
  const row = db
    .prepare("SELECT count(*) AS n FROM task_proposal_outbox WHERE plan_id=?")
    .get(planId) as { n: number } | undefined;
  db.close();
  return row?.n ?? -1;
}

const GOAL_SELECTION: SelectionSnapshot = {
  revision: 7,
  entities: [{ kind: "goal", id: "goal-1", label: "Goal" }],
};

type Driver = {
  bridge: EmbedBridge;
  host: FakeHost;
  proposeCalls: Array<Record<string, unknown>>;
  relationCalls: Array<Record<string, unknown>>;
  failNextPropose: { value: boolean };
};

const skip = BIN ? describe : describe.skip;

skip("write closure through the real kernel", () => {
  let root = "";
  let seededData = "";
  let seeded: Kernel | undefined;
  let empty: Kernel | undefined;
  const open: Array<{ bridge: EmbedBridge; host: FakeHost }> = [];

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), "bodysense-write-driver-"));
    seededData = path.join(root, "seeded", "data");
    const emptyData = path.join(root, "empty", "data");
    await mkdir(emptyData, { recursive: true });
    await seed(seededData);
    seeded = await Kernel.start(
      seededData,
      path.join(root, "seeded", "assets"),
    );
    empty = await Kernel.start(emptyData, path.join(root, "empty", "assets"));
  }, 30000);

  afterAll(async () => {
    for (const { bridge, host } of open) {
      bridge.dispose();
      host.restore();
    }
    seeded?.close();
    empty?.close();
    if (root) await rm(root, { recursive: true, force: true });
  });

  async function attach(kernel: Kernel): Promise<Driver> {
    const proposeCalls: Array<Record<string, unknown>> = [];
    const relationCalls: Array<Record<string, unknown>> = [];
    const failNextPropose = { value: false };
    const host = new FakeHost({
      onCall: (call: HostCall) => {
        if (call.capability === "memoflow.task.propose") {
          if (failNextPropose.value) {
            failNextPropose.value = false;
            throw new HostFailure(
              "BRIDGE_TARGET_REJECTED",
              "Unavailable",
              "UNAVAILABLE",
            );
          }
          const input = (call.input ?? {}) as Record<string, unknown>;
          proposeCalls.push(input);
          return input;
        }
        if (call.capability === "memoflow.relation.link:selected") {
          const input = (call.input ?? {}) as Record<string, unknown>;
          relationCalls.push(input);
          return {
            id: `rel-${relationCalls.length}`,
            subject: input.subject,
            relationType: input.relationType,
            object: input.object,
            createdAt: 1765000000000,
          };
        }
        const tool = CAPABILITIES[call.capability];
        if (!tool) {
          throw new HostFailure(
            "BRIDGE_TARGET_REJECTED",
            "Unavailable",
            "UNAVAILABLE",
          );
        }
        return kernel.tool(tool, (call.input ?? {}) as Record<string, unknown>);
      },
      hostContext: () => ({
        plugin: { id: "bodysense.body", version: "0.1.0" },
        capabilities: ["goal.read:selected"],
        datasets: [
          {
            id: "bodysense.body",
            objectTypes: ["assessment"],
            layers: ["daily"],
          },
        ],
        selection: GOAL_SELECTION,
      }),
    });
    const bridge = new EmbedBridge(() => {});
    open.push({ bridge, host });
    await connect(bridge, host);
    return { bridge, host, proposeCalls, relationCalls, failNextPropose };
  }

  it("proposes once per plan revision and returns the recorded receipt twice", async () => {
    const driver = await attach(seeded!);
    const context = await driver.bridge.readHostContext();
    const goalId = selectedGoalId(context.selection);
    expect(goalId).toBe("goal-1");
    const plan = await driver.bridge.readTrainingPlan("p1");
    expect(plan.data?.id).toBe("p1");

    const first = await confirmTrainingPlan(driver.bridge, plan, goalId);
    expect(first.kind).toBe("proposed");
    if (first.kind !== "proposed") throw new Error("unreachable");
    expect(first.receipt.planId).toBe("p1");
    expect(first.receipt.planRevision).toBe(5);
    expect(first.receipt.operation).toBe(TASK_PROPOSAL_OPERATION);
    expect(driver.proposeCalls).toHaveLength(1);
    expect(driver.proposeCalls[0]).toEqual({
      name: "Neck plan",
      schedule: {
        kind: "OneTime",
        date: "2026-12-10",
        timing: { kind: "AllDay" },
      },
      importance: "Moderate",
    });

    const second = await confirmTrainingPlan(driver.bridge, plan, goalId);
    expect(second.kind).toBe("proposed");
    if (second.kind !== "proposed") throw new Error("unreachable");
    expect(second.receipt.id).toBe(first.receipt.id);
    expect(driver.proposeCalls).toHaveLength(1);
    expect(await outboxCount(seededData, "p1")).toBe(1);
  }, 30000);

  it("records no receipt after a failed proposal and retries successfully", async () => {
    const driver = await attach(seeded!);
    const plan = await driver.bridge.readTrainingPlan("p4");
    driver.failNextPropose.value = true;

    await expect(
      confirmTrainingPlan(driver.bridge, plan, "goal-1"),
    ).rejects.toMatchObject({
      code: "tool_call_failed",
    });
    expect(await outboxCount(seededData, "p4")).toBe(0);

    const retry = await confirmTrainingPlan(driver.bridge, plan, "goal-1");
    expect(retry.kind).toBe("proposed");
    expect(driver.proposeCalls).toHaveLength(1);
    expect(await outboxCount(seededData, "p4")).toBe(1);
  }, 30000);

  it("links a frequency-only plan to the selected goal without proposing", async () => {
    const driver = await attach(seeded!);
    const context = await driver.bridge.readHostContext();
    const goalId = selectedGoalId(context.selection);
    const plan = await driver.bridge.readTrainingPlan("p5");

    const result = await confirmTrainingPlan(driver.bridge, plan, goalId);
    expect(result.kind).toBe("linked");
    if (result.kind !== "linked") throw new Error("unreachable");
    expect(result.relation.id).toBe("rel-1");
    expect(driver.proposeCalls).toHaveLength(0);
    expect(driver.relationCalls).toHaveLength(1);
    expect(driver.relationCalls[0]).toEqual({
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
  }, 30000);

  it("links the assessment view to the current goal and refuses without one", async () => {
    const driver = await attach(seeded!);
    const relation = await linkAssessmentToGoal(driver.bridge, "goal-1", "a1");
    expect(relation.object).toMatchObject({ type: "external", objectId: "a1" });
    expect(driver.relationCalls).toHaveLength(1);

    await expect(
      linkAssessmentToGoal(driver.bridge, null, "a1"),
    ).rejects.toMatchObject({ code: "goal_not_selected" });
    expect(driver.relationCalls).toHaveLength(1);
  }, 30000);

  it("returns explicit not-found results instead of silently empty data", async () => {
    const driver = await attach(seeded!);
    const plan = await driver.bridge.readTrainingPlan("missing");
    expect(plan).toMatchObject({
      status: "not_found",
      revision: 0,
      data: null,
    });
    await expect(
      confirmTrainingPlan(driver.bridge, plan, "goal-1"),
    ).rejects.toMatchObject({ code: "plan_not_found" });
    expect(driver.proposeCalls).toHaveLength(0);

    const assessment = await driver.bridge.readAssessment("missing");
    expect(assessment).toMatchObject({
      status: "not_found",
      revision: 0,
      data: null,
    });

    const emptyDriver = await attach(empty!);
    await expect(
      linkLatestAssessmentToGoal(emptyDriver.bridge, "goal-1"),
    ).rejects.toMatchObject({ code: "assessment_not_found" });
    expect(emptyDriver.relationCalls).toHaveLength(0);
  }, 30000);
});
