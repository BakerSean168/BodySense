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
    method: z.enum(["initialize", "hostContext", "toolResult", "dispose"]),
    id: z.string().max(128).optional(),
    payload: z.unknown().optional(),
  })
  .strict();
export const readTools = [
  "bodysense_body_summary",
  "bodysense_assessment_get",
  "bodysense_training_plan_get",
] as const;

// TODO(宿主接口): replace the envelope with the frozen plugin-contracts bridge
// DTO once S1/S3 publish it. Methods and trust boundary follow plan §4/§5.6.
// This client does not invent a capability-call method for S1/S2 writes.
export class EmbedBridge {
  private nonce: string | null = null;
  private disposed = false;
  private pending = new Map<
    string,
    {
      resolve: (v: unknown) => void;
      reject: (e: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  constructor(private onContext: (c: HostContext | null) => void) {
    window.addEventListener("message", this.receive);
  }
  private receive = (event: MessageEvent) => {
    if (
      event.source !== window.parent ||
      window.parent === window ||
      this.disposed
    )
      return;
    const parsed = Message.safeParse(event.data);
    if (!parsed.success) return;
    const m = parsed.data;
    if (m.method === "initialize") {
      if (this.nonce) return;
      const context = Context.safeParse(m.payload);
      if (!context.success) return;
      this.nonce = m.nonce;
      this.onContext(context.data);
      return;
    }
    if (m.nonce !== this.nonce || !this.nonce) return;
    if (m.method === "dispose") {
      this.dispose();
      return;
    }
    if (m.method === "hostContext") {
      const context = Context.safeParse(m.payload);
      if (context.success) this.onContext(context.data);
    }
    if (m.method === "toolResult" && m.id) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      const result = z
        .object({
          result: z.unknown().optional(),
          error: z.string().optional(),
        })
        .safeParse(m.payload);
      if (!result.success || result.data.error)
        p.reject(new Error("读取身体数据失败，请重试"));
      else p.resolve(result.data.result);
    }
  };
  callTool(name: (typeof readTools)[number], args = {}): Promise<unknown> {
    if (!this.nonce || this.disposed)
      return Promise.reject(new Error("宿主尚未初始化"));
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("读取超时，请重试"));
      }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      window.parent.postMessage(
        {
          protocol: "memoflow/1",
          nonce: this.nonce,
          method: "callTool",
          id,
          payload: { name, arguments: args },
        },
        "*",
      );
    });
  }
  dispose() {
    this.disposed = true;
    this.nonce = null;
    window.removeEventListener("message", this.receive);
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error("插件已停用"));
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
