import { useEffect, useState, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/sonner";
import { Button } from "@/components/ui/Button";
import {
  EmbedBridge,
  applyTheme,
  type HostContext,
  type HostProfileIdentity,
  type SelectionSnapshot,
} from "./bridge";
import "../index.css";
import "./workspace.css";
import { EmbedErrorBoundary } from "./EmbedErrorBoundary";
import "@/features/body-canvas/body-canvas.css";

const client = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: 30000 } },
});

const CanvasHome = lazy(() =>
  import("./CanvasHome").then((m) => ({ default: m.CanvasHome })),
);

export function Workspace({
  bridge,
  selection,
  identity,
  themeMode = "light",
}: {
  bridge: EmbedBridge;
  selection: SelectionSnapshot | null;
  identity?: HostProfileIdentity;
  themeMode?: "light" | "dark";
}) {
  return (
    <div className="body-plugin-workspace">
      <EmbedErrorBoundary>
        <Suspense
          fallback={
            <div role="status" className="body-plugin-loading">
              正在加载身体工作区…
            </div>
          }
        >
          <div className="body-plugin-canvas">
            <CanvasHome
              bridge={bridge}
              selection={selection}
              identity={identity}
              themeMode={themeMode}
            />
          </div>
        </Suspense>
      </EmbedErrorBoundary>
    </div>
  );
}

type InitializeState = "pending" | "ok" | "failed";

// Mirrors the route-level error card: the handshake failed before any workspace
// data exists, so the whole embed shows a retryable failure state.
function InitializeFailure({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex min-h-dvh items-center justify-center bg-background p-6 text-foreground">
      <section
        role="alert"
        aria-labelledby="embed-initialize-error-title"
        className="w-full max-w-lg rounded-2xl border border-destructive/20 bg-card p-6 text-center shadow-sm"
      >
        <span className="mx-auto flex size-12 items-center justify-center rounded-full bg-destructive/10 text-destructive">
          <AlertTriangle className="size-5" aria-hidden="true" />
        </span>
        <h1
          id="embed-initialize-error-title"
          className="mt-4 text-lg font-semibold"
        >
          BodySense 暂时无法连接
        </h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          与 MemoFlow 的初始化握手没有完成。请重试；若问题持续，请稍后再试。
        </p>
        <Button type="button" className="mt-5" onClick={onRetry}>
          <RotateCcw className="size-4" aria-hidden="true" />
          重试
        </Button>
      </section>
    </div>
  );
}

export function App() {
  const [context, setContext] = useState<HostContext | null>(null);
  const [selection, setSelection] = useState<SelectionSnapshot | null>(null);
  const [identity, setIdentity] = useState<HostProfileIdentity>();
  const [bridge, setBridge] = useState<EmbedBridge | null>(null);
  const [initializeState, setInitializeState] =
    useState<InitializeState>("pending");
  useEffect(() => {
    const connection = new EmbedBridge((c) => {
      if (c) applyTheme(c);
      setContext(c);
    }, setSelection);
    setBridge(connection);
    const readSelection = () => {
      void connection
        .readHostContext(true)
        .catch(() => connection.readHostContext())
        .then(
          (result) => {
            setSelection(result.selection);
            setIdentity(result.profileIdentity);
          },
          () => setSelection(null),
        );
    };
    // The frozen protocol has the plugin initiate initialize. A rejected
    // handshake surfaces as its own failure state below, with a retry.
    void connection.initialize().then(
      () => {
        setInitializeState("ok");
        readSelection();
      },
      () => setInitializeState("failed"),
    );
    return () => {
      connection.dispose();
      client.clear();
    };
  }, []);
  useEffect(() => {
    if (!context) {
      client.clear();
      setSelection(null);
      setIdentity(undefined);
    }
  }, [context]);
  const retryInitialize = () => {
    if (!bridge) return;
    setInitializeState("pending");
    void bridge.initialize().then(
      () => {
        setInitializeState("ok");
        void bridge
          .readHostContext(true)
          .catch(() => bridge.readHostContext())
          .then(
            (result) => {
              setSelection(result.selection);
              setIdentity(result.profileIdentity);
            },
            () => setSelection(null),
          );
      },
      () => setInitializeState("failed"),
    );
  };
  if (initializeState === "failed")
    return <InitializeFailure onRetry={retryInitialize} />;
  if (!context || !bridge)
    return <p role="status">等待 MemoFlow 初始化 BodySense…</p>;
  // Hidden/disposed iframe unmounts WebGL and query subscribers.
  if (!context.visible) return null;
  return (
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <Workspace
          bridge={bridge}
          selection={selection}
          identity={identity}
          themeMode={context.theme.mode ?? "light"}
        />
        <Toaster />
      </QueryClientProvider>
    </MemoryRouter>
  );
}
const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <EmbedErrorBoundary>
      <App />
    </EmbedErrorBoundary>,
  );
