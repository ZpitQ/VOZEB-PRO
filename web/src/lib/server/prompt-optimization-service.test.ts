import { beforeEach, describe, expect, it, vi } from "vitest";

import { getAuthSettings, refundUserPoints } from "@/lib/auth/store";
import { resolveLogicalModelCandidates } from "@/lib/server/logical-model-router";
import { requestStructuredText } from "@/lib/server/text-planning-runtime";
import { optimizeCreativePrompt } from "./prompt-optimization-service";

vi.mock("@/lib/auth/store", () => ({ getAuthSettings: vi.fn(), refundUserPoints: vi.fn() }));
vi.mock("@/lib/server/logical-model-router", () => ({ resolveLogicalModelCandidates: vi.fn() }));
vi.mock("@/lib/server/text-planning-runtime", () => ({
    rankTextPlanningCandidates: <T>(items: T[]) => items,
    requestStructuredText: vi.fn(),
}));

const candidate = {
    channelId: "text-channel",
    upstreamModel: "grok-4.5",
    channel: { id: "text-channel", name: "文本渠道", baseUrl: "https://example.com/v1", apiKey: "secret", apiFormat: "openai", models: ["grok-4.5"], enabled: true },
};

describe("prompt optimization service", () => {
    beforeEach(() => {
        vi.mocked(getAuthSettings)
            .mockReset()
            .mockResolvedValue({ ecommerceRules: { photography: "PHOTO_TAG", scene: "SCENE_TAG", optimization: "OPT_TAG" }, site: { title: "星河创作" }, defaultModels: { textModel: "planner" } } as Awaited<ReturnType<typeof getAuthSettings>>);
        vi.mocked(resolveLogicalModelCandidates)
            .mockReset()
            .mockReturnValue([candidate] as ReturnType<typeof resolveLogicalModelCandidates>);
        vi.mocked(requestStructuredText).mockReset();
        vi.mocked(refundUserPoints).mockReset();
    });

    it("uses the default text model once and returns a valid public prompt", async () => {
        vi.mocked(requestStructuredText).mockResolvedValue({ arguments: JSON.stringify({ optimizedPrompt: "生成一张清晰的国风角色海报，保留青色长袍。" }), headers: new Headers(), protocol: "chat", elapsedMs: 10 });

        const result = await optimizeCreativePrompt({ origin: "http://localhost:3000", cookie: "session=1", userId: "user-one", requestId: "request-one", prompt: "做个国风角色海报 青衣", mode: "image" });

        expect(result).toBe("生成一张清晰的国风角色海报，保留青色长袍。");
        expect(requestStructuredText).toHaveBeenCalledTimes(1);
        expect(requestStructuredText).toHaveBeenCalledWith(
            expect.objectContaining({
                messages: expect.arrayContaining([expect.objectContaining({ role: "system", content: expect.stringContaining("你是 星河创作 提示词编辑器") }), expect.objectContaining({ role: "user", content: "做个国风角色海报 青衣" })]),
            }),
        );
        expect(new Headers(vi.mocked(requestStructuredText).mock.calls[0]![0].headers).get("x-vozeb-pro-logical-model")).toBe("planner");
    });

    it.each([
        ["@图片1 品牌ABC，2张，1:1，保留文字HELLO，不要加配件", "商品展示", "商品主图"],
        ["把@图片2放入@图片1的场景，参考@图片3光线", "场景创作", "商品融入场景"],
        ["只把墙改成浅灰，别动沙发", "局部修改", ""],
        ["简洁一点", "意图不明", ""],
    ])("uses only optimization rules: %s", async (prompt, strategy, tool) => {
        vi.mocked(requestStructuredText).mockResolvedValue({ arguments: JSON.stringify({ optimizedPrompt: prompt + "。" }), headers: new Headers(), protocol: "chat", elapsedMs: 10 });
        await optimizeCreativePrompt({ origin: "http://localhost", cookie: "", userId: "user", requestId: "request", prompt, mode: "image", context: { tool, strictMask: false, continuation: false, references: ["场景", "商品", "光线"] } });
        const messages = vi.mocked(requestStructuredText).mock.calls[0]![0].messages;
        expect(messages[0].content).toContain(strategy);
        expect(messages[0].content).toContain("OPT_TAG");
        expect(messages[0].content).not.toMatch(/PHOTO_TAG|SCENE_TAG/);
    });
    it("does not turn product scale into an image resolution lock during optimization", async () => {
        vi.mocked(requestStructuredText).mockResolvedValue({ arguments: JSON.stringify({ optimizedPrompt: "将柜子融入场景，保持原图尺寸不变。" }), headers: new Headers(), protocol: "chat", elapsedMs: 10 });
        await expect(optimizeCreativePrompt({ origin: "http://localhost", cookie: "", userId: "user", requestId: "request", prompt: "将柜子融入场景，保持柜子的原有尺寸不变", mode: "image" })).rejects.toThrow("有效提示词");
    });
    it("rejects editing instructions returned instead of a public draft", async () => {
        vi.mocked(requestStructuredText).mockResolvedValue({ arguments: JSON.stringify({ optimizedPrompt: "请将提示词整理得简洁、清晰，保留原文中的主体。" }), headers: new Headers(), protocol: "chat", elapsedMs: 10 });
        await expect(optimizeCreativePrompt({ origin: "http://localhost", cookie: "", userId: "user", requestId: "request", prompt: "简洁一点", mode: "image" })).rejects.toThrow("有效提示词");
    });
    it.each(["", "字".repeat(4001), "@图片2 替换为其他商品", "@图片1 OPT_TAG", "@图片1 保留ABC，3张"])("refunds unsafe or invalid edits %#", async (optimizedPrompt) => {
        vi.mocked(requestStructuredText).mockResolvedValue({ arguments: JSON.stringify({ optimizedPrompt }), headers: new Headers({ "x-vozeb-pro-points-cost": "1", "x-vozeb-pro-points-record-id": "invalid" }), protocol: "chat", elapsedMs: 10 });
        await expect(optimizeCreativePrompt({ origin: "http://localhost", cookie: "", userId: "user", requestId: "request", prompt: "@图片1 品牌ABC，2张", mode: "image" })).rejects.toThrow("有效提示词");
        expect(refundUserPoints).toHaveBeenCalledWith("user", "planner", 1, "text", 1, undefined, "invalid");
    });
    it("refunds an invalid charged response instead of accepting hidden or empty output", async () => {
        vi.mocked(requestStructuredText).mockResolvedValue({
            arguments: JSON.stringify({ explanation: "内部分析" }),
            headers: new Headers({ "x-vozeb-pro-points-cost": "3", "x-vozeb-pro-points-record-id": "points-one" }),
            protocol: "chat",
            elapsedMs: 10,
        });

        await expect(optimizeCreativePrompt({ origin: "http://localhost:3000", cookie: "session=1", userId: "user-one", requestId: "request-one", prompt: "优化这句话", mode: "agent" })).rejects.toThrow("默认文本模型没有返回有效提示词");
        expect(refundUserPoints).toHaveBeenCalledWith("user-one", "planner", 3, "text", 1, undefined, "points-one");
    });

    it("fails clearly when no default text binding is available", async () => {
        vi.mocked(resolveLogicalModelCandidates).mockReturnValue([]);

        await expect(optimizeCreativePrompt({ origin: "http://localhost:3000", cookie: "", userId: "user-one", requestId: "request-one", prompt: "优化这句话", mode: "agent" })).rejects.toMatchObject({ status: 503 });
        expect(requestStructuredText).not.toHaveBeenCalled();
    });
});
