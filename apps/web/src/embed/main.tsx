import { lazy, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { AlertTriangle, RotateCcw } from "lucide-react";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { BodyOverview } from "../features/consultation/components/workbench/BodyOverview";
import { Button } from "@/components/ui/Button";
import {
  EmbedBridge,
  applyTheme,
  type HostContext,
  type SelectionSnapshot,
} from "./bridge";
import { WriteClosurePanel } from "./WriteClosurePanel";
import "../index.css";

const BodyExplorer3D = lazy(
  () => import("../features/body-explorer/components/BodyExplorer3D"),
);
const client = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: 30000 } },
});

export function Workspace({
  bridge,
  selection,
}: {
  bridge: EmbedBridge;
  selection: SelectionSnapshot | null;
}) {
  const [show3D, setShow3D] = useState(false);
  const [failed3D, setFailed3D] = useState(false);
  const query = useQuery({
    queryKey: ["bodysense", "summary"],
    queryFn: () => bridge.readBodySummary(),
  });
  return (
    <main className="mx-auto max-w-4xl p-6">
      <h1>身体概览</h1>
      {query.isPending && <p role="status">正在读取本地身体记录…</p>}
      {query.isError && (
        <div role="alert">
          <p>身体记录读取失败</p>
          <button onClick={() => void query.refetch()}>重试</button>
        </div>
      )}
      {query.data && (
        <>
          <p>
            修订 {query.data.revision} · {query.data.status}
          </p>
          {/* Existing selector remains authoritative; records transport awaits its frozen DTO. */}
          <BodyOverview
            snapshot={
              query.data.status === "empty"
                ? {
                    user_id: "local",
                    current_revision: 0,
                    facts: [],
                    observations: [],
                    episodes: [],
                    hypotheses: [],
                  }
                : null
            }
          />
          <dl className="grid grid-cols-2 gap-3" aria-label="本地记录数量">
            <div>
              <dt>测量</dt>
              <dd>{query.data.data.measurementCount}</dd>
            </div>
            <div>
              <dt>身体事实</dt>
              <dd>{query.data.data.factCount}</dd>
            </div>
            <div>
              <dt>Episode</dt>
              <dd>{query.data.data.episodeCount}</dd>
            </div>
            <div>
              <dt>安全限制记录</dt>
              <dd>{query.data.data.restrictionCount}</dd>
            </div>
          </dl>
          <button
            disabled={!query.data.data.assetsAvailable || failed3D}
            onClick={() => setShow3D(!show3D)}
          >
            {show3D ? "关闭三维视图" : "打开三维视图"}
          </button>
          {!query.data.data.assetsAvailable && (
            <p>本地解剖资源尚未安装，三维视图暂不可用。</p>
          )}
          {show3D && !failed3D && (
            <Suspense fallback={<p role="status">加载三维视图…</p>}>
              <BodyExplorer3D
                selectedAnatomyId={null}
                onSelectedAnatomyIdChange={() => {}}
                mode="region"
                onModeChange={() => {}}
                onFatalError={() => {
                  setFailed3D(true);
                  setShow3D(false);
                }}
                diagnosticSessionId="embed"
                attemptId="local"
              />
            </Suspense>
          )}
          {failed3D && (
            <p role="alert">三维资源加载失败。可继续使用身体概览。</p>
          )}
        </>
      )}
      <WriteClosurePanel bridge={bridge} selection={selection} />
    </main>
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
      void connection.readHostContext().then(
        (result) => setSelection(result.selection),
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
    }
  }, [context]);
  const retryInitialize = () => {
    if (!bridge) return;
    setInitializeState("pending");
    void bridge.initialize().then(
      () => {
        setInitializeState("ok");
        void bridge.readHostContext().then(
          (result) => setSelection(result.selection),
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
        <Workspace bridge={bridge} selection={selection} />
      </QueryClientProvider>
    </MemoryRouter>
  );
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
