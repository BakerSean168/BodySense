import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./main";
import {
  FakeHost,
  SESSION,
  useSession,
  type HostCall,
  type HostScript,
} from "./testHost";

const summary = {
  source: "bodysense.body",
  asOf: "2026-12-07T00:00:00Z",
  revision: 9,
  status: "available",
  data: {
    factCount: 12,
    measurementCount: 23,
    episodeCount: 34,
    restrictionCount: 45,
    assetsAvailable: false,
  },
};

const notFound = {
  source: "bodysense.body/assessment",
  asOf: "2026-12-07T00:00:00Z",
  revision: 0,
  status: "not_found",
  data: null,
};
const onCall = (call: HostCall) =>
  call.capability === "plugin.bodysense.body.summary" ? summary : notFound;

const live: FakeHost[] = [];

function openHost(script: HostScript) {
  const host = new FakeHost(script);
  live.push(host);
  host.install();
  useSession(SESSION);
  return host;
}

afterEach(() => {
  cleanup();
  for (const host of live.splice(0)) host.restore();
  vi.useRealTimers();
});

describe("embed initialize handshake", () => {
  it("shows a dedicated failure state when the host rejects initialize", async () => {
    openHost({ onCall: () => summary, answerInitialize: () => "reject" });
    render(<App />);

    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.getByText("BodySense 暂时无法连接")).toBeVisible();
    expect(screen.queryByText("等待 MemoFlow 初始化 BodySense…")).toBeNull();
  });

  it("re-handshakes on retry and loads the workspace once the host accepts", async () => {
    let accept = false;
    const host = openHost({
      onCall,
      answerInitialize: () => (accept ? "accept" : "reject"),
    });
    render(<App />);

    expect(await screen.findByRole("alert")).toBeVisible();

    accept = true;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));

    expect(await screen.findByText("修订 9 · available")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      host.frozenRequests.filter(
        (envelope) => envelope.method === "initialize",
      ),
    ).toHaveLength(2);
  });

  it("shows the failure state when the handshake never answers", async () => {
    vi.useFakeTimers();
    openHost({ onCall: () => summary, answerInitialize: () => "ignore" });
    render(<App />);

    expect(screen.getByText("等待 MemoFlow 初始化 BodySense…")).toBeVisible();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });

    expect(screen.getByRole("alert")).toBeVisible();
    expect(screen.queryByText("等待 MemoFlow 初始化 BodySense…")).toBeNull();
  });
});
