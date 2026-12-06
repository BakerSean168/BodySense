import { z } from "zod";

const Context = z.object({
  locale: z.string().max(64).optional(),
  visible: z.boolean().default(true),
  theme: z
    .object({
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
export const readTools = [
  "bodysense_body_summary",
  "bodysense_assessment_get",
  "bodysense_training_plan_get",
] as const;

type PendingEntry = {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
} & (
  | { method: "initialize"; session: string }
  | { method: "callTool" }
  | { method: "legacyCallTool" }
);

export class EmbedBridge {
  // Legacy old-envelope field: initialize no longer assigns it; only callTool's
  // old send body still references it and leaves with its migration slice.
  private nonce: string | null = null;
  private disposed = false;
  private initialized = false;
  private session: string | null = null;
  private pluginRef: { id: string; version: string } | null = null;
  private initializePromise: Promise<void> | null = null;
  private pending = new Map<string, PendingEntry>();
  constructor(private onContext: (c: HostContext | null) => void) {
    window.addEventListener("message", this.receive);
  }
  get plugin(): { id: string; version: string } | null {
    return this.pluginRef;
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
    this.initializePromise = this.sendInitialize(session);
    return this.initializePromise;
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
      if (entry && entry.method !== "legacyCallTool") {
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
    if (!entry || entry.method === "legacyCallTool") return;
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
    this.onContext({
      visible: true,
      theme: {
        background: result.data.theme.color.background,
        foreground: result.data.theme.color.foreground,
        primary: result.data.theme.color.accent,
        muted: result.data.theme.color.muted,
        border: result.data.theme.color.border,
        radius: result.data.theme.radius.md,
      },
    });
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
  // Frozen capability traffic uses callCapability above. This legacy read path
  // remains until the summary read semantics (A/B) are decided.
  callTool(name: (typeof readTools)[number], args = {}): Promise<unknown> {
    if (this.disposed)
      return Promise.reject(new BridgeError("bridge_disposed"));
    if (!this.initialized)
      return Promise.reject(new BridgeError("bridge_not_initialized"));
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new BridgeError("tool_call_timeout"));
      }, 15000);
      this.pending.set(requestId, {
        method: "legacyCallTool",
        resolve,
        reject,
        timer,
      });
      window.parent.postMessage(
        {
          protocol: "memoflow/1",
          nonce: this.nonce,
          method: "callTool",
          requestId,
          payload: { name, arguments: args },
        },
        "*",
      );
    });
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
  }
}

export function applyTheme(context: HostContext) {
  document.documentElement.lang = context.locale ?? "zh-CN";
  for (const key of [
    "background",
    "foreground",
    "primary",
    "muted",
    "border",
    "radius",
  ] as const) {
    const value = context.theme[key];
    if (
      value &&
      value.length < 100 &&
      !/[;{}\\]|url|expression|var\(/i.test(value) &&
      CSS.supports(key === "radius" ? "border-radius" : "color", value)
    ) {
      document.documentElement.style.setProperty(`--${key}`, value);
    } else document.documentElement.style.removeProperty(`--${key}`);
  }
}
