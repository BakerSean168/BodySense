import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ContextDocument } from "./bridge";
import { BridgeError, EmbedBridge } from "./bridge";
import { FakeHost, HostFailure, connect, type HostCall } from "./testHost";
import {
  CONTEXT_WRITE_OPERATION,
  confirmAssessmentContext,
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
  "plugin.bodysense.body.context_write.get": "bodysense_context_write_get",
  "plugin.bodysense.body.context_write.record":
    "bodysense_context_write_record",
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
      clientInfo: { name: "bodysense-context-driver", version: "0" },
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

type AssessmentSeed = {
  id: string;
  summary: string;
  status: "user_confirmed" | "draft";
  observedAt: string;
  revision: number;
};

const ASSESSMENTS: AssessmentSeed[] = [
  {
    id: "a1",
    summary: "first assessment",
    status: "user_confirmed",
    observedAt: "2026-12-01T00:00:00Z",
    revision: 12,
  },
  {
    id: "a2",
    summary: "latest assessment",
    status: "user_confirmed",
    observedAt: "2026-12-02T00:00:00Z",
    revision: 20,
  },
  {
    id: "d1",
    summary: "draft assessment",
    status: "draft",
    observedAt: "2026-12-03T00:00:00Z",
    revision: 30,
  },
];

async function seed(dataDir: string) {
  await mkdir(dataDir, { recursive: true });
  const { DatabaseSync } = await openSqlite("node:sqlite");
  const db = new DatabaseSync(path.join(dataDir, "body.sqlite"), {
    timeout: 5000,
  });
  db.exec(await readFile(SCHEMA, "utf8"));
  const insert = db.prepare("INSERT INTO assessments VALUES (?,?,?,?,?,?)");
  for (const a of ASSESSMENTS) {
    insert.run(a.id, a.summary, "{}", a.status, a.observedAt, a.revision);
  }
  db.close();
}

async function advanceAssessment(
  dataDir: string,
  id: string,
  next: { summary: string; observedAt: string; revision: number },
) {
  const { DatabaseSync } = await openSqlite("node:sqlite");
  const db = new DatabaseSync(path.join(dataDir, "body.sqlite"), {
    timeout: 5000,
  });
  db.prepare(
    "UPDATE assessments SET summary=?, observed_at=?, revision=? WHERE id=?",
  ).run(next.summary, next.observedAt, next.revision, id);
  db.close();
}

async function outboxRows(dataDir: string, objectId: string) {
  const { DatabaseSync } = await openSqlite("node:sqlite");
  const db = new DatabaseSync(path.join(dataDir, "body.sqlite"), {
    readOnly: true,
    timeout: 5000,
  });
  const rows = db
    .prepare(
      "SELECT domain_revision, host_revision FROM context_write_outbox WHERE object_type='assessment' AND object_id=? ORDER BY domain_revision",
    )
    .all(objectId) as Array<{
    domain_revision: number;
    host_revision: string;
  }>;
  db.close();
  return rows;
}

// Minimal host for `memoflow.context.write:own`. It mints a 64-char lowercase
// hex revision, rejects a stale expected revision with CONFLICT, writes the
// frontmatter + body to disk, and indexes the body for search.
class ContextHost {
  readonly writes: Array<Record<string, unknown>> = [];
  readonly docs = new Map<
    string,
    { document: ContextDocument; path: string; content: string }
  >();

  constructor(private readonly root: string) {}

  async write(input: Record<string, unknown>): Promise<ContextDocument> {
    this.writes.push(input);
    if (
      input.datasetId !== "bodysense.body" ||
      (input.objectType !== "assessment" &&
        input.objectType !== "training_plan") ||
      input.status !== "user_confirmed" ||
      (input.layer !== "daily" && input.layer !== "digest") ||
      typeof input.summary !== "string" ||
      input.summary.length === 0
    ) {
      throw new HostFailure(
        "BRIDGE_TARGET_REJECTED",
        "Host rejected the capability call",
        "INVALID_INPUT",
      );
    }
    const objectType = String(input.objectType);
    const objectId = String(input.objectId);
    const key = `${objectType}:${objectId}`;
    const current = this.docs.get(key);
    const expected = input.revision;
    if (expected !== null && current?.document.revision !== expected) {
      throw new HostFailure(
        "BRIDGE_TARGET_REJECTED",
        "Host rejected the capability call",
        "CONFLICT",
      );
    }
    const revision = createHash("sha256")
      .update(`${key}:${String(input.summary)}:${this.writes.length}`)
      .digest("hex");
    const document: ContextDocument = {
      datasetId: "bodysense.body",
      objectType: objectType as ContextDocument["objectType"],
      objectId,
      layer: input.layer as ContextDocument["layer"],
      status: "user_confirmed",
      sourceRef: String(input.sourceRef),
      observedAt: String(input.observedAt),
      revision,
      content: String(input.summary),
    };
    const dir = path.join(this.root, document.layer, objectType);
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, `${objectId}.md`);
    const frontmatter = JSON.stringify({
      datasetId: document.datasetId,
      objectType: document.objectType,
      objectId: document.objectId,
      layer: document.layer,
      status: document.status,
      sourceRef: document.sourceRef,
      observedAt: document.observedAt,
      revision: document.revision,
    });
    await writeFile(file, `---\n${frontmatter}\n---\n${document.content}\n`);
    this.docs.set(key, { document, path: file, content: document.content });
    return document;
  }

  forceRevision(objectType: string, objectId: string, revision: string) {
    const stored = this.docs.get(`${objectType}:${objectId}`);
    if (!stored) throw new Error("no stored document");
    stored.document = { ...stored.document, revision };
  }

  search(term: string) {
    return [...this.docs.values()].filter((entry) =>
      entry.content.includes(term),
    );
  }
}

const skip = BIN ? describe : describe.skip;

skip("assessment context write through the real kernel", () => {
  let root = "";

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), "bodysense-context-driver-"));
  });

  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  async function openCase(name: string, seedData: boolean) {
    const dataDir = path.join(root, name, "data");
    await mkdir(dataDir, { recursive: true });
    if (seedData) await seed(dataDir);
    const kernel = await Kernel.start(dataDir, path.join(root, name, "assets"));
    const host = new ContextHost(path.join(root, name, "host"));
    const fakeHost = new FakeHost({
      onCall: (call: HostCall) => {
        if (call.capability === "memoflow.context.write:own") {
          return host.write((call.input ?? {}) as Record<string, unknown>);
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
        capabilities: ["context.write:own"],
        datasets: [
          {
            id: "bodysense.body",
            objectTypes: ["assessment"],
            layers: ["daily"],
          },
        ],
        selection: { revision: 0, entities: [] },
      }),
    });
    const bridge = new EmbedBridge(() => {});
    await connect(bridge, fakeHost);
    const close = () => {
      bridge.dispose();
      fakeHost.restore();
      kernel.close();
    };
    return { bridge, host, dataDir, close };
  }

  it("writes once with a null first revision, records the host receipt, and short-circuits a repeat", async () => {
    const run = await openCase("happy", true);
    try {
      const assessment = await run.bridge.readAssessment();
      expect(assessment.data?.id).toBe("a2");
      expect(assessment.revision).toBe(20);

      const first = await confirmAssessmentContext(run.bridge, assessment);
      expect(first.kind).toBe("written");
      expect(first.wrote).toBe(true);
      expect(run.host.writes).toHaveLength(1);
      expect(run.host.writes[0]).toEqual({
        datasetId: "bodysense.body",
        objectType: "assessment",
        objectId: "a2",
        revision: null,
        status: "user_confirmed",
        sourceRef: "assessment:a2",
        observedAt: "2026-12-02T00:00:00Z",
        layer: "daily",
        summary: "latest assessment",
      });
      expect(first.receipt.hostRevision).toMatch(/^[a-f0-9]{64}$/);
      expect(first.receipt.domainRevision).toBe(20);
      expect(first.receipt.receipt.revision).toBe(first.receipt.hostRevision);
      expect(first.receipt.receipt.sourceRef).toBe("assessment:a2");
      expect(first.receipt.receipt.layer).toBe("daily");

      const rows = await outboxRows(run.dataDir, "a2");
      expect(rows).toEqual([
        { domain_revision: 20, host_revision: first.receipt.hostRevision },
      ]);
      expect(run.host.search("latest assessment")).toHaveLength(1);

      const second = await confirmAssessmentContext(run.bridge, assessment);
      expect(second.wrote).toBe(false);
      expect(second.receipt.hostRevision).toBe(first.receipt.hostRevision);
      expect(run.host.writes).toHaveLength(1);
      expect(await outboxRows(run.dataDir, "a2")).toHaveLength(1);
    } finally {
      run.close();
    }
  }, 30000);

  it("sends the last minted host revision back when the domain revision advances", async () => {
    const run = await openCase("advance", true);
    try {
      const first = await confirmAssessmentContext(
        run.bridge,
        await run.bridge.readAssessment("a1"),
      );
      const firstHostRevision = first.receipt.hostRevision;

      await advanceAssessment(run.dataDir, "a1", {
        summary: "updated assessment",
        observedAt: "2026-12-04T00:00:00Z",
        revision: 13,
      });
      const advanced = await run.bridge.readAssessment("a1");
      expect(advanced.revision).toBe(13);

      const update = await confirmAssessmentContext(run.bridge, advanced);
      expect(run.host.writes).toHaveLength(2);
      expect(run.host.writes[1]).toMatchObject({
        revision: firstHostRevision,
        summary: "updated assessment",
        observedAt: "2026-12-04T00:00:00Z",
      });
      expect(update.receipt.domainRevision).toBe(13);
      expect(update.receipt.hostRevision).not.toBe(firstHostRevision);
      const rows = await outboxRows(run.dataDir, "a1");
      expect(rows.map((row) => row.domain_revision)).toEqual([12, 13]);
      expect(rows[1].host_revision).toBe(update.receipt.hostRevision);
    } finally {
      run.close();
    }
  }, 30000);

  it("passes a stale host revision through as CONFLICT and keeps the receipt", async () => {
    const run = await openCase("conflict", true);
    try {
      const first = await confirmAssessmentContext(
        run.bridge,
        await run.bridge.readAssessment("a2"),
      );
      const firstHostRevision = first.receipt.hostRevision;

      // Another writer moves the host document ahead without the kernel receipt.
      run.host.forceRevision("assessment", "a2", "d".repeat(64));
      await advanceAssessment(run.dataDir, "a2", {
        summary: "latest assessment v2",
        observedAt: "2026-12-05T00:00:00Z",
        revision: 21,
      });
      const advanced = await run.bridge.readAssessment("a2");
      expect(advanced.revision).toBe(21);

      // The raw bridge call exposes the owner's stable CONFLICT code verbatim.
      const raw = await run.bridge
        .writeOwnContext({
          datasetId: "bodysense.body",
          objectType: "assessment",
          objectId: "a2",
          revision: firstHostRevision,
          status: "user_confirmed",
          sourceRef: "assessment:a2",
          observedAt: advanced.asOf,
          layer: "daily",
          summary: advanced.data!.summary,
        })
        .catch((error: unknown) => error);
      expect(raw).toBeInstanceOf(BridgeError);
      expect(raw).toMatchObject({
        code: "tool_call_failed",
        details: { details: "CONFLICT" },
      });

      await expect(
        confirmAssessmentContext(run.bridge, advanced),
      ).rejects.toMatchObject({ code: "context_write_conflict" });
      expect(run.host.writes).toHaveLength(3);
      const rows = await outboxRows(run.dataDir, "a2");
      expect(rows).toEqual([
        { domain_revision: 20, host_revision: firstHostRevision },
      ]);
    } finally {
      run.close();
    }
  }, 30000);

  it("reports an explicit error and never calls the host without a confirmed assessment", async () => {
    const run = await openCase("empty", false);
    try {
      const none = await run.bridge.readAssessment();
      expect(none).toMatchObject({ status: "not_found", data: null });

      await expect(
        confirmAssessmentContext(run.bridge, none),
      ).rejects.toMatchObject({ code: "assessment_not_found" });
      expect(run.host.writes).toHaveLength(0);
    } finally {
      run.close();
    }
  }, 30000);

  it("refuses a draft assessment and fails closed when recording its revision", async () => {
    const run = await openCase("draft", true);
    try {
      const draft = await run.bridge.readAssessment("d1");
      expect(draft).toMatchObject({ status: "not_found", data: null });

      await expect(
        confirmAssessmentContext(run.bridge, draft),
      ).rejects.toMatchObject({ code: "assessment_not_found" });
      expect(run.host.writes).toHaveLength(0);

      await expect(
        run.bridge.recordContextWrite({
          objectType: "assessment",
          objectId: "d1",
          domainRevision: 30,
          operation: CONTEXT_WRITE_OPERATION,
          sourceRef: "assessment:d1",
          hostRevision: "e".repeat(64),
          receipt: {
            datasetId: "bodysense.body",
            objectType: "assessment",
            objectId: "d1",
            layer: "daily",
            status: "user_confirmed",
            sourceRef: "assessment:d1",
            observedAt: "2026-12-03T00:00:00Z",
            revision: "e".repeat(64),
            content: "draft assessment",
          },
        }),
      ).rejects.toThrow();
      expect(await outboxRows(run.dataDir, "d1")).toHaveLength(0);
    } finally {
      run.close();
    }
  }, 30000);
});
