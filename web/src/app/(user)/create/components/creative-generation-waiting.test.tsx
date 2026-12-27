import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { App } from "antd";
import type { CreativeAgentRun } from "@/services/api/creative";

import { CreativeGenerationWaiting, creativeGenerationWaitingCopy, formatCreativeWaitingTime } from "./creative-generation-waiting";

describe("creative generation waiting", () => {
    it("excludes the reference pause from active waiting time", () => {
        const run: CreativeAgentRun = { id: "resumed", conversationId: "c", inputMessageId: "in", assistantMessageId: "out", assetIds: [], status: "running", tasks: [], createdAt: Date.now() - 62000, referenceWaitMs: 60000 };
        const markup = renderToStaticMarkup(<CreativeGenerationWaiting run={run} message={{ content: "正在识别商品与场景特征", createdAt: 1 }} />);
        expect(markup).not.toContain("1分");
        expect(markup).toContain("2秒");
    });

    it.each([
        ["confirm_purposes", "确认用途并继续"],
        ["retry_analysis", "重新分析"],
        ["retry_source", "重试并继续"],
    ])("offers the original paused run's %s reference recovery with its thumbnail", (kind, button) => {
        const run = {
            id: "run-original",
            status: "paused",
            tasks: [],
            ecommerceReferenceReview: {
                version: "ecommerce-reference-review.v1",
                reviewId: "review-one",
                kind,
                question: "请确认这次要修改的图片",
                assets: [{ assetId: "product", assetVersion: "version-one", alias: "图片1", previewUrl: "/api/reference-assets/product.png", purposes: ["edit_target", "product_identity"], allowedPurposes: ["edit_target", "product_identity"] }],
            },
        } as unknown as CreativeAgentRun;
        const markup = renderToStaticMarkup(
            <App>
                <CreativeGenerationWaiting run={run} message={{ content: "任务已暂停", createdAt: 1 }} onRecoverReference={async () => undefined} />
            </App>,
        );
        expect(markup).toContain(button);
        expect(markup).toContain("/api/reference-assets/product.png");
        expect(markup).toContain("图片1");
        expect(markup).not.toContain("已等待");
        expect(markup).not.toContain("animate-pulse");
    });

    it("offers full-image regeneration for a historical unsubmitted selection pause", () => {
        const run: CreativeAgentRun = { id: "run", conversationId: "conversation", inputMessageId: "input", assistantMessageId: "assistant", status: "paused", assetIds: [], tasks: [], ecommerceSceneSelection: { action: "regenerate_full_image" } };
        const markup = renderToStaticMarkup(
            <App>
                <CreativeGenerationWaiting run={run} message={{ content: "任务已暂停", createdAt: 1 }} onRegenerateFullImage={async () => undefined} />
            </App>,
        );
        expect(markup).toContain("按原要求重新生成");
        expect(markup).not.toContain("选择修改位置");
        expect(markup).not.toContain("待修改的原图");
        expect(markup).not.toContain("已等待");
        expect(markup).not.toContain("animate-pulse");
    });
    it.each([false, true])("explains the native resource pause and offers the original processing resume only when ready (%s)", (canResume) => {
        const run: CreativeAgentRun & { imageProcessingRecovery: { reason: "resource_failure"; canResume: boolean; message: string } } = {
            id: "run-original",
            conversationId: "conversation-original",
            inputMessageId: "input-original",
            assistantMessageId: "assistant-original",
            status: "paused",
            assetIds: [],
            tasks: [],
            canCheckStatus: false,
            imageProcessingRecovery: { reason: "resource_failure", canResume, message: "图像处理因资源不足暂停，进度已保存。" },
        };
        const markup = renderToStaticMarkup(<CreativeGenerationWaiting run={run} message={{ content: "任务已暂停", createdAt: 1 }} {...{ onResumeImageProcessing: async (_runId: string) => undefined }} />);
        expect(markup).toContain("图像处理因资源不足暂停，进度已保存。");
        expect(markup.includes("继续图像处理")).toBe(canResume);
        expect(markup).not.toContain("检查状态");
        expect(markup).not.toContain("已等待");
        expect(markup).not.toContain("animate-pulse");
    });

    it("uses the real task phase before elapsed-time comfort copy", () => {
        expect(creativeGenerationWaitingCopy({ mode: "image", runStatus: "planning", progressText: "正在理解需求并选择合适的创作能力", elapsedSeconds: 180 })).toBe("正在分析生图需求");
        expect(creativeGenerationWaitingCopy({ mode: "text", runStatus: "planning", progressText: "正在理解需求并选择合适的创作能力", elapsedSeconds: 180 })).toContain("想法理顺");
        expect(creativeGenerationWaitingCopy({ mode: "video", runStatus: "planning", progressText: "正在理解需求并选择合适的创作能力", elapsedSeconds: 180 })).toContain("镜头");
        expect(creativeGenerationWaitingCopy({ mode: "video", runStatus: "running", progressText: "连接暂时中断，正在确认后台任务状态", elapsedSeconds: 180 })).toContain("任务仍在后台继续");
        expect(creativeGenerationWaitingCopy({ mode: "image", runStatus: "running", progressText: "检查完成，正在整理结果", elapsedSeconds: 180 })).toBe("正在整理图片结果");
    });

    it.each([false, true])("offers status recovery only when the original run has a server-proven checkable child (%s)", (canCheckStatus) => {
        const run = { id: "run-original", status: "paused", tasks: [{ id: "image", status: "needs_review", error: "参考图片暂时无法读取，请检查状态后继续原任务。" }], canCheckStatus } as unknown as CreativeAgentRun;
        const markup = renderToStaticMarkup(<CreativeGenerationWaiting run={run} message={{ content: "任务已暂停", createdAt: 1 }} {...{ onCheckStatus: async (_runId: string) => undefined }} />);
        expect(markup.includes("<button")).toBe(canCheckStatus);
        if (canCheckStatus) expect(markup).toContain("检查状态");
        expect(markup).not.toContain("已等待");
    });

    it("keeps the real ecommerce phase visible instead of replacing it with comfort copy", () => {
        expect(creativeGenerationWaitingCopy({ mode: "image", runStatus: "running", progressText: "正在识别商品与场景特征", elapsedSeconds: 180 })).toBe("正在识别商品与场景特征");
        expect(creativeGenerationWaitingCopy({ mode: "image", runStatus: "running", progressText: "正在规划场景", elapsedSeconds: 180 })).toBe("正在规划场景");
        expect(creativeGenerationWaitingCopy({ mode: "image", runStatus: "running", progressText: "正在生成图片", elapsedSeconds: 180 })).toBe("正在生成图片");
        expect(creativeGenerationWaitingCopy({ mode: "image", runStatus: "running", progressText: "正在校验生成的图片", elapsedSeconds: 180 })).toBe("正在校验生成的图片");
    });

    it.each([0, 60, 3601])("does not invent a new image phase after %s seconds", (elapsedSeconds) => {
        expect(creativeGenerationWaitingCopy({ mode: "image", runStatus: "running", progressText: "正在准备参考图片", elapsedSeconds })).toBe("正在准备参考图片");
        expect(creativeGenerationWaitingCopy({ mode: "image", runStatus: "running", progressText: "正在处理「内部任务名」", elapsedSeconds })).toBe("正在生成图片");
        expect(creativeGenerationWaitingCopy({ mode: "image", runStatus: "running", progressText: "private", elapsedSeconds })).toBe("正在处理图片任务");
    });

    it.each([
        ["连接暂时中断，正在确认后台任务状态", "连接暂时中断，正在确认任务状态"],
        ["正在取消任务，等待子任务确认", "正在取消图片任务"],
        ["正在继续原任务的图像处理。", "正在继续处理图片"],
    ])("prioritizes image status: %s", (progressText, copy) => {
        expect(creativeGenerationWaitingCopy({ mode: "image", runStatus: "running", progressText, elapsedSeconds: 900 })).toBe(copy);
    });

    it("shows the actionable review reason when an ecommerce run pauses", () => {
        expect(
            creativeGenerationWaitingCopy({
                mode: "image",
                runStatus: "paused",
                progressText: "正在规划场景",
                reviewText: "请确认这张图片是商品图还是场景参考图。",
                elapsedSeconds: 5,
            }),
        ).toBe("请确认这张图片是商品图还是场景参考图。");
    });

    it("keeps an actionable paused progress message when run details have no task error", () => {
        expect(
            creativeGenerationWaitingCopy({
                mode: "image",
                runStatus: "paused",
                progressText: "请确认这张图片是商品图还是场景参考图。",
                elapsedSeconds: 5,
            }),
        ).toBe("请确认这张图片是商品图还是场景参考图。");
    });

    it("adapts the comfort copy by media type and natural elapsed minutes", () => {
        expect(creativeGenerationWaitingCopy({ mode: "video", runStatus: "running", progressText: "正在处理创作任务", elapsedSeconds: 20 })).toContain("镜头正在一帧帧铺开");
        expect(creativeGenerationWaitingCopy({ mode: "video", runStatus: "running", progressText: "仍在上游处理中", elapsedSeconds: 60 })).toContain("慢慢铺开");
        expect(creativeGenerationWaitingCopy({ mode: "video", runStatus: "running", progressText: "仍在上游处理中", elapsedSeconds: 120 })).toContain("久等了");
        expect(creativeGenerationWaitingCopy({ mode: "video", runStatus: "running", progressText: "仍在上游处理中", elapsedSeconds: 180 })).toContain("一帧帧渲染");
    });

    it("formats the actual elapsed time without an artificial upper limit", () => {
        expect(formatCreativeWaitingTime(42)).toBe("42秒");
        expect(formatCreativeWaitingTime(72)).toBe("1分12秒");
        expect(formatCreativeWaitingTime(3_661)).toBe("1小时1分1秒");
    });
});
