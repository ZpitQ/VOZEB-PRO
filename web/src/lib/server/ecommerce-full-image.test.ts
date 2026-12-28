import { describe, expect, it } from "vitest";
import { resolveEcommerceCanvasRequestSize } from "@/lib/image-generation-size";
import type { CreativeAsset } from "@/lib/creative-runtime-contract";
import { normalizeEcommerceEditPlan, resolveEcommerceCanvasConstraint, type EcommerceEditPlan } from "./ecommerce-edit-plan";
import { compileEcommerceImageRequest, resolveEcommerceImageProviderProfile } from "./ecommerce-image-compiler";
import { createEcommerceSceneEditTask, ecommerceCanvasInputFromRequest } from "./ecommerce-generation-service";
import { prepareEcommerceImageTask } from "./ecommerce-image-task-orchestration";
import { freezeEcommerceEnhancementDelivery } from "./image-enhancement-delivery";
import { isNativeGlobalSceneImageTaskResult, imageTaskResultOptions } from "./image-task-result-contract";
import type { ImageTask } from "./image-task-store";

function plan(operation: EcommerceEditPlan["operation"]): EcommerceEditPlan {
    const product = operation !== "scene_edit";
    const target = operation === "product_to_scene" ? "product" : "scene";
    return {
        planVersion: "ecommerce-edit.v7",
        strategy: "full_image",
        operation,
        source: { productAnchorId: product ? "product" : null, currentSceneBaselineId: target === "scene" ? "scene" : null, sceneReferenceIds: [] },
        referenceUses: [
            { assetId: target, alias: "图片1", purposes: product && target === "product" ? ["edit_target", "product_identity"] : ["edit_target"], usedCueIds: [] },
            ...(operation === "local_edit" ? [{ assetId: "product", alias: null, purposes: ["product_identity" as const], usedCueIds: [] }] : []),
        ],
        baseline: { productFacts: product ? { identity: "oak cabinet", outline: "four doors", color: "oak", material: "wood", brandText: [], view: "front" } : null, sceneFacts: null },
        delta: { requestedChanges: ["移除左侧花瓶，其他保持不变"], targetObjects: [], targetRegions: [] },
        preserve: { productCore: product ? ["outline", "color", "material"] : [], sceneElements: ["柜体和光线"] },
        protection: { scope: "global", protectedObjectIds: [], preserveOutsideMask: false, allowLightingChange: false },
        canvas: { mode: "exact", size: { width: 1900, height: 1700 }, source: "explicit_size", allowReframe: true },
        modelRoles: { visionAnalysis: "vision", editPlanning: "planner", generation: "nano-banana-2", qualityCheck: null },
        continuity: { branchId: "branch", parentResultId: null },
        validation: { requiredChecks: ["requested_edit"] },
    };
}

describe("create full-image delivery", () => {
    it.each(["nano-banana-2", "gpt-image-2.6-sunburst"])("uses provider order without changing original aliases for %s", (upstreamModel) => {
        const edit = plan("local_edit");
        edit.referenceUses![0].alias = "图片2";
        edit.referenceUses![1].alias = "图片1";
        edit.delta.requestedChanges = ["@图片1 @图片2 把图一的柜子放进图二的房间，保留第二张图的光线和图片1的2个把手，标注“图1”"];
        const profile = resolveEcommerceImageProviderProfile({ logicalRole: "image_generation", capability: "image", logicalModelId: "scene", channelId: "fixture", upstreamModel, apiFormat: "openai" })!;
        const { prompt, referenceMapping } = compileEcommerceImageRequest(edit, profile);
        expect(referenceMapping).toMatchObject([
            { assetId: "scene", providerIndex: 0, userAlias: "图片2" },
            { assetId: "product", providerIndex: 1, userAlias: "图片1" },
        ]);
        expect(prompt).toContain("本轮要求：把参考图2的柜子放进参考图1的房间，保留参考图1的光线和参考图2的2个把手，标注“图1”");
        expect(prompt).not.toContain("@图片1");
    });
    it.each([
        ["lighting", "光线"],
        ["composition", "构图"],
    ] as const)("restricts the reference to %s cues", (purpose, label) => {
        const edit = plan("scene_edit");
        edit.source.sceneReferenceIds = ["auxiliary"];
        edit.referenceUses!.push({ assetId: "auxiliary", alias: "图片2", purposes: [purpose], usedCueIds: ["cue"] });
        edit.delta.requestedChanges = [`以图片1为底图，仅参考图片2的${label}`];
        const profile = resolveEcommerceImageProviderProfile({ logicalRole: "image_generation", capability: "image", logicalModelId: "scene", channelId: "fixture", upstreamModel: "nano-banana-2", apiFormat: "openai" })!;
        const { prompt, referenceMapping } = compileEcommerceImageRequest(edit, profile);
        expect(referenceMapping?.[1]).toMatchObject({ providerIndex: 1, purposes: [purpose] });
        expect(prompt).toContain(`参考图2（用户的图片2）仅提供${label}，其他物件、外观与背景不带入成图。`);
        expect(prompt).not.toContain("替换指定旧物");
    });
    it.each([
        ["@图片1 @图片2 把图二的沙发套进图一的场景", true],
        ["仅在边桌上放入一只花瓶", false],
    ] as const)("limits product replacement to explicit transfers: %s", (request, transfer) => {
        const edit = plan("local_edit");
        edit.referenceUses![1].alias = "图片2";
        edit.continuity.parentResultId = "prior";
        edit.delta.requestedChanges = [request, "保留上部后方软垫"];
        edit.preserve.productCore = ["后方软垫"];
        const profile = resolveEcommerceImageProviderProfile({ logicalRole: "image_generation", capability: "image", logicalModelId: "scene", channelId: "fixture", upstreamModel: "gpt-image-2.6-sunburst", apiFormat: "openai" })!;
        const { prompt } = compileEcommerceImageRequest(edit, profile);
        expect(prompt).toContain(request);
        expect(prompt.includes("后方软垫")).toBe(!transfer);
        expect(prompt.includes("four doors")).toBe(!transfer);
        expect(prompt.includes("以参考图2的商品替换指定旧物")).toBe(transfer);
        expect(prompt.includes("所选分支当前可见")).toBe(!transfer);
        expect(prompt.includes("原商品图仅校准身份")).toBe(!transfer);
    });
    it.each([
        ["露出商品左侧约10°", "禁止镜像"],
        ["柜顶只增加花瓶", "支撑面"],
        ["长凳左端增加一个靠垫", "不新增靠背"],
        ["移除左侧花瓶", "不补放"],
    ])("constrains the requested shot: %s", (request, rule) => {
        const edit = plan("scene_edit");
        edit.delta.requestedChanges = [request];
        const profile = resolveEcommerceImageProviderProfile({ logicalRole: "image_generation", capability: "image", logicalModelId: "scene", channelId: "fixture", upstreamModel: "gpt-image-2.6-sunburst", apiFormat: "openai" })!;
        expect(compileEcommerceImageRequest(edit, profile).prompt).toContain(rule);
    });
    it("keeps current instance counts without importing the old product state", () => {
        const edit = plan("local_edit");
        edit.continuity.parentResultId = "prior";
        edit.baseline.productFacts!.outline = "窗帘完全闭合";
        const region = { x: 0, y: 0, width: 10, height: 10 };
        edit.visibleStructure = [
            { objectId: "left", feature: "左侧沙发的靠垫", count: 2, certainty: "confirmed", evidenceRegion: region },
            { objectId: "right", feature: "右侧沙发的靠垫", count: 1, certainty: "confirmed", evidenceRegion: { ...region, x: 20 } },
        ];
        const profile = resolveEcommerceImageProviderProfile({ logicalRole: "image_generation", capability: "image", logicalModelId: "scene", channelId: "fixture", upstreamModel: "gpt-image-2.6-sunburst", apiFormat: "openai" })!;
        const { prompt } = compileEcommerceImageRequest(normalizeEcommerceEditPlan(edit)!, profile);
        expect(prompt).toContain("左侧沙发的靠垫 2");
        expect(prompt).toContain("名称中的外观与位置只用于定位底图对象");
        expect(prompt).toContain("右侧沙发的靠垫 1");
        expect(prompt).not.toMatch(/完全闭合|五金|木纹|抽屉|滑轨/);
    });
    it("carries confirmed visible counts and the latest edit without exposing asset IDs", () => {
        const edit = plan("scene_edit");
        edit.continuity.parentResultId = "prior";
        edit.visibleStructure = [{ objectId: "drawer-group", feature: "drawers", count: 3, certainty: "confirmed", evidenceRegion: { x: 0, y: 0, width: 10, height: 10 } }];
        const profile = resolveEcommerceImageProviderProfile({ logicalRole: "image_generation", capability: "image", logicalModelId: "cabinet", channelId: "fixture", upstreamModel: "gpt-image-2.6-sunburst", apiFormat: "openai" })!;
        const { prompt } = compileEcommerceImageRequest(edit, profile);
        expect(prompt).toContain("抽屉 3");
        expect(prompt).toContain("不重做此前的布景");
        expect(prompt).not.toContain("参考图1：scene");
    });
    it.each(["将图片1中的柜子融入图片2，保持柜子的原有尺寸不变，不放大或缩小。", "将图片2中的柜子融入图片1的场景中。"])("fits the room on AUTO without locking product pixels: %s", (prompt) => {
        const input = ecommerceCanvasInputFromRequest(prompt, "auto", { width: 1685, height: 947 });
        const canvas = resolveEcommerceCanvasConstraint({ ...input, operation: "scene_edit", strategy: "full_image" })!;
        expect(canvas).toMatchObject({ mode: "ratio", source: "baseline", size: { width: 16, height: 9 } });
        expect(resolveEcommerceCanvasRequestSize(canvas, "high", "auto", "gpt-image-2.6-sunburst")).toBe("3840x2160");
    });
    it.each(["保持商品的原尺寸", "柜子保持原尺寸", "柜子尺寸保持不变", "尺寸不变", "不要保持原图尺寸", "图1中的柜子保持原有尺寸不变", "keep the original size of the cabinet"])("keeps the selected ratio for %s", (prompt) => {
        const input = ecommerceCanvasInputFromRequest(prompt, "4:3", { width: 1685, height: 947 });
        expect(resolveEcommerceCanvasConstraint({ ...input, operation: "scene_edit", strategy: "full_image" })).toMatchObject({ mode: "ratio", source: "explicit_size", size: { width: 4, height: 3 } });
    });
    it.each(["保持原图尺寸", "保持图片2的原始分辨率", "输出图片尺寸不变", "保持原尺寸", "keep the original image size"])("honors an explicit canvas lock: %s", (prompt) => {
        const input = ecommerceCanvasInputFromRequest(prompt, "4:3", { width: 1685, height: 947 });
        expect(resolveEcommerceCanvasConstraint({ ...input, operation: "scene_edit", strategy: "full_image" })).toMatchObject({ mode: "exact", source: "user_text", size: { width: 1685, height: 947 } });
    });
    it("does not adapt a pixel-protected baseline or an explicit original aspect", () => {
        const size = { width: 1685, height: 947 };
        const input = ecommerceCanvasInputFromRequest("只改墙面", "auto", size);
        expect(resolveEcommerceCanvasConstraint({ ...input, operation: "scene_edit", strategy: "integrated_scene" })).toMatchObject({ mode: "exact", size });
        expect(ecommerceCanvasInputFromRequest("保持原图比例", "4:3", size).userRequest).toEqual({ mode: "ratio", size });
    });
    it("honors the configured aspect ratio before inheriting the original picture", () => {
        const input = ecommerceCanvasInputFromRequest("移除左侧花瓶", "16:9", { width: 1513, height: 1511 });
        expect(resolveEcommerceCanvasConstraint({ ...input, operation: "scene_edit", strategy: "full_image" })).toMatchObject({ mode: "ratio", source: "explicit_size", size: { width: 16, height: 9 } });
    });
    it.each([
        ["只将软垫改成陶土橙色，木架、落地灯、光影和机位不变，不增加靠垫。", false, false],
        ["保持落地灯和软垫颜色，机位向左移动15度。", true, false],
        ["移除左侧花瓶，保持拍摄角度。", false, true],
    ] as const)("limits Banana staging instructions to the requested change: %s", (request, camera, staging) => {
        const edit = plan("scene_edit");
        edit.delta.requestedChanges = [request, request];
        const profile = resolveEcommerceImageProviderProfile({ logicalRole: "image_generation", capability: "image", logicalModelId: "internal", channelId: "fixture", upstreamModel: "gemini-nano-banana-3", apiFormat: "openai" })!;
        const { prompt } = compileEcommerceImageRequest(edit, profile);
        expect(prompt.includes("视角变化以商品正面")).toBe(camera);
        expect(prompt.includes("真实支撑面陈列")).toBe(staging);
        expect(prompt.split(request)).toHaveLength(2);
    });

    it("keeps Banana follow-ups on the current result without restoring the original finish", () => {
        const edit = plan("local_edit");
        edit.continuity.parentResultId = "previous";
        edit.delta.requestedChanges = ["只将左侧柜门改为墨绿"];
        const profile = resolveEcommerceImageProviderProfile({ logicalRole: "image_generation", capability: "image", logicalModelId: "internal", channelId: "fixture", upstreamModel: "gemini-nano-banana-3", apiFormat: "openai" })!;
        const { prompt } = compileEcommerceImageRequest(edit, profile);
        expect(prompt).toContain("只将左侧柜门改为墨绿");
        expect(prompt).toContain("当前成图");
        expect(prompt).toContain("参考图2");
        expect(prompt).not.toMatch(/oak|providerIndex|product_identity|full_image|brand_text/);
    });

    it("inherits the reference aspect ratio without locking a requested camera change", () => {
        const canvas = resolveEcommerceCanvasConstraint({ operation: "scene_edit", strategy: "full_image", baselineSize: { width: 1513, height: 1511 } });
        expect(canvas).toMatchObject({ mode: "ratio", source: "baseline" });
        const edit = { ...plan("scene_edit"), canvas: { ...canvas!, allowReframe: false }, delta: { requestedChanges: ["改为正面平视角度"], targetObjects: [], targetRegions: [] } };
        const profile = resolveEcommerceImageProviderProfile({ logicalRole: "image_generation", capability: "image", logicalModelId: "nano-banana-2", channelId: "fixture", upstreamModel: "nano-banana-2", apiFormat: "gemini" })!;
        expect(compileEcommerceImageRequest(edit, profile).prompt).not.toContain("保持原机位和构图");
    });
    it.each(["product_to_scene", "local_edit", "scene_edit"] as const)("creates an unmasked %s with the original reference roles and canvas", (operation) => {
        const edit = plan(operation);
        expect(normalizeEcommerceEditPlan(edit)).toEqual(edit);
        const profile = resolveEcommerceImageProviderProfile({ logicalRole: "image_generation", capability: "image", logicalModelId: "nano-banana-2", channelId: "fixture", upstreamModel: "nano-banana-2", apiFormat: "gemini" })!;
        const execution = compileEcommerceImageRequest(edit, profile);
        expect(execution).toMatchObject({ state: "ready", compilerVersion: "ecommerce-nano-banana-2.v5", canvas: edit.canvas });
        expect(execution.mask).toBeUndefined();
        expect(execution.prompt).not.toMatch(/strict_product|独立蒙版|选区外.*恢复/);
        expect(execution.referenceMapping?.[0]).toMatchObject({ assetId: edit.referenceUses![0].assetId, userAlias: "图片1", providerIndex: 0 });
        const assets = ["product", "scene"].map((id) => ({ id, type: "image", status: "ready", serverUrl: `/api/reference-assets/${id}.png`, width: 1513, height: 1511 }) as CreativeAsset);
        const task = createEcommerceSceneEditTask({ id: "run", prompt: "移除左侧花瓶，其他保持不变" }, edit, assets, execution);
        expect(task.status).toBe("ready");
        expect(task.references?.map((reference) => ({ assetId: reference.assetId, role: reference.ecommerceRole }))).toEqual(execution.referenceRoles);
        const prepared = prepareEcommerceImageTask({
            kind: "edit",
            prompt: task.prompt,
            references: task.references!.map((reference) => ({ id: reference.assetId!, dataUrl: "", url: reference.url, ecommerceRole: reference.ecommerceRole })),
            ecommerceExecution: execution,
            compatibleConfigs: [{ apiFormat: "gemini", model: "nano-banana-2", baseUrl: "https://fixture.invalid", apiKey: "fixture" }],
        });
        expect(prepared.reviewReason).toBe("");
        expect(prepared.mask).toBeUndefined();
        expect(prepared.productProtection).toBeUndefined();
        expect(prepared.sceneProtection).toBeUndefined();
    });

    it("retains ordinary CPU processing and full-image enhancement for product references", async () => {
        const edit = plan("product_to_scene");
        const profile = resolveEcommerceImageProviderProfile({ logicalRole: "image_generation", capability: "image", logicalModelId: "nano-banana-2", channelId: "fixture", upstreamModel: "nano-banana-2", apiFormat: "gemini" })!;
        const execution = compileEcommerceImageRequest(edit, profile);
        const config = { apiFormat: "gemini" as const, model: "nano-banana-2", baseUrl: "https://fixture.invalid", apiKey: "fixture", quality: "4k" };
        const references = [{ id: "product", dataUrl: "", serverUrl: "/api/reference-assets/product.png", ecommerceRole: "product" as const }];
        const delivery = await freezeEcommerceEnhancementDelivery({ kind: "edit", config, references, ecommerceExecution: execution }, async () => {
            throw new Error("Full-image delivery must not read or composite an original protection baseline");
        });
        expect(delivery).toEqual({ version: "ecommerce-delivery.v2", scope: "full_image", canvas: edit.canvas });
        const image = { id: "image", runId: "run", kind: "edit", config, references, ecommerceExecution: execution, enhancementDelivery: delivery } as ImageTask;
        expect(isNativeGlobalSceneImageTaskResult(image)).toBe(true);
        expect(imageTaskResultOptions(image, [])).toMatchObject({ mode: "ordinary" });
    });
});
