import { describe, expect, it } from "vitest";

import { agentPlanToolForMode, directAgentPlan, directGenerationPreferences, normalizeTasks, readFunctionCallResult } from "./agent-run-execution";
import { resolveAgentTaskRatio } from "./agent-run-task-input";

describe("agentPlanToolForMode", () => {
    it("将显式图片模式收紧到规划工具 schema", () => {
        expect(agentPlanToolForMode("image").parameters.properties.deliverables.items.properties.type.enum).toEqual(["image"]);
    });
});

describe("directAgentPlan", () => {
    it("使用用户指定的媒体模型创建单任务计划", () => {
        const plan = directAgentPlan([{ id: "image-pro", name: "专业图片模型", capability: "image", capabilityProfile: undefined }], "生成商品主图", ["asset-one"]);

        expect(plan.deliverables).toEqual([
            expect.objectContaining({
                id: "direct-model-task-1",
                type: "image",
                model: "image-pro",
                prompt: "生成商品主图",
                assetIds: ["asset-one"],
            }),
        ]);
        expect(plan.decisions?.[0]).toMatchObject({ label: "模型", value: "专业图片模型" });
    });

    it("拒绝把文本规划模型作为直接媒体模型", () => {
        expect(() => directAgentPlan([{ id: "planner", name: "规划模型", capability: "text", capabilityProfile: undefined }], "你好", [])).toThrow("当前模型不支持直接生成媒体");
    });

    it("把多模型图片数量按本轮总数分配而不是逐模型倍增", () => {
        const models = [
            { id: "image-a", name: "模型 A", capability: "image" as const, capabilityProfile: undefined },
            { id: "image-b", name: "模型 B", capability: "image" as const, capabilityProfile: undefined },
        ];
        const plan = directAgentPlan(models, "生成两张竖图", [], { mode: "image", image: { count: 2, size: "9:16" } });

        expect(plan.deliverables.map((item) => ({ model: item.model, count: item.count }))).toEqual([
            { model: "image-a", count: 1 },
            { model: "image-b", count: 1 },
        ]);
        expect(directGenerationPreferences({ image: { count: 2, size: "9:16" } })).toEqual({ image: { count: undefined, size: "9:16" } });
    });

    it("多模型数量不足时仍保留每个模型，并按各自容量分配总量", () => {
        const models = [
            { id: "image-a", name: "模型 A", capability: "image" as const, capabilityProfile: { maxBatchSize: 2 } },
            { id: "image-b", name: "模型 B", capability: "image" as const, capabilityProfile: { maxBatchSize: 4 } },
        ];

        expect(directAgentPlan(models, "生成对比图", [], { mode: "image", image: { count: 1 } }).deliverables.map((item) => ({ model: item.model, count: item.count }))).toEqual([
            { model: "image-a", count: 1 },
            { model: "image-b", count: 1 },
        ]);
        expect(directAgentPlan(models, "生成六张对比图", [], { mode: "image", image: { count: 6 } }).deliverables.map((item) => ({ model: item.model, count: item.count }))).toEqual([
            { model: "image-a", count: 2 },
            { model: "image-b", count: 4 },
        ]);
        expect(() => directAgentPlan(models, "生成七张对比图", [], { mode: "image", image: { count: 7 } })).toThrow("无法承载当前生成总数");
    });

    it("保留零积分文本流水用于失败时撤销套餐次数", () => {
        expect(readFunctionCallResult("{}", new Headers({ "x-vozeb-pro-points-cost": "0", "x-vozeb-pro-points-record-id": "free-agent-plan" }))).toMatchObject({ pointsCost: 0, pointsRecordId: "free-agent-plan" });
    });

    it("统一按文字尺寸、锁定尺寸、参考图、规划和默认值排序", () => {
        const base = { type: "image" as const, configuredImageSize: "1824x1024", reference: { type: "image" as const, width: 1024, height: 1536 }, plannedRatio: "1:1", globalSize: "4:3" };

        expect(resolveAgentTaskRatio({ ...base, requestedImageSize: "1280x720" })).toBe("1280x720");
        expect(resolveAgentTaskRatio(base)).toBe("1824x1024");
        expect(resolveAgentTaskRatio({ ...base, configuredImageSize: "16:9", configuredSizeExplicit: true })).toBe("16:9");
        expect(resolveAgentTaskRatio({ ...base, configuredImageSize: undefined })).toBe("2:3");
        expect(resolveAgentTaskRatio({ ...base, configuredImageSize: undefined, reference: undefined })).toBe("1:1");
        expect(resolveAgentTaskRatio({ ...base, configuredImageSize: undefined, reference: undefined, plannedRatio: undefined })).toBe("4:3");
        expect(resolveAgentTaskRatio({ ...base, configuredImageSize: "auto", reference: undefined })).toBe("1:1");
        expect(resolveAgentTaskRatio({ ...base, configuredImageSize: "auto", reference: undefined, plannedRatio: undefined })).toBe("auto");
        expect(resolveAgentTaskRatio({ ...base, requestPrompt: "换成横屏尺寸", configuredImageSize: "auto", plannedRatio: "16:9" })).toBe("16:9");
        expect(resolveAgentTaskRatio({ ...base, requestPrompt: "换成横屏尺寸", configuredImageSize: "auto", plannedRatio: "1:1" })).toBe("auto");
        expect(resolveAgentTaskRatio({ ...base, type: "video" })).toBe("1824x1024");
    });

    it("统一 Agent 将用户选择的图片尺寸和画质写入真实任务", () => {
        const plan = {
            intent: "generation",
            objective: "生成主视觉",
            reply: "开始生成",
            decisions: [],
            foundation: { complexity: "simple", brief: { objective: "生成主视觉" }, direction: { summary: "横版构图" } },
            deliverables: [{ id: "hero", title: "主视觉", type: "image", model: "image-pro", prompt: "产品海报", count: 1, ratio: "1:1", quality: "low", dependencies: [] }],
        };

        const [task] = normalizeTasks(plan as never, [], generationSettings() as never, "产品海报", [], undefined, { mode: "image", image: { size: "16:9", quality: "high", count: 4 } });

        expect(task).toMatchObject({ type: "image", ratio: "16:9", quality: "high", count: 4 });
    });

    it("统一 Agent 的横版需求保留当前 4K 精确预设尺寸", () => {
        const plan = {
            intent: "generation",
            objective: "生成一张蓝色横版图片",
            reply: "开始生成",
            decisions: [],
            foundation: { complexity: "simple", brief: { objective: "生成蓝色图片" }, direction: { summary: "横版构图" } },
            deliverables: [{ id: "blue", title: "蓝色图片", type: "image", model: "image-pro", prompt: "蓝色横版图片", count: 1, ratio: "16:9", dependencies: [] }],
        };
        const [task] = normalizeTasks(plan as never, [], generationSettings() as never, plan.objective, [], undefined, { mode: "image", image: { size: "3840x2160", quality: "auto" } });

        expect(task.ratio).toBe("3840x2160");
    });

    it("方向要求只覆盖冲突的自定义尺寸并继续优先采用文字明确尺寸", () => {
        const base = { type: "image" as const, requestPrompt: "生成竖版图片", configuredImageSize: "2160x3840", plannedRatio: "9:16" };

        expect(resolveAgentTaskRatio(base)).toBe("2160x3840");
        expect(resolveAgentTaskRatio({ ...base, requestedImageSize: "768x1024" })).toBe("768x1024");
        expect(resolveAgentTaskRatio({ ...base, configuredImageSize: "3840x2160" })).toBe("9:16");
        expect(resolveAgentTaskRatio({ ...base, configuredImageSize: "3:4" })).toBe("9:16");
    });

    it("统一 Agent 的智能参数使用规划结果且不回退全局 1:1", () => {
        const plan = {
            intent: "generation",
            objective: "生成竖版海报",
            reply: "开始生成",
            decisions: [],
            foundation: { complexity: "simple", brief: { objective: "生成竖版海报" }, direction: { summary: "竖版构图" } },
            deliverables: [{ id: "poster", title: "海报", type: "image", model: "image-pro", prompt: "竖版产品海报", count: 1, ratio: "9:16", quality: "2K", dependencies: [] }],
        };

        const [task] = normalizeTasks(plan as never, [], generationSettings() as never, "生成竖版海报", [], undefined, { mode: "image", image: { size: "auto", quality: "auto" } });

        expect(task).toMatchObject({ ratio: "9:16", quality: "2K" });
    });

    it("在落库前拒绝所有候选渠道都不支持的 Agent 参数", () => {
        const plan = {
            intent: "generation",
            objective: "生成主视觉",
            reply: "开始生成",
            decisions: [],
            foundation: { complexity: "simple", brief: { objective: "生成主视觉" }, direction: { summary: "竖版构图" } },
            deliverables: [{ id: "hero", title: "主视觉", type: "image", model: "image-pro", prompt: "产品海报", count: 1, ratio: "1:1", quality: "low", dependencies: [] }],
        };
        const settings = generationSettings();
        settings.logicalModels[0].bindings[0] = { ...settings.logicalModels[0].bindings[0], capabilityProfile: { aspectRatios: ["9:16"], resolutions: ["2K"] } } as never;

        expect(() => normalizeTasks(plan as never, [], settings as never, "产品海报", [])).toThrow("不支持 1:1 比例");
    });

    it("将逐图引用别名和稳定资产 ID 一起写入真实上游提示词", () => {
        const plan = {
            intent: "generation",
            objective: "合成双图",
            reply: "开始生成",
            decisions: [],
            foundation: { complexity: "simple", brief: { objective: "合成双图" }, direction: { summary: "保持主体清晰" } },
            deliverables: [{ id: "composite", title: "合成图", type: "image", model: "image-pro", prompt: "@图片1 保持人物，@图片2 改成夜景", count: 1, assetIds: ["first", "second"], dependencies: [] }],
        };
        const assets = [
            { id: "first", type: "image", title: "人物", serverUrl: "/api/reference-assets/first.webp", metadata: {} },
            { id: "second", type: "image", title: "夜景", serverUrl: "/api/reference-assets/second.webp", metadata: {} },
        ];

        const [task] = normalizeTasks(plan as never, [], generationSettings() as never, plan.deliverables[0].prompt, assets as never);

        expect(task.prompt).toContain("引用别名：@图片1；资产 ID：first");
        expect(task.prompt).toContain("引用别名：@图片2；资产 ID：second");
        expect(task.references?.map((reference) => reference.assetId)).toEqual(["first", "second"]);
    });

    it("统一 Agent 将视频声音水印与音频语速写入真实任务快照", () => {
        const plan = {
            intent: "generation",
            objective: "生成带配音的视频和旁白",
            reply: "开始生成",
            decisions: [],
            foundation: { complexity: "simple", brief: { objective: "生成带配音的视频和旁白" }, direction: { summary: "电影感" } },
            deliverables: [
                { id: "video", title: "视频", type: "video", model: "video-pro", prompt: "产品视频", count: 1, quality: "720", seconds: 5, generateAudio: true, watermark: false, dependencies: [] },
                { id: "audio", title: "旁白", type: "audio", model: "audio-pro", prompt: "产品旁白", count: 1, voice: "alloy", format: "mp3", speed: 1, dependencies: [] },
            ],
        };

        const [video, audio] = normalizeTasks(plan as never, [], generationSettings() as never, "生成产品视频", [], undefined, {
            video: { quality: "2160", seconds: 60, generateAudio: false, watermark: true },
            audio: { voice: "nova", format: "wav", speed: 1.25 },
        });

        expect(video).toMatchObject({ type: "video", quality: "2160", seconds: 60, generateAudio: false, watermark: true });
        expect(audio).toMatchObject({ type: "audio", voice: "nova", format: "wav", speed: 1.25 });
    });

    it("即使 Planner 漏掉资产也会把用户明确选择的首尾帧注入视频任务", () => {
        const plan = {
            intent: "generation",
            objective: "生成首尾衔接视频",
            reply: "开始生成",
            decisions: [],
            foundation: { complexity: "simple", brief: { objective: "生成首尾衔接视频" }, direction: { summary: "镜头连续" } },
            deliverables: [{ id: "video", title: "首尾衔接视频", type: "video", model: "video-pro", prompt: "自然运镜", count: 1, dependencies: [], assetIds: [] }],
        };
        const assets = [
            { id: "first-image", userId: "user", conversationId: "conversation", type: "image", title: "首帧", status: "ready", serverUrl: "/api/reference-assets/first.png", createdAt: 1, updatedAt: 1 },
            { id: "last-image", userId: "user", conversationId: "conversation", type: "image", title: "尾帧", status: "ready", serverUrl: "/api/reference-assets/last.png", createdAt: 1, updatedAt: 1 },
        ];

        const [task] = normalizeTasks(plan as never, [], generationSettings() as never, "让首尾画面自然衔接", assets as never, undefined, {
            mode: "video",
            video: { count: 3, referenceMode: "first_last", firstFrameAssetId: "first-image", lastFrameAssetId: "last-image" },
        });

        expect(task).toMatchObject({
            type: "video",
            model: "video-pro",
            count: 3,
            referenceAssetId: "first-image",
            references: [
                { assetId: "first-image", type: "image", role: "first_frame", url: "/api/reference-assets/first.png" },
                { assetId: "last-image", type: "image", role: "last_frame", url: "/api/reference-assets/last.png" },
            ],
        });
    });
});

function generationSettings() {
    return {
        defaultModels: { textModel: "text-pro", imageModel: "image-pro", videoModel: "video-pro", audioModel: "audio-pro" },
        systemChannels: [
            { id: "image-channel", name: "图片", enabled: true, baseUrl: "https://api.example.com/v1", apiKey: "secret", models: ["vendor/image-pro"] },
            { id: "text-channel", name: "文本", enabled: true, baseUrl: "https://api.example.com/v1", apiKey: "secret", models: ["vendor/text-pro"] },
            { id: "video-channel", name: "视频", enabled: true, baseUrl: "https://api.example.com/v1", apiKey: "secret", models: ["vendor/video-pro"] },
            { id: "audio-channel", name: "音频", enabled: true, baseUrl: "https://api.example.com/v1", apiKey: "secret", models: ["vendor/audio-pro"] },
        ],
        logicalModels: [
            { id: "image-pro", name: "专业图片模型", capability: "image", enabled: true, bindings: [{ id: "binding-image", channelId: "image-channel", upstreamModel: "vendor/image-pro", enabled: true, priority: 1 }] },
            { id: "text-pro", name: "文本模型", capability: "text", enabled: true, bindings: [{ id: "binding-text", channelId: "text-channel", upstreamModel: "vendor/text-pro", enabled: true, priority: 1 }] },
            { id: "video-pro", name: "专业视频模型", capability: "video", enabled: true, bindings: [{ id: "binding-video", channelId: "video-channel", upstreamModel: "vendor/video-pro", enabled: true, priority: 1 }] },
            { id: "audio-pro", name: "专业音频模型", capability: "audio", enabled: true, bindings: [{ id: "binding-audio", channelId: "audio-channel", upstreamModel: "vendor/audio-pro", enabled: true, priority: 1 }] },
        ],
        generationDefaults: { imageSize: "1:1", imageQuality: "high", videoSeconds: 5, videoQuality: "720p", audioVoice: "alloy", audioFormat: "mp3" },
    };
}
