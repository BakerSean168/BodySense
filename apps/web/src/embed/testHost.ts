import type { EmbedBridge } from "./bridge";

export interface HostCall {
  capability: string;
  input: unknown;
}

/** A host-side rejection shaped like the frozen `{ ok: false }` receipt. */
export class HostFailure extends Error {
  constructor(
    readonly code: string,
    message = code,
    readonly details?: string,
  ) {
    super(message);
    this.name = "HostFailure";
  }
}

export interface HostScript {
  readonly onCall: (call: HostCall) => unknown | Promise<unknown>;
  /**
   * Answers the initialize handshake. Defaults to accepting it; "reject" sends
   * the frozen error receipt and "ignore" models a host that never replies.
   */
  readonly answerInitialize?: () => "accept" | "reject" | "ignore";
  /** Frozen hostContext result, including the host-owned selection. */
  readonly hostContext?: () => unknown;
  readonly themeMode?: "light" | "dark";
}

const InitializeReceipt = {
  protocolVersion: 1,
  plugin: { id: "bodysense.body", version: "0.1.0" },
  theme: {
    mode: "light",
    accent: "teal",
    color: {
      background: "#fff",
      surface: "#fff",
      foreground: "#111",
      muted: "#777",
      border: "#ddd",
      accent: "#0a7",
      danger: "#c00",
    },
    radius: { sm: "2px", md: "4px", lg: "8px" },
    typography: { fontFamily: "sans-serif", fontSizeBase: "16px" },
  },
} as const;

/**
 * Stands in for the MemoFlow parent frame. It answers frozen protocol 1 only:
 * anything else (the retired `memoflow/1` request envelope) is recorded but
 * never answered, which is how the legacy read path exposes itself.
 */
export class FakeHost {
  readonly envelopes: Array<Record<string, unknown>> = [];
  readonly calls: HostCall[] = [];
  readonly contextRequests: Array<Record<string, unknown>> = [];
  private originalParent: PropertyDescriptor | undefined;

  constructor(private readonly script: HostScript) {}

  install() {
    this.originalParent = Object.getOwnPropertyDescriptor(window, "parent");
    Object.defineProperty(window, "parent", {
      configurable: true,
      value: this,
    });
  }

  restore() {
    if (this.originalParent)
      Object.defineProperty(window, "parent", this.originalParent);
    else Reflect.deleteProperty(window, "parent");
  }

  get frozenRequests(): Array<Record<string, unknown>> {
    return this.envelopes.filter((envelope) => envelope.protocol === 1);
  }

  postMessage(data: Record<string, unknown>) {
    this.envelopes.push(data);
    if (data.protocol !== 1) return;
    if (data.method === "initialize") {
      const answer = this.script.answerInitialize?.() ?? "accept";
      if (answer === "ignore") return;
      if (answer === "reject") {
        this.reject(
          String(data.id),
          new HostFailure("BRIDGE_TARGET_REJECTED", "Unavailable"),
        );
        return;
      }
      this.reply(String(data.id), {
        ...InitializeReceipt,
        theme: {
          ...InitializeReceipt.theme,
          mode: this.script.themeMode ?? "light",
        },
      });
      return;
    }
    if (data.method === "hostContext") {
      this.contextRequests.push(data);
      this.reply(
        String(data.id),
        this.script.hostContext?.() ?? { revision: 0, entities: [] },
      );
      return;
    }
    if (data.method === "callTool") {
      const params = (data.params ?? {}) as {
        capability?: unknown;
        input?: unknown;
      };
      const call = {
        capability: String(params.capability),
        input: params.input,
      };
      this.calls.push(call);
      void (async () => {
        try {
          this.reply(String(data.id), {
            result: await this.script.onCall(call),
          });
        } catch (error) {
          this.reject(String(data.id), error);
        }
      })();
    }
  }

  private reply(id: string, result: unknown) {
    this.deliver({ protocol: 1, id, ok: true, result });
  }

  private reject(id: string, error: unknown) {
    this.deliver({
      protocol: 1,
      id,
      ok: false,
      error:
        error instanceof HostFailure
          ? { code: error.code, message: error.message, details: error.details }
          : { code: "BRIDGE_TARGET_REJECTED", message: "Unavailable" },
    });
  }

  private deliver(data: unknown) {
    window.dispatchEvent(
      new MessageEvent("message", {
        data,
        source: this as unknown as MessageEventSource,
      }),
    );
  }

  pushTheme(mode: "light" | "dark", session = SESSION) {
    this.deliver({
      event: "themeChanged",
      session,
      theme: { ...InitializeReceipt.theme, mode },
    });
  }

  /** Push the frozen selectionChanged event to the plugin frame. */
  pushSelection(selection: unknown) {
    this.deliver({ event: "selectionChanged", selection });
  }
}

export function useSession(session: string) {
  window.history.replaceState({}, "", `/?session=${session}`);
}

export async function connect(
  bridge: EmbedBridge,
  host: FakeHost,
): Promise<void> {
  host.install();
  useSession(SESSION);
  await bridge.initialize();
}

export const SESSION = "session-1234567890";
