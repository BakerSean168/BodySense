import { z } from "zod";
import { CreateEquipmentAssetRequest } from "@/generated/api/model/createEquipmentAssetRequest.zod";
import { UpdateEquipmentAssetRequest } from "@/generated/api/model/updateEquipmentAssetRequest.zod";
import type {
  EquipmentAssetCreateInput,
  EquipmentAssetUpdateInput,
} from "@/features/profile/services/equipmentService";
import type { BodyFactKind } from "@/features/body-canvas/model/bodyFactPresentation";

const Context = z.object({
  locale: z.string().max(64).optional(),
  visible: z.boolean().default(true),
  theme: z
    .object({
      mode: z.enum(["light", "dark"]).optional(),
      background: z.string().optional(),
      foreground: z.string().optional(),
      primary: z.string().optional(),
      muted: z.string().optional(),
      border: z.string().optional(),
      radius: z.string().optional(),
    })
    .strict()
    .default({}),
});
export type HostContext = z.infer<typeof Context>;
const Message = z
  .object({
    protocol: z.literal("memoflow/1"),
    nonce: z.string().min(16).max(256),
    method: z.enum(["hostContext", "toolResult"]),
    requestId: z.string().max(128).optional(),
    payload: z.unknown().optional(),
  })
  .strict();

// Local mirror of the frozen MemoFlow plugin UI bridge protocol (host
// packages/plugin-contracts/src/ui-protocol.ts @ main 315b127a). Mirrored in
// this repo on purpose: the embed must not depend on host packages.
const SessionId = z.string().regex(/^[A-Za-z0-9_-]{16,128}$/);
const HostErrorCode = z.enum([
  "BRIDGE_UNKNOWN_METHOD",
  "BRIDGE_BAD_SOURCE",
  "BRIDGE_BAD_NONCE",
  "BRIDGE_UNSUPPORTED_VERSION",
  "BRIDGE_INVALID_MESSAGE",
  "BRIDGE_STALE_SESSION",
  "BRIDGE_NOT_ALLOWED",
  "BRIDGE_TARGET_REJECTED",
  "BRIDGE_SESSION_UNAVAILABLE",
]);
const UiResponse = z.union([
  z
    .object({
      protocol: z.literal(1),
      id: z.string().min(1).max(128),
      ok: z.literal(true),
      result: z.unknown(),
    })
    .strict(),
  z
    .object({
      protocol: z.literal(1),
      id: z.string().min(1).max(128),
      ok: z.literal(false),
      error: z
        .object({
          code: HostErrorCode,
          message: z.string(),
          details: z.string().max(200).optional(),
        })
        .strict(),
    })
    .strict(),
]);
type UiResponse = z.infer<typeof UiResponse>;
const InitializeResult = z
  .object({
    protocolVersion: z.literal(1),
    plugin: z
      .object({ id: z.string().min(1), version: z.string().min(1) })
      .strict(),
    theme: z
      .object({
        mode: z.enum(["light", "dark"]),
        accent: z.string().min(1).max(64),
        color: z
          .object({
            background: z.string().min(1).max(64),
            surface: z.string().min(1).max(64),
            foreground: z.string().min(1).max(64),
            muted: z.string().min(1).max(64),
            border: z.string().min(1).max(64),
            accent: z.string().min(1).max(64),
            danger: z.string().min(1).max(64),
          })
          .strict(),
        radius: z
          .object({
            sm: z.string().min(1).max(32),
            md: z.string().min(1).max(32),
            lg: z.string().min(1).max(32),
          })
          .strict(),
        typography: z
          .object({
            fontFamily: z.string().min(1).max(200),
            fontSizeBase: z.string().min(1).max(32),
          })
          .strict(),
      })
      .strict(),
  })
  .strict();
const Capability = z.string().regex(/^(?:memoflow|plugin)\.[a-z0-9.:_-]+$/);
const CallToolResult = z.object({ result: z.unknown() }).strict();
const WriteOwnContextInput = z
  .object({
    datasetId: z.literal("bodysense.body"),
    objectType: z.enum(["assessment", "training_plan"]),
    objectId: z.string().min(1),
    revision: z.string().min(1).nullable(),
    status: z.literal("user_confirmed"),
    sourceRef: z.string().min(1),
    observedAt: z.string().min(1),
    layer: z.enum(["daily", "digest"]),
    summary: z.string().min(1),
  })
  .strict();
export type WriteOwnContextInput = z.infer<typeof WriteOwnContextInput>;
const ContextDocument = z
  .object({
    datasetId: z.literal("bodysense.body"),
    objectType: z.enum(["assessment", "training_plan"]),
    objectId: z.string().min(1),
    layer: z.enum(["daily", "digest"]),
    status: z.literal("user_confirmed"),
    sourceRef: z.string().min(1),
    observedAt: z.string().min(1),
    revision: z.string().min(1),
    content: z.string(),
  })
  .strict();
export type ContextDocument = z.infer<typeof ContextDocument>;
// Mirrors the kernel Projection (apps/api/internal/localbody): counts are
// bounded aggregates; assetsAvailable is the kernel's live check that the
// licensed atlas and its attribution are fully staged in the profile-private
// assets directory. Paths never cross this boundary.
const BodySummaryProjection = z.object({
  source: z.string(),
  asOf: z.string(),
  revision: z.number().int().nonnegative(),
  status: z.string(),
  data: z.object({
    factCount: z.number().int().nonnegative(),
    measurementCount: z.number().int().nonnegative(),
    episodeCount: z.number().int().nonnegative(),
    restrictionCount: z.number().int().nonnegative(),
    assetsAvailable: z.boolean(),
  }),
});
export type BodySummary = z.infer<typeof BodySummaryProjection>;
const ProfileFields = z
  .object({
    nickname: z.string().max(64).optional(),
    gender: z.enum(["male", "female", "other", ""]).optional(),
    birthDate: z.string().optional(),
    heightCm: z.number().finite().min(30).max(300).optional(),
    weightKg: z.number().finite().min(1).max(600).optional(),
    activity: z.string().max(1000).optional(),
    sleep: z.string().max(1000).optional(),
    exercise: z.string().max(1000).optional(),
    nutrition: z.string().max(1000).optional(),
    injuryHistory: z.string().max(1000).optional(),
    substances: z.string().max(1000).optional(),
    discomfortAreas: z
      .array(
        z.enum([
          "neck",
          "shoulder",
          "upper_back",
          "lower_back",
          "hip",
          "leg",
          "arm_wrist",
          "none",
        ]),
      )
      .max(8)
      .optional(),
    timeZone: z.string().max(128).optional(),
    unitPreference: z.enum(["", "metric", "imperial"]).optional(),
  })
  .strict();
export type LocalProfileFields = z.infer<typeof ProfileFields>;
const ProfileRecord = z.object({
  id: z.string(),
  kind: z.string(),
  label: z.string(),
  text: z.string(),
  observedAt: z.string(),
  occurrence: z.string().optional(),
  revision: z.number().int().positive().optional(),
  editable: z.boolean().optional(),
});
const ProfileProjection = z.object({
  source: z.literal("bodysense.body/profile"),
  asOf: z.string(),
  revision: z.number().int().nonnegative(),
  status: z.literal("available"),
  data: z.object({
    initialized: z.boolean(),
    profile: ProfileFields.nullable(),
    records: z.array(ProfileRecord).max(100),
    equipment: z.array(ProfileRecord).max(100),
    recordCount: z.number().int().nonnegative(),
    habitCount: z.number().int().nonnegative(),
    equipmentCount: z.number().int().nonnegative(),
  }),
});
export type LocalProfileSnapshot = z.infer<typeof ProfileProjection>;

const LocalEquipmentAsset = z.object({
  id: z.uuid(),
  display_name: z.string().min(1).max(80),
  notes: z.string().max(240).nullable(),
  access_kind: z.enum(["owned", "borrowed", "facility_access"]),
  availability: z.enum(["available", "unavailable", "retired"]),
  valid_from: z.string().nullable(),
  valid_until: z.string().nullable(),
  revision: z.number().int().positive(),
  created_at: z.string(),
  updated_at: z.string(),
});
const LocalEquipmentList = z.object({
  items: z.array(LocalEquipmentAsset).max(200),
});
const LocalEquipmentReceipt = z.object({ asset: LocalEquipmentAsset });
const LocalRecordReceipt = z.object({ profile: ProfileProjection });
const LocalAttachmentSchema = z.object({
  id: z.uuid(),
  file_type: z.enum(["report", "consultation_photo"]),
  original_name: z.string().max(240),
  mime_type: z.enum([
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/gif",
    "application/pdf",
  ]),
  file_size: z
    .number()
    .int()
    .positive()
    .max(4 * 1024 * 1024),
  created_at: z.string(),
  revision: z.number().int().positive(),
  ocr_status: z.string(),
  analysis_status: z.string(),
});
export type LocalAttachment = z.infer<typeof LocalAttachmentSchema>;
const LocalNoteSchema = z.object({
  id: z.uuid(),
  kind: z.enum(["memory", "hypothesis", "episode"]),
  content: z.string().max(2000),
  createdAt: z.string(),
  revision: z.number().int().positive(),
});
export type LocalNote = z.infer<typeof LocalNoteSchema>;
export type LocalNoteKind = LocalNote["kind"];
export type LocalIdentityFields = Pick<
  LocalProfileFields,
  "gender" | "birthDate" | "timeZone" | "unitPreference"
>;
const LOCAL_ENTRIES = "plugin.bodysense.body.ui.profile.entries";

// data is null with revision 0 when the kernel answers not_found; planStatus is
// absent for assessments and present for training plans.
const BodyDocumentProjection = z.object({
  source: z.string(),
  asOf: z.string(),
  revision: z.number().int().nonnegative(),
  status: z.string(),
  data: z
    .object({
      id: z.string().min(1),
      summary: z.string(),
      payload: z.unknown(),
      planStatus: z.string().optional(),
    })
    .strict()
    .nullable(),
});
export type BodyDocument = z.infer<typeof BodyDocumentProjection>;
const DocumentIdInput = z.object({ id: z.string().min(1) }).strict();

// Local mirrors of the frozen host write-closure contracts. Only the fields
// this plugin actually sends are declared; the host schema stays authoritative.
// task-contracts/CreateTaskPlanSchema @ memoflow main 9631d67a6.
const Ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const TaskTiming = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("AllDay") }).strict(),
  z.object({ kind: z.literal("At"), time: Hm }).strict(),
  z
    .object({ kind: z.literal("Window"), start: Hm, end: Hm })
    .strict()
    .refine((t) => t.start < t.end, "timing window end must follow start"),
]);
const TaskPlanSchedule = z.discriminatedUnion("kind", [
  z
    .object({ kind: z.literal("OneTime"), date: Ymd, timing: TaskTiming })
    .strict(),
  z
    .object({
      kind: z.literal("Recurring"),
      startDate: Ymd,
      timing: TaskTiming,
      recurrence: z
        .object({
          frequency: z.enum(["Daily", "Weekly", "Monthly", "Yearly"]),
          interval: z.number().int().min(1).max(365),
          byWeekday: z.array(z.number().int().min(0).max(6)),
          end: z.discriminatedUnion("kind", [
            z.object({ kind: z.literal("Never") }).strict(),
            z.object({ kind: z.literal("Until"), date: Ymd }).strict(),
            z
              .object({
                kind: z.literal("Count"),
                count: z.number().int().positive(),
              })
              .strict(),
          ]),
        })
        .strict(),
    })
    .strict(),
]);
export const TaskPlanProposalInput = z
  .object({
    name: z.string().min(1),
    schedule: TaskPlanSchedule,
    importance: z.enum(["Vital", "Important", "Moderate", "Minor", "Trivial"]),
  })
  .strict();
export type TaskPlanProposalInput = z.infer<typeof TaskPlanProposalInput>;

// relation-contracts/CreateRelationReqSchema @ memoflow main 9631d67a6.
const ExternalSubjectRef = z
  .object({
    type: z.literal("external"),
    pluginId: z.string().regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/),
    datasetId: z.string().min(1),
    objectType: z.string().min(1),
    objectId: z.string().min(1),
  })
  .strict();
export const SubjectRef = z.discriminatedUnion("type", [
  z.object({ type: z.literal("note"), id: z.string().min(1) }).strict(),
  z.object({ type: z.literal("goal"), id: z.string().min(1) }).strict(),
  z.object({ type: z.literal("task"), id: z.string().min(1) }).strict(),
  z.object({ type: z.literal("habit"), id: z.string().min(1) }).strict(),
  z.object({ type: z.literal("wallet"), id: z.string().min(1) }).strict(),
  ExternalSubjectRef,
]);
export type SubjectRef = z.infer<typeof SubjectRef>;
// The only external write-closure path this plugin uses: one selected Goal and
// one own confirmed assessment. Relation type "references" matches the host's
// own write-closure composition test.
export const AssessmentRelationInput = z
  .object({
    subject: z
      .object({ type: z.literal("goal"), id: z.string().min(1) })
      .strict(),
    relationType: z.literal("references"),
    object: z
      .object({
        type: z.literal("external"),
        pluginId: z.literal("bodysense.body"),
        datasetId: z.literal("bodysense.body"),
        objectType: z.literal("assessment"),
        objectId: z.string().min(1),
      })
      .strict(),
  })
  .strict();
export type AssessmentRelationInput = z.infer<typeof AssessmentRelationInput>;
const RelationDTO = z
  .object({
    id: z.string().min(1),
    subject: SubjectRef,
    relationType: z.enum([
      "references",
      "related",
      "depends_on",
      "contributes_to",
    ]),
    object: SubjectRef,
    createdAt: z.number().finite(),
  })
  .strict();
export type RelationDTO = z.infer<typeof RelationDTO>;

// Kernel task proposal outbox. The kernel owns the per-revision idempotency
// guard; this bridge only carries the typed request and receipt.
const TaskProposalKey = z
  .object({
    planId: z.string().min(1),
    planRevision: z.number().int().positive(),
    operation: z.string().min(1),
  })
  .strict();
export type TaskProposalKey = z.infer<typeof TaskProposalKey>;
const TaskProposalRecordInput = TaskProposalKey.extend({
  sourceRevision: z.string().min(1),
  receipt: z.unknown(),
}).strict();
export type TaskProposalRecordInput = z.infer<typeof TaskProposalRecordInput>;
const TaskProposalReceipt = z
  .object({
    id: z.string().min(1),
    planId: z.string().min(1),
    planRevision: z.number().int().positive(),
    operation: z.string().min(1),
    sourceRevision: z.string().min(1),
    receipt: z.unknown(),
    status: z.literal("proposed"),
    createdAt: z.string().min(1),
  })
  .strict();
export type TaskProposalReceipt = z.infer<typeof TaskProposalReceipt>;
const TaskProposalProjection = z
  .object({
    source: z.string(),
    asOf: z.string(),
    revision: z.number().int().nonnegative(),
    status: z.enum(["none", "proposed"]),
    data: TaskProposalReceipt.nullable(),
  })
  .strict();
export type TaskProposalProjection = z.infer<typeof TaskProposalProjection>;

// Kernel context write outbox. It parallels the task proposal outbox: the
// kernel owns the per-object-revision idempotency guard, and hostRevision is
// the host-minted content hash, never the domain integer revision.
const ContextWriteKey = z
  .object({
    objectType: z.enum(["assessment", "training_plan"]),
    objectId: z.string().min(1),
    operation: z.string().min(1),
  })
  .strict();
export type ContextWriteKey = z.infer<typeof ContextWriteKey>;
const ContextWriteRecordInput = ContextWriteKey.extend({
  domainRevision: z.number().int().positive(),
  sourceRef: z.string().min(1),
  hostRevision: z.string().min(1),
  receipt: ContextDocument,
}).strict();
export type ContextWriteRecordInput = z.infer<typeof ContextWriteRecordInput>;
const ContextWriteReceipt = z
  .object({
    id: z.string().min(1),
    objectType: z.enum(["assessment", "training_plan"]),
    objectId: z.string().min(1),
    domainRevision: z.number().int().positive(),
    operation: z.string().min(1),
    sourceRef: z.string().min(1),
    hostRevision: z.string().min(1),
    receipt: ContextDocument,
    status: z.literal("written"),
    createdAt: z.string().min(1),
  })
  .strict();
export type ContextWriteReceipt = z.infer<typeof ContextWriteReceipt>;
const ContextWriteProjection = z
  .object({
    source: z.string(),
    asOf: z.string(),
    revision: z.number().int().nonnegative(),
    status: z.enum(["none", "written"]),
    data: ContextWriteReceipt.nullable(),
  })
  .strict();
export type ContextWriteProjection = z.infer<typeof ContextWriteProjection>;

// plugin-contracts/selection @ memoflow main: transport metadata only.
const SelectionEntity = z
  .object({
    kind: z.enum([
      "goal",
      "key_result",
      "task",
      "knowledge_document",
      "knowledge_source",
      "planner_window",
      "routine",
      "notification",
      "conversation",
    ]),
    id: z.string().trim().min(1).max(512),
    label: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
export const SelectionSnapshot = z
  .object({
    revision: z.number().int().nonnegative(),
    entities: z.array(SelectionEntity).max(64),
  })
  .strict();
export type SelectionSnapshot = z.infer<typeof SelectionSnapshot>;
export const HostProfileIdentity = z
  .object({
    displayName: z.string().max(128),
    avatar: z
      .string()
      .startsWith("data:image/png;base64,")
      .max(131072)
      .nullable(),
  })
  .strict();
export type HostProfileIdentity = z.infer<typeof HostProfileIdentity>;
const HostContextResult = z
  .object({
    plugin: z
      .object({ id: z.string().min(1), version: z.string().min(1) })
      .strict(),
    capabilities: z.array(z.string()),
    datasets: z.array(
      z
        .object({
          id: z.string().min(1),
          objectTypes: z.array(z.string().min(1)),
          layers: z.array(z.enum(["daily", "digest"])),
        })
        .strict(),
    ),
    selection: SelectionSnapshot,
    profileIdentity: HostProfileIdentity.optional(),
  })
  .strict();
export type HostContextResult = z.infer<typeof HostContextResult>;
const ThemeChanged = z
  .object({
    event: z.literal("themeChanged"),
    session: SessionId,
    theme: InitializeResult.shape.theme,
  })
  .strict();

function hostTheme(
  theme: z.infer<typeof InitializeResult.shape.theme>,
): HostContext {
  return {
    visible: true,
    theme: {
      mode: theme.mode,
      background: theme.color.background,
      foreground: theme.color.foreground,
      primary: theme.color.accent,
      muted: theme.color.muted,
      border: theme.color.border,
      radius: theme.radius.md,
    },
  };
}

export const PLUGIN_UI_SELECTION_EVENT = "selectionChanged";

// Stable codes cross the UI boundary; host error text never does.
export type BridgeErrorCode =
  | "bridge_not_initialized"
  | "bridge_disposed"
  | "tool_call_timeout"
  | "tool_call_failed"
  | "tool_result_invalid"
  | "invalid_input"
  | "initialize_failed";
export interface BridgeErrorDetails {
  code: string;
  message: string;
  details?: string;
}
export class BridgeError extends Error {
  constructor(
    readonly code: BridgeErrorCode,
    /** Frozen-protocol host error receipt, attached for diagnostics only. */
    readonly details?: BridgeErrorDetails,
  ) {
    super(code);
    this.name = "BridgeError";
  }
}

type PendingEntry = {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
} & (
  | { method: "initialize"; session: string }
  | { method: "callTool" }
  | { method: "hostContext" }
);

export class EmbedBridge {
  // Receive-only field for the retained legacy envelope. Frozen initialize never
  // assigns it, so inbound `memoflow/1` hostContext/toolResult messages stay
  // inert while their reception path remains for the host envelope.
  private nonce: string | null = null;
  private disposed = false;
  private initialized = false;
  private session: string | null = null;
  private pluginRef: { id: string; version: string } | null = null;
  private initializePromise: Promise<void> | null = null;
  private pending = new Map<string, PendingEntry>();
  // Last host-owned selection; selectionChanged pushes keep it current.
  private selectionRef: SelectionSnapshot | null = null;
  constructor(
    private onContext: (c: HostContext | null) => void,
    private onSelection?: (s: SelectionSnapshot | null) => void,
  ) {
    window.addEventListener("message", this.receive);
  }
  get plugin(): { id: string; version: string } | null {
    return this.pluginRef;
  }
  get selection(): SelectionSnapshot | null {
    return this.selectionRef;
  }
  initialize(): Promise<void> {
    if (this.initializePromise) return this.initializePromise;
    if (this.disposed) {
      this.initializePromise = Promise.reject(
        new BridgeError("bridge_disposed"),
      );
      return this.initializePromise;
    }
    const session = new URLSearchParams(window.location.search).get("session");
    if (!session || !SessionId.safeParse(session).success) {
      this.initializePromise = Promise.reject(
        new BridgeError("initialize_failed"),
      );
      return this.initializePromise;
    }
    const attempt = this.sendInitialize(session);
    this.initializePromise = attempt;
    // A rejected handshake must not stay cached: retrying has to start a fresh
    // initialize instead of resolving against the already-rejected promise.
    void attempt.catch(() => {
      if (this.initializePromise === attempt) this.initializePromise = null;
    });
    return attempt;
  }
  private sendInitialize(session: string): Promise<void> {
    const id = crypto.randomUUID();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new BridgeError("initialize_failed"));
      }, 15000);
      this.pending.set(id, {
        method: "initialize",
        session,
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });
      window.parent.postMessage(
        {
          protocol: 1,
          session,
          id,
          method: "initialize",
          params: {},
        },
        "*",
      );
    });
  }
  private receive = (event: MessageEvent) => {
    if (
      event.source !== window.parent ||
      window.parent === window ||
      this.disposed
    )
      return;
    const changed = ThemeChanged.safeParse(event.data);
    if (changed.success) {
      if (this.initialized && changed.data.session === this.session)
        this.onContext(hostTheme(changed.data.theme));
      return;
    }
    const selectionEvent = z
      .object({
        event: z.literal(PLUGIN_UI_SELECTION_EVENT),
        selection: SelectionSnapshot,
      })
      .strict()
      .safeParse(event.data);
    if (selectionEvent.success) {
      this.selectionRef = selectionEvent.data.selection;
      this.onSelection?.(selectionEvent.data.selection);
      return;
    }
    const response = UiResponse.safeParse(event.data);
    if (response.success) {
      this.consumeResponse(response.data);
      return;
    }
    const responseId = z
      .object({ id: z.string().min(1).max(128) })
      .safeParse(event.data);
    if (responseId.success) {
      const entry = this.pending.get(responseId.data.id);
      if (entry) {
        this.pending.delete(responseId.data.id);
        clearTimeout(entry.timer);
        entry.reject(
          new BridgeError(
            entry.method === "initialize"
              ? "initialize_failed"
              : "tool_result_invalid",
          ),
        );
        return;
      }
    }
    const parsed = Message.safeParse(event.data);
    if (!parsed.success) return;
    const m = parsed.data;
    if (m.nonce !== this.nonce || !this.nonce) return;
    if (m.method === "hostContext") {
      const context = Context.safeParse(m.payload);
      if (context.success) this.onContext(context.data);
    }
    if (m.method === "toolResult" && m.requestId) {
      const p = this.pending.get(m.requestId);
      if (!p) return;
      this.pending.delete(m.requestId);
      clearTimeout(p.timer);
      const result = z
        .object({
          result: z.unknown().optional(),
          error: z
            .union([
              z.string(),
              z.object({ code: z.string(), message: z.string().optional() }),
            ])
            .optional(),
        })
        .safeParse(m.payload);
      if (!result.success) p.reject(new BridgeError("tool_result_invalid"));
      else if (result.data.error) p.reject(new BridgeError("tool_call_failed"));
      else p.resolve(result.data.result);
    }
  };
  private consumeResponse(m: UiResponse) {
    const entry = this.pending.get(m.id);
    if (!entry) return;
    this.pending.delete(m.id);
    clearTimeout(entry.timer);
    if (!m.ok) {
      entry.reject(
        new BridgeError(
          entry.method === "initialize"
            ? "initialize_failed"
            : "tool_call_failed",
          m.error,
        ),
      );
      return;
    }
    if (entry.method === "callTool") {
      const result = CallToolResult.safeParse(m.result);
      if (!result.success) {
        entry.reject(new BridgeError("tool_result_invalid"));
        return;
      }
      entry.resolve(result.data.result);
      return;
    }
    if (entry.method === "hostContext") {
      entry.resolve(m.result);
      return;
    }
    const result = InitializeResult.safeParse(m.result);
    if (!result.success) {
      entry.reject(new BridgeError("initialize_failed"));
      return;
    }
    this.initialized = true;
    this.session = entry.session;
    this.pluginRef = {
      id: result.data.plugin.id,
      version: result.data.plugin.version,
    };
    entry.resolve(undefined);
    this.onContext(hostTheme(result.data.theme));
  }
  callCapability(capability: string, input: unknown): Promise<unknown> {
    if (this.disposed)
      return Promise.reject(new BridgeError("bridge_disposed"));
    const session = this.session;
    if (!this.initialized || !session)
      return Promise.reject(new BridgeError("bridge_not_initialized"));
    const parsed = Capability.safeParse(capability);
    if (!parsed.success)
      return Promise.reject(new BridgeError("invalid_input"));
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new BridgeError("tool_call_timeout"));
      }, 15000);
      this.pending.set(id, { method: "callTool", resolve, reject, timer });
      window.parent.postMessage(
        {
          protocol: 1,
          session,
          id,
          method: "callTool",
          params: { capability: parsed.data, input },
        },
        "*",
      );
    });
  }
  async writeOwnContext(input: WriteOwnContextInput): Promise<ContextDocument> {
    const parsed = WriteOwnContextInput.safeParse(input);
    if (!parsed.success) throw new BridgeError("invalid_input");
    const result = ContextDocument.safeParse(
      await this.callCapability("memoflow.context.write:own", parsed.data),
    );
    if (!result.success) throw new BridgeError("tool_result_invalid");
    return result.data;
  }
  // Requests hostContext so the host-owned selection arrives as a typed DTO.
  // Pushed selectionChanged events keep the cached snapshot fresh afterwards.
  async readHostContext(
    includeProfileIdentity = false,
  ): Promise<HostContextResult> {
    if (this.disposed) throw new BridgeError("bridge_disposed");
    const session = this.session;
    if (!this.initialized || !session)
      throw new BridgeError("bridge_not_initialized");
    const id = crypto.randomUUID();
    const raw = await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new BridgeError("tool_call_timeout"));
      }, 15000);
      this.pending.set(id, { method: "hostContext", resolve, reject, timer });
      window.parent.postMessage(
        {
          protocol: 1,
          session,
          id,
          method: "hostContext",
          params: includeProfileIdentity
            ? { includeProfileIdentity: true }
            : {},
        },
        "*",
      );
    });
    const result = HostContextResult.safeParse(raw);
    if (!result.success) throw new BridgeError("tool_result_invalid");
    this.selectionRef = result.data.selection;
    this.onSelection?.(result.data.selection);
    return result.data;
  }
  async proposeTask(
    input: TaskPlanProposalInput,
  ): Promise<TaskPlanProposalInput> {
    const parsed = TaskPlanProposalInput.safeParse(input);
    if (!parsed.success) throw new BridgeError("invalid_input");
    return this.readProjection(
      "memoflow.task.propose",
      parsed.data,
      TaskPlanProposalInput,
    );
  }
  async linkGoalToAssessment(
    input: AssessmentRelationInput,
  ): Promise<RelationDTO> {
    const parsed = AssessmentRelationInput.safeParse(input);
    if (!parsed.success) throw new BridgeError("invalid_input");
    return this.readProjection(
      "memoflow.relation.link:selected",
      parsed.data,
      RelationDTO,
    );
  }
  async getTaskProposal(
    input: TaskProposalKey,
  ): Promise<TaskProposalProjection> {
    const parsed = TaskProposalKey.safeParse(input);
    if (!parsed.success) throw new BridgeError("invalid_input");
    return this.readProjection(
      "plugin.bodysense.body.task_proposal.get",
      parsed.data,
      TaskProposalProjection,
    );
  }
  async recordTaskProposal(
    input: TaskProposalRecordInput,
  ): Promise<TaskProposalProjection> {
    const parsed = TaskProposalRecordInput.safeParse(input);
    if (!parsed.success) throw new BridgeError("invalid_input");
    return this.readProjection(
      "plugin.bodysense.body.task_proposal.record",
      parsed.data,
      TaskProposalProjection,
    );
  }
  async getContextWrite(
    input: ContextWriteKey,
  ): Promise<ContextWriteProjection> {
    const parsed = ContextWriteKey.safeParse(input);
    if (!parsed.success) throw new BridgeError("invalid_input");
    return this.readProjection(
      "plugin.bodysense.body.context_write.get",
      parsed.data,
      ContextWriteProjection,
    );
  }
  async recordContextWrite(
    input: ContextWriteRecordInput,
  ): Promise<ContextWriteProjection> {
    const parsed = ContextWriteRecordInput.safeParse(input);
    if (!parsed.success) throw new BridgeError("invalid_input");
    return this.readProjection(
      "plugin.bodysense.body.context_write.record",
      parsed.data,
      ContextWriteProjection,
    );
  }
  readLocalProfile(): Promise<LocalProfileSnapshot> {
    return this.readProjection(
      "plugin.bodysense.body.ui.profile.get",
      {},
      ProfileProjection,
    );
  }
  saveLocalProfile(
    expectedRevision: number,
    profile: LocalProfileFields,
  ): Promise<LocalProfileSnapshot> {
    const parsed = ProfileFields.safeParse(profile);
    if (
      !parsed.success ||
      !Number.isSafeInteger(expectedRevision) ||
      expectedRevision < 0
    )
      return Promise.reject(new BridgeError("invalid_input"));
    return this.readProjection(
      "plugin.bodysense.body.ui.profile.save",
      { expectedRevision, profile: parsed.data },
      ProfileProjection,
    );
  }
  listLocalEquipment() {
    return this.readProjection(
      LOCAL_ENTRIES,
      { operation: "equipment.list" },
      LocalEquipmentList,
    );
  }
  async createLocalEquipment(input: EquipmentAssetCreateInput) {
    const fields = CreateEquipmentAssetRequest.parse(input);
    const result = await this.readProjection(
      LOCAL_ENTRIES,
      {
        operation: "equipment.create",
        idempotencyKey: fields.idempotency_key,
        displayName: fields.display_name,
        notes: fields.notes ?? undefined,
        accessKind: fields.access_kind,
        availability: fields.availability,
        validFrom: fields.valid_from ?? undefined,
        validUntil: fields.valid_until ?? undefined,
      },
      LocalEquipmentReceipt,
    );
    return result.asset;
  }
  async updateLocalEquipment(id: string, input: EquipmentAssetUpdateInput) {
    const fields = UpdateEquipmentAssetRequest.parse(input);
    const result = await this.readProjection(
      LOCAL_ENTRIES,
      {
        operation: "equipment.update",
        id: z.uuid().parse(id),
        expectedRevision: fields.expected_revision,
        displayName: fields.display_name,
        notes: fields.notes ?? undefined,
        accessKind: fields.access_kind,
        availability: fields.availability,
        validFrom: fields.valid_from ?? undefined,
        validUntil: fields.valid_until ?? undefined,
      },
      LocalEquipmentReceipt,
    );
    return result.asset;
  }
  async addLocalRecord(input: {
    idempotencyKey: string;
    kind: BodyFactKind;
    statement: string;
    occurrence: string;
  }) {
    const fields = z
      .object({
        idempotencyKey: z.string().min(1).max(128),
        kind: z.enum([
          "symptom",
          "health_history",
          "activity",
          "lifestyle",
          "training_feedback",
        ]),
        statement: z.string().trim().min(1).max(2000),
        occurrence: z.string().max(500),
      })
      .parse(input);
    const result = await this.readProjection(
      LOCAL_ENTRIES,
      { operation: "record.add", ...fields },
      LocalRecordReceipt,
    );
    return result.profile;
  }
  async saveLocalIdentity(
    expectedRevision: number,
    identity: LocalIdentityFields,
  ) {
    const fields = ProfileFields.pick({
      gender: true,
      birthDate: true,
      timeZone: true,
      unitPreference: true,
    }).parse(identity);
    const result = await this.readProjection(
      LOCAL_ENTRIES,
      { operation: "identity.save", expectedRevision, identity: fields },
      LocalRecordReceipt,
    );
    return result.profile;
  }
  async changeLocalRecord(
    input: {
      id: string;
      expectedRevision: number;
      statement?: string;
      occurrence?: string;
    },
    remove = false,
  ) {
    const result = await this.readProjection(
      LOCAL_ENTRIES,
      { operation: remove ? "record.delete" : "record.update", ...input },
      LocalRecordReceipt,
    );
    return result.profile;
  }
  async listLocalAttachments(category: "media" | "reports") {
    return (
      await this.readProjection(
        LOCAL_ENTRIES,
        { operation: "attachment.list", category },
        z.object({ attachments: z.array(LocalAttachmentSchema).max(200) }),
      )
    ).attachments;
  }
  async addLocalAttachment(
    category: "media" | "reports",
    file: File,
    idempotencyKey: string,
  ) {
    if (file.size < 1 || file.size > 4 * 1024 * 1024)
      throw new Error("单个文件不能超过 4 MB");
    if (
      ![
        "image/png",
        "image/jpeg",
        "image/webp",
        "image/gif",
        ...(category === "reports" ? ["application/pdf"] : []),
      ].includes(file.type)
    )
      throw new Error("不支持此文件格式");
    const contentBase64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () =>
        resolve(String(reader.result).split(",", 2)[1] ?? "");
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    return (
      await this.readProjection(
        LOCAL_ENTRIES,
        {
          operation: "attachment.add",
          category,
          fileName: file.name,
          mimeType: file.type,
          contentBase64,
          idempotencyKey,
        },
        z.object({ attachment: LocalAttachmentSchema }),
      )
    ).attachment;
  }
  async readLocalAttachment(id: string) {
    return (
      await this.readProjection(
        LOCAL_ENTRIES,
        { operation: "attachment.get", id },
        z.object({ contentBase64: z.string().max(5592410) }),
      )
    ).contentBase64;
  }
  async removeLocalAttachment(item: LocalAttachment) {
    await this.readProjection(
      LOCAL_ENTRIES,
      {
        operation: "attachment.delete",
        id: item.id,
        expectedRevision: item.revision,
      },
      z.object({}),
    );
  }
  async listLocalNotes(kind: LocalNoteKind) {
    return (
      await this.readProjection(
        LOCAL_ENTRIES,
        { operation: "note.list", kind },
        z.object({ notes: z.array(LocalNoteSchema).max(500) }),
      )
    ).notes;
  }
  async saveLocalNote(
    kind: LocalNoteKind,
    statement: string,
    idempotencyKey: string,
    item?: LocalNote,
  ) {
    await this.readProjection(
      LOCAL_ENTRIES,
      item
        ? {
            operation: "note.update",
            kind,
            id: item.id,
            expectedRevision: item.revision,
            statement,
          }
        : { operation: "note.add", kind, statement, idempotencyKey },
      z.object({}),
    );
  }
  async removeLocalNote(item: LocalNote) {
    await this.readProjection(
      LOCAL_ENTRIES,
      {
        operation: "note.delete",
        kind: item.kind,
        id: item.id,
        expectedRevision: item.revision,
      },
      z.object({}),
    );
  }
  readBodySummary(): Promise<BodySummary> {
    return this.readProjection(
      "plugin.bodysense.body.summary",
      {},
      BodySummaryProjection,
    );
  }
  readAssessment(id?: string): Promise<BodyDocument> {
    return this.readDocument("plugin.bodysense.body.assessment.get", id);
  }
  readTrainingPlan(id?: string): Promise<BodyDocument> {
    return this.readDocument("plugin.bodysense.body.training_plan.get", id);
  }
  // An omitted id asks the kernel for the latest user-confirmed document.
  private readDocument(
    capability: string,
    id: string | undefined,
  ): Promise<BodyDocument> {
    let input: { id: string } | Record<string, never> = {};
    if (id !== undefined) {
      const parsed = DocumentIdInput.safeParse({ id });
      if (!parsed.success)
        return Promise.reject(new BridgeError("invalid_input"));
      input = parsed.data;
    }
    return this.readProjection(capability, input, BodyDocumentProjection);
  }
  private async readProjection<T>(
    capability: string,
    input: unknown,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const result = schema.safeParse(
      await this.callCapability(capability, input),
    );
    if (!result.success) throw new BridgeError("tool_result_invalid");
    return result.data;
  }
  dispose() {
    if (this.disposed) return;
    if (this.initialized && this.session) {
      window.parent.postMessage(
        {
          protocol: 1,
          session: this.session,
          id: crypto.randomUUID(),
          method: "dispose",
          params: {},
        },
        "*",
      );
    }
    this.disposed = true;
    this.session = null;
    this.nonce = null;
    window.removeEventListener("message", this.receive);
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new BridgeError("bridge_disposed"));
    }
    this.pending.clear();
    this.onContext(null);
    this.selectionRef = null;
    this.onSelection?.(null);
  }
}

export function applyTheme(context: HostContext) {
  const root = document.documentElement;
  root.lang = context.locale ?? "zh-CN";
  const mode = context.theme.mode ?? "light";
  root.classList.toggle("dark", mode === "dark");
  root.dataset.bodysenseHostTheme = mode;
  root.style.colorScheme = mode;
  // The host chooses the mode; BodySense owns its complete paired color palette.
  // In particular, host muted is a foreground token, not BodySense's muted surface.
  for (const key of [
    "background",
    "foreground",
    "primary",
    "muted",
    "border",
    "radius",
  ])
    root.style.removeProperty(`--${key}`);
}
