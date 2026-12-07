import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EmbedBridge } from "./bridge";
import { FakeHost, HostFailure, connect, type HostCall } from "./testHost";

const BIN = process.env.BODYSENSE_KERNEL_BIN;
const SCHEMA = resolvePath(
  dirname(fileURLToPath(import.meta.url)),
  "../../../api/internal/localbody/schema.sql",
);
const CAPABILITIES: Record<string, string> = {
  "plugin.bodysense.body.summary": "bodysense_body_summary",
  "plugin.bodysense.body.assessment.get": "bodysense_assessment_get",
  "plugin.bodysense.body.training_plan.get": "bodysense_training_plan_get",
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
      {
        stdio: ["pipe", "pipe", "ignore"],
      },
    );
    const kernel = new Kernel(child);
    await kernel.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "bodysense-bridge-driver", version: "0" },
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

// Node 22 ships `node:sqlite` after Vite's builtin list, so load it at runtime.
async function openSqlite(specifier: "node:sqlite") {
  return (await import(
    /* @vite-ignore */ specifier
  )) as typeof import("node:sqlite");
}

async function seed(dataDir: string) {
  const { DatabaseSync } = await openSqlite("node:sqlite");
  const db = new DatabaseSync(path.join(dataDir, "body.sqlite"));
  const statements = [
    "INSERT INTO facts VALUES ('f1','{}','confirmed','2026-12-01T00:00:00Z',7)",
    "INSERT INTO facts VALUES ('f2','{}','confirmed','2026-12-02T00:00:00Z',8)",
    "INSERT INTO measurements VALUES ('m1','weight',70.5,'kg','2026-12-01T00:00:00Z',7,'manual')",
    "INSERT INTO measurements VALUES ('m2','height',175,'cm','2026-12-01T01:00:00Z',8,'manual')",
    "INSERT INTO episodes VALUES ('e1','{}','open',9)",
    "INSERT INTO episodes VALUES ('e2','{}','closed',10)",
    "INSERT INTO safety VALUES ('s1','{}',9)",
    "INSERT INTO safety VALUES ('s2','{}',10)",
    "INSERT INTO assessments VALUES ('a1','older summary','{\"k\":1}','user_confirmed','2026-11-01T00:00:00Z',11)",
    "INSERT INTO assessments VALUES ('a2','latest summary','{\"k\":2}','user_confirmed','2026-12-01T00:00:00Z',12)",
    "INSERT INTO assessments VALUES ('a3','draft summary','{}','draft','2026-12-05T00:00:00Z',13)",
    "INSERT INTO training_plans VALUES ('p1','plan one','{\"w\":1}','user_confirmed','active','2026-11-01T00:00:00Z',14)",
    "INSERT INTO training_plans VALUES ('p2','plan two','{\"w\":2}','user_confirmed','paused','2026-12-02T00:00:00Z',15)",
  ];
  for (const statement of statements) db.exec(statement);
  db.close();
}

async function openKernelDb(dataDir: string) {
  await mkdir(dataDir, { recursive: true });
  const { DatabaseSync } = await openSqlite("node:sqlite");
  const db = new DatabaseSync(path.join(dataDir, "body.sqlite"));
  db.exec(await readFile(SCHEMA, "utf8"));
  db.close();
}

const skip = BIN ? describe : describe.skip;

skip("bridge reads through the real kernel", () => {
  let root = "";
  let seeded: Kernel | undefined;
  let empty: Kernel | undefined;
  const open: Array<{ bridge: EmbedBridge; host: FakeHost }> = [];

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), "bodysense-driver-"));
    const seededData = path.join(root, "seeded", "data");
    const emptyData = path.join(root, "empty", "data");
    for (const dir of [seededData, emptyData]) {
      await openKernelDb(dir);
    }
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

  async function attach(kernel: Kernel) {
    const host = new FakeHost({
      onCall: ({ capability, input }: HostCall) => {
        const name = CAPABILITIES[capability];
        if (!name) {
          throw new HostFailure(
            "BRIDGE_TARGET_REJECTED",
            "Unavailable",
            "UNAVAILABLE",
          );
        }
        return kernel.tool(name, (input ?? {}) as Record<string, unknown>);
      },
    });
    const bridge = new EmbedBridge(() => {});
    open.push({ bridge, host });
    await connect(bridge, host);
    return bridge;
  }

  it("reports the seeded counts and revision", async () => {
    const summary = await (await attach(seeded!)).readBodySummary();
    expect(summary.status).toBe("available");
    expect(summary.revision).toBe(15);
    expect(summary.data.factCount).toBe(2);
    expect(summary.data.measurementCount).toBe(2);
    expect(summary.data.episodeCount).toBe(2);
    expect(summary.data.restrictionCount).toBe(2);
    expect(summary.data.assetsAvailable).toBe(false);
  }, 30000);

  it("reports an empty profile as empty", async () => {
    const summary = await (await attach(empty!)).readBodySummary();
    expect(summary.status).toBe("empty");
    expect(summary.revision).toBe(0);
    expect(summary.data.factCount).toBe(0);
  }, 30000);

  it("selects the latest confirmed assessment by default", async () => {
    const assessment = await (await attach(seeded!)).readAssessment();
    expect(assessment.status).toBe("user_confirmed");
    expect(assessment.data?.id).toBe("a2");
    expect(assessment.asOf).toBe("2026-12-01T00:00:00Z");
    expect(assessment.data?.payload).toEqual({ k: 2 });
  }, 30000);

  it("selects an assessment by id", async () => {
    const assessment = await (await attach(seeded!)).readAssessment("a1");
    expect(assessment.data?.id).toBe("a1");
  }, 30000);

  it("passes an unknown assessment through as not_found", async () => {
    const assessment = await (await attach(seeded!)).readAssessment("missing");
    expect(assessment.status).toBe("not_found");
    expect(assessment.revision).toBe(0);
    expect(assessment.data).toBeNull();
  }, 30000);

  it("selects the latest confirmed training plan by default", async () => {
    const plan = await (await attach(seeded!)).readTrainingPlan();
    expect(plan.data?.id).toBe("p2");
    expect(plan.data?.planStatus).toBe("paused");
  }, 30000);

  it("selects a training plan by id", async () => {
    const plan = await (await attach(seeded!)).readTrainingPlan("p1");
    expect(plan.data?.id).toBe("p1");
    expect(plan.data?.planStatus).toBe("active");
  }, 30000);

  it("passes an unknown training plan through as not_found", async () => {
    const plan = await (await attach(seeded!)).readTrainingPlan("missing");
    expect(plan).toMatchObject({
      status: "not_found",
      revision: 0,
      data: null,
    });
  }, 30000);

  it("fails loudly when the kernel is not running", async () => {
    const dataDir = path.join(root, "down", "data");
    await openKernelDb(dataDir);
    const dead = await Kernel.start(dataDir, path.join(root, "down", "assets"));
    dead.close();
    const bridge = await attach(dead);
    await expect(bridge.readBodySummary()).rejects.toMatchObject({
      code: "tool_call_failed",
      details: { code: "BRIDGE_TARGET_REJECTED" },
    });
  }, 30000);
});
