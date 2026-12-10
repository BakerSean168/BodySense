import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import type { EmbedBridge } from "./bridge";
import { Workspace } from "./main";

// The test uses the real workspace, controls, business frames and navigation;
// only the WebGL renderer is mocked here. Real asset/rendering is verified separately.
vi.mock("@/features/body-canvas/components/BodyCanvasScene", () => ({
  default: () => <div data-testid="native-reference-scene" />,
}));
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
function stubBridge(readLocalProfile = vi.fn().mockResolvedValue(summary)) {
  return {
    readLocalProfile,
    listLocalAttachments: vi.fn().mockResolvedValue([]),
    listLocalNotes: vi.fn().mockResolvedValue([]),
    saveLocalIdentity: vi.fn().mockResolvedValue(summary),
    listLocalEquipment: vi.fn().mockResolvedValue({ items: [] }),
    createLocalEquipment: vi.fn(),
    updateLocalEquipment: vi.fn(),
    addLocalRecord: vi.fn().mockResolvedValue(summary),
    saveLocalProfile: vi.fn().mockResolvedValue(summary),
    readTrainingPlan: vi.fn().mockResolvedValue(notFound),
    readAssessment: vi.fn().mockResolvedValue(notFound),
  } as unknown as EmbedBridge;
}
function renderWorkspace(
  bridge: EmbedBridge,
  identity?: import("./bridge").HostProfileIdentity,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <Workspace bridge={bridge} selection={null} identity={identity} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}
describe("BodySense embedded native workspace", () => {
  it("opens the original 3D canvas directly, with the native icon dock and no duplicate toolbar", async () => {
    const bridge = stubBridge();
    renderWorkspace(bridge);
    expect(
      await screen.findByTestId(
        "native-reference-scene",
        {},
        { timeout: 10000 },
      ),
    ).toBeVisible();
    expect(screen.getByTestId("body-canvas-workspace")).toHaveAttribute(
      "data-embedded",
      "true",
    );
    expect(
      screen.getByRole("navigation", { name: "身体工作区导航" }),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "打开三维视图" })).toBeNull();
    expect(screen.queryByText("身体概览")).toBeNull();
    expect(
      screen.getByRole("navigation", { name: "身体工作区导航" }),
    ).toHaveClass("bc-dock");
    expect(screen.queryByRole("button", { name: "对话" })).toBeNull();
    expect(screen.queryByRole("button", { name: "首页" })).toBeNull();
    await waitFor(() =>
      expect(bridge.readLocalProfile).toHaveBeenCalledTimes(1),
    );
    expect(bridge.readTrainingPlan).not.toHaveBeenCalled();
    expect(bridge.readAssessment).not.toHaveBeenCalled();
  });
  it("renders the actual embedded workspace when the storage property itself throws", async () => {
    const previous = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("Sandboxed storage", "SecurityError");
      },
    });
    try {
      renderWorkspace(stubBridge());
      expect(
        await screen.findByTestId(
          "native-reference-scene",
          {},
          { timeout: 10000 },
        ),
      ).toBeVisible();
      expect(screen.queryByRole("alert")).toBeNull();
    } finally {
      if (previous) Object.defineProperty(window, "localStorage", previous);
      else Reflect.deleteProperty(window, "localStorage");
    }
  });
  it("opens original floating windows without remounting the canvas", async () => {
    const bridge = stubBridge();
    renderWorkspace(bridge);
    const scene = await screen.findByTestId(
      "native-reference-scene",
      {},
      { timeout: 10000 },
    );
    fireEvent.click(screen.getByRole("button", { name: "个人档案" }));
    expect(await screen.findByTestId("person-window")).toBeVisible();
    expect(await screen.findByText("170 cm")).toBeVisible();
    expect(bridge.readLocalProfile).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "训练计划" }));
    expect(await screen.findByTestId("training-window")).toBeVisible();
    expect(await screen.findByText("还没有训练计划")).toBeVisible();
    expect(bridge.readTrainingPlan).toHaveBeenCalled();
    expect(bridge.readAssessment).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "综合诊断" }));
    expect(await screen.findByTestId("diagnosis-window")).toBeVisible();
    expect(await screen.findByText("还没有诊断")).toBeVisible();
    expect(bridge.readAssessment).toHaveBeenCalled();
    expect(screen.getByTestId("native-reference-scene")).toBe(scene);
    expect(screen.getByRole("button", { name: "综合诊断" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTestId("person-window")).not.toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "关闭综合诊断" }));
    expect(screen.getByTestId("diagnosis-window")).not.toBeVisible();
    // Toggle all remaining windows closed without replacing the model.
    const active = screen
      .getByRole("navigation", { name: "身体工作区导航" })
      .querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    if (active) fireEvent.click(active);
    const next = screen
      .getByRole("navigation", { name: "身体工作区导航" })
      .querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    if (next) fireEvent.click(next);
    expect(screen.getByTestId("native-reference-scene")).toBe(scene);
  });
  it("offers first-use setup and saves only on explicit submission", async () => {
    const bridge = stubBridge(
      vi.fn().mockResolvedValue({
        ...summary,
        revision: 0,
        data: {
          ...summary.data,
          initialized: false,
          profile: null,
          records: [],
          recordCount: 0,
        },
      }),
    );
    renderWorkspace(bridge);
    expect(
      await screen.findByRole(
        "dialog",
        { name: "初始化身体档案" },
        { timeout: 10000 },
      ),
    ).toBeVisible();
    expect(bridge.saveLocalProfile).not.toHaveBeenCalled();
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuemax",
      "16",
    );
    fireEvent.click(screen.getByRole("button", { name: "退出初始化" }));
    expect(bridge.saveLocalProfile).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "个人档案" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "初始化身体档案" }),
    );
    expect(await screen.findByText("您的性别是？")).toBeVisible();
  });
  it("uses host identity and opens native personal details on right click", async () => {
    const bridge = stubBridge();
    renderWorkspace(bridge, { displayName: "MemoFlow Test", avatar: null });
    fireEvent.click(
      await screen.findByRole(
        "button",
        { name: "个人档案" },
        { timeout: 10000 },
      ),
    );
    const trigger = await screen.findByRole("button", {
      name: /MemoFlow Test/,
    });
    fireEvent.contextMenu(trigger);
    expect(await screen.findByTestId("person-identity")).toBeVisible();
    expect(screen.getByLabelText("昵称")).toBeDisabled();
    expect(screen.getByLabelText("生日")).toBeVisible();
    expect(screen.getByLabelText("自报性别")).toBeVisible();
    expect(bridge.saveLocalProfile).not.toHaveBeenCalled();
  });
  it("uses the native category menu for real category switching", async () => {
    const bridge = stubBridge();
    renderWorkspace(bridge);
    fireEvent.click(
      await screen.findByRole(
        "button",
        { name: "个人档案" },
        { timeout: 10000 },
      ),
    );
    expect(await screen.findByText("170 cm")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /档案分类.*身体记录/ }));
    fireEvent.click(screen.getByRole("option", { name: /器材/ }));
    expect(await screen.findByText("还没有器材")).toBeVisible();
    expect(screen.getByRole("button", { name: "添加器材" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: /档案分类.*器材/ }));
    fireEvent.click(screen.getByRole("option", { name: /报告/ }));
    expect(await screen.findByText("还没有报告")).toBeVisible();
  });
  it("reuses the native equipment add form and writes through the local bridge", async () => {
    const bridge = stubBridge();
    renderWorkspace(bridge);
    fireEvent.click(
      await screen.findByRole(
        "button",
        { name: "个人档案" },
        { timeout: 10000 },
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: /档案分类.*身体记录/ }));
    fireEvent.click(screen.getByRole("option", { name: /器材/ }));
    expect(await screen.findByText("还没有器材")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "添加器材" }));
    expect(
      await screen.findByRole("dialog", { name: "添加器材" }),
    ).toBeVisible();
    fireEvent.change(screen.getByPlaceholderText("例如：弹力带"), {
      target: { value: "弹力带" },
    });
    fireEvent.change(screen.getByPlaceholderText("阻力、重量等"), {
      target: { value: "轻阻力" },
    });
    const submit = screen.getByRole("button", { name: "添加" });
    expect(submit).toHaveAttribute("type", "button");
    fireEvent.click(submit);
    await waitFor(() => {
      expect(bridge.createLocalEquipment).toHaveBeenCalledWith(
        expect.objectContaining({
          display_name: "弹力带",
          notes: "轻阻力",
          availability: "available",
        }),
      );
    });
  });
  it("uses the native statement dialog to append a habit rather than editing onboarding", async () => {
    const bridge = stubBridge();
    renderWorkspace(bridge);
    fireEvent.click(
      await screen.findByRole(
        "button",
        { name: "个人档案" },
        { timeout: 10000 },
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: /档案分类.*身体记录/ }));
    fireEvent.click(screen.getByRole("option", { name: /生活习惯/ }));
    expect(await screen.findByText("还没有生活习惯")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "补充生活习惯" }));
    expect(
      await screen.findByRole("dialog", { name: "补充生活习惯" }),
    ).toBeVisible();
    fireEvent.change(screen.getByLabelText("你的描述"), {
      target: { value: "每天散步" },
    });
    const submit = screen.getByRole("button", { name: "保存" });
    expect(submit).toHaveAttribute("type", "button");
    fireEvent.click(submit);
    expect(bridge.addLocalRecord).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "lifestyle", statement: "每天散步" }),
    );
    expect(bridge.saveLocalProfile).not.toHaveBeenCalled();
  });
  it("keeps the profile read failure retryable", async () => {
    const read = vi.fn().mockRejectedValue(new Error("boom"));
    const bridge = stubBridge(read);
    renderWorkspace(bridge);
    fireEvent.click(
      await screen.findByRole(
        "button",
        { name: "个人档案" },
        { timeout: 10000 },
      ),
    );
    expect(await screen.findByText("个人档案读取失败")).toBeVisible();
    read.mockResolvedValue(summary);
    fireEvent.click(screen.getByRole("button", { name: /重试|重新读取/ }));
    expect(await screen.findByText("170 cm")).toBeVisible();
    expect(bridge.readLocalProfile).toHaveBeenCalled();
  });
});
