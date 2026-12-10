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
  source: "bodysense.body/profile",
  asOf: "2026-12-07T00:00:00Z",
  revision: 9,
  status: "available",
  data: {
    initialized: true,
    profile: { nickname: "fixture" },
    records: [
      {
        id: "test",
        kind: "measurement",
        label: "身高",
        text: "170 cm",
        observedAt: "2026-12-07T00:00:00Z",
      },
    ],
    equipment: [],
    recordCount: 1,
    habitCount: 0,
    equipmentCount: 0,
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
  call.capability === "plugin.bodysense.body.ui.profile.get"
    ? summary
    : notFound;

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
  document.documentElement.classList.remove("dark");
  delete document.documentElement.dataset.bodysenseHostTheme;
  document.documentElement.style.removeProperty("color-scheme");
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

    expect(
      await screen.findByRole(
        "navigation",
        { name: "身体工作区导航" },
        { timeout: 10000 },
      ),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "个人档案" }));
    expect(
      await screen.findByText("170 cm", {}, { timeout: 10000 }),
    ).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      host.frozenRequests.filter(
        (envelope) => envelope.method === "initialize",
      ),
    ).toHaveLength(2);
  });

  it("inherits dark mode and updates the existing canvas and open profile without remounting", async () => {
    const host = openHost({ onCall, themeMode: "dark" });
    render(<App />);
    const nav = await screen.findByRole(
      "navigation",
      { name: "身体工作区导航" },
      { timeout: 10000 },
    );
    const canvas = nav.closest(".bc-workspace");
    expect(canvas).toHaveClass("bc-dark");
    expect(document.documentElement).toHaveClass("dark");
    fireEvent.click(screen.getByRole("button", { name: "个人档案" }));
    expect(await screen.findByText("170 cm")).toBeVisible();
    act(() => host.pushTheme("light", "unrelated-session"));
    expect(canvas).toHaveClass("bc-dark");
    act(() => host.pushTheme("light"));
    expect(canvas).not.toHaveClass("bc-dark");
    expect(document.documentElement).not.toHaveClass("dark");
    expect(screen.getByText("170 cm")).toBeVisible();
    expect(nav.closest(".bc-workspace")).toBe(canvas);
    act(() => host.pushTheme("dark"));
    expect(canvas).toHaveClass("bc-dark");
    expect(
      host.frozenRequests.filter((x) => x.method === "initialize"),
    ).toHaveLength(1);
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
