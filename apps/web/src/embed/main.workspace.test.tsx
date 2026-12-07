import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { EmbedBridge, SelectionSnapshot } from "./bridge";
import { Workspace } from "./main";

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

function renderWorkspace(
  bridge: EmbedBridge,
  selection: SelectionSnapshot | null = null,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <Workspace bridge={bridge} selection={selection} />
    </QueryClientProvider>,
  );
}

function stubBridge(readBodySummary: ReturnType<typeof vi.fn>) {
  return {
    readBodySummary,
    readTrainingPlan: vi.fn().mockResolvedValue(notFound),
    readAssessment: vi.fn().mockResolvedValue(notFound),
  } as unknown as EmbedBridge;
}

describe("Workspace summary read path", () => {
  it("loads the summary through the typed bridge method", async () => {
    const readBodySummary = vi.fn().mockResolvedValue(summary);
    renderWorkspace(stubBridge(readBodySummary));

    expect(await screen.findByText("23")).toBeVisible();
    expect(readBodySummary).toHaveBeenCalledTimes(1);
    expect(screen.getByText("修订 9 · available")).toBeVisible();
    expect(screen.getByText("12")).toBeVisible();
    expect(screen.getByText("34")).toBeVisible();
    expect(screen.getByText("45")).toBeVisible();
    expect(screen.getByRole("button", { name: "打开三维视图" })).toBeDisabled();
    expect(
      screen.getByText("本地解剖资源尚未安装，三维视图暂不可用。"),
    ).toBeVisible();
  });

  it("shows the failure state and retries through the same method", async () => {
    const readBodySummary = vi
      .fn()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(summary);
    renderWorkspace(stubBridge(readBodySummary));

    expect(await screen.findByText("身体记录读取失败")).toBeVisible();
    screen.getByRole("button", { name: "重试" }).click();

    expect(await screen.findByText("23")).toBeVisible();
    expect(readBodySummary).toHaveBeenCalledTimes(2);
  });
});
