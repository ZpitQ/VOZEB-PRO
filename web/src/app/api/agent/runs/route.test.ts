import { seriesPrompt } from "@/lib/ecommerce-tools";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    after: vi.fn(),
    getCurrentUser: vi.fn(),
    getAuthSettings: vi.fn(),
    checkRateLimit: vi.fn(),
    countActiveStoredGenerationTasks: vi.fn(),
    withGenerationConcurrencyLimit: vi.fn(),
    runGenerationTaskRecoveryBatch: vi.fn(),
    createAgentRun: vi.fn(),
    getAgentRunByClientRequestId: vi.fn(),
    listAgentRuns: vi.fn(),
    selectCurrentSceneBaseline: vi.fn(),
}));

vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: mocks.after }));
vi.mock("@/lib/auth/session", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/auth/store", () => ({ getAuthSettings: mocks.getAuthSettings }));
vi.mock("@/lib/server/security", () => ({ checkRateLimit: mocks.checkRateLimit }));
vi.mock("@/lib/server/generation-task-store", () => ({ withGenerationConcurrencyLimit: mocks.withGenerationConcurrencyLimit }));
vi.mock("@/lib/server/generation-task-recovery-service", () => ({ runGenerationTaskRecoveryBatch: mocks.runGenerationTaskRecoveryBatch }));
vi.mock("@/lib/server/agent-run-store", () => ({ selectCurrentSceneBaseline: mocks.selectCurrentSceneBaseline, createAgentRun: mocks.createAgentRun, getAgentRunByClientRequestId: mocks.getAgentRunByClientRequestId, listAgentRuns: mocks.listAgentRuns }));
vi.mock("@/lib/server/internal-origin", () => ({ resolveInternalOrigin: vi.fn(() => "http://localhost") }));

import { GET, maxDuration, POST } from "./route";

describe("POST /api/agent/runs", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.getCurrentUser.mockResolvedValue({ id: "user" });
        mocks.getAuthSettings.mockResolvedValue({ generationConcurrency: { agent: 2 } });
        mocks.checkRateLimit.mockReturnValue({ allowed: true });
        mocks.countActiveStoredGenerationTasks.mockResolvedValue(0);
        mocks.withGenerationConcurrencyLimit.mockImplementation(async (_userId, _type, _staleMs, _limit, handler) => handler());
        mocks.getAgentRunByClientRequestId.mockResolvedValue(null);
    });

    it("keeps Agent recovery alive while long media children are running", () => {
        expect(maxDuration).toBeGreaterThanOrEqual(40 * 60);
    });

    const series = { ...validInput(), clientRequestId: "series-one", conversationId: "conversation", assetIds: ["base"], modelIds: ["model"], preferences: { mode: "image", image: { count: 1 } }, prompt: seriesPrompt("正面平视") };
    it("accepts a series view without a Skill for the user's valid scene", async () => {
        mocks.selectCurrentSceneBaseline.mockResolvedValueOnce({ id: "base" });
        mocks.createAgentRun.mockResolvedValue({ run: { id: "series-run", userId: "user" }, created: true });
        const response = await POST(request(series));
        expect(await response.json()).toMatchObject({ data: { run: { id: "series-run" }, created: true } });
    });
    it.each([
        { skillIds: ["other"] },
        { assetIds: ["base", "more"] },
        { modelIds: ["a", "b"] },
        { preferences: { mode: "image", image: { count: 2 } } },
        { preferences: { mode: "video", image: { count: 1 } } },
        { prompt: "随意重画" },
        { assetIds: ["unavailable"] },
    ])("rejects invalid series input %j before scheduling", async (patch) => {
        mocks.selectCurrentSceneBaseline.mockImplementation(async (_conversation, id) => (id === "base" ? { id } : null));
        const response = await POST(request({ ...series, ...patch }));
        expect(response.status).toBe(400);
        expect(mocks.createAgentRun).not.toHaveBeenCalled();
    });
    it.each(["ecommerce-image", "old-custom"])("rejects the retired %s selection before admission", async (id) => {
        const response = await POST(request({ ...validInput(), skillIds: [id] }));
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ msg: expect.stringContaining("刷新") });
        expect(mocks.createAgentRun).not.toHaveBeenCalled();
        expect(mocks.withGenerationConcurrencyLimit).not.toHaveBeenCalled();
    });
    it("requires authentication", async () => {
        mocks.getCurrentUser.mockResolvedValue(null);
        const response = await POST(request(validInput()));
        expect(response.status).toBe(401);
    });

    it("enforces chat surface invariants before creating a run", async () => {
        const response = await POST(request({ ...validInput(), projectId: "project" }));
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ msg: "普通对话不接受项目或快照" });
        expect(mocks.createAgentRun).not.toHaveBeenCalled();
    });

    it("returns an existing idempotent run before rate and concurrency checks", async () => {
        mocks.getAgentRunByClientRequestId.mockResolvedValue({ id: "existing-run", userId: "user", clientRequestId: "request-one" });
        const response = await POST(request(validInput()));
        expect(await response.json()).toMatchObject({ data: { run: { id: "existing-run" }, created: false } });
        expect(mocks.checkRateLimit).not.toHaveBeenCalled();
        expect(mocks.withGenerationConcurrencyLimit).not.toHaveBeenCalled();
        expect(mocks.createAgentRun).not.toHaveBeenCalled();
    });

    it("asks for a single background before scheduling contradictory instructions", async () => {
        const response = await POST(request({ ...validInput(), prompt: "换成纯白背景，同时完整保留原客厅" }));
        expect(response.status).toBe(400);
        expect(await response.text()).toContain("请选择");
        expect(mocks.createAgentRun).not.toHaveBeenCalled();
    });
    it("creates a pre-scheduled run and queues recovery without a second task update", async () => {
        const run = { id: "new-run", userId: "user", clientRequestId: "request-one" };
        mocks.createAgentRun.mockResolvedValue({ run, conversation: { id: "conversation" }, created: true });
        const response = await POST(request(validInput()));
        expect(await response.json()).toMatchObject({ data: { run: { id: "new-run" }, conversation: { id: "conversation" }, created: true } });
        expect(mocks.createAgentRun).toHaveBeenCalledWith(
            "user",
            {
                ...validInput(),
                conversationId: undefined,
                modelIds: [],
            },
            undefined,
        );
        expect(mocks.after).toHaveBeenCalledWith(expect.any(Function));
    });
});

describe("GET /api/agent/runs", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.getCurrentUser.mockResolvedValue({ id: "user" });
        mocks.listAgentRuns.mockResolvedValue([]);
    });
    it.each(["surface=canvas", "surface=drama", "projectId=retired"])("does not broaden a retired filter to all runs: %s", async (query) => {
        const response = await GET(new Request(`http://localhost/api/agent/runs?${query}`));
        expect(response.status).toBe(400);
        expect(mocks.listAgentRuns).not.toHaveBeenCalled();
    });
    it("passes entity filters to the store instead of filtering a fixed in-memory page", async () => {
        const response = await GET(new Request("http://localhost/api/agent/runs?conversationId=conversation-one"));

        expect(response.status).toBe(200);
        expect(mocks.listAgentRuns).toHaveBeenCalledWith({ userId: "user", conversationId: "conversation-one", surface: "chat", statuses: undefined, limit: 50 });
    });

    it("queries the latest active run directly for workspace recovery", async () => {
        mocks.listAgentRuns.mockResolvedValue([{ id: "active-run", userId: "user", status: "running" }]);
        const response = await GET(new Request("http://localhost/api/agent/runs?surface=chat&status=active&limit=1"));

        expect(response.status).toBe(200);
        expect(mocks.listAgentRuns).toHaveBeenCalledWith({ userId: "user", conversationId: "", surface: "chat", statuses: ["planning", "running", "paused"], limit: 1 });
        expect(mocks.after).not.toHaveBeenCalled();
        expect(mocks.runGenerationTaskRecoveryBatch).not.toHaveBeenCalled();
    });
});

function request(body: unknown) {
    return new Request("http://localhost/api/agent/runs", { method: "POST", headers: { "content-type": "application/json", cookie: "session=test" }, body: JSON.stringify(body) });
}

function validInput() {
    return { clientRequestId: "request-one", surface: "chat", prompt: "生成一张图", assetIds: [] };
}
