import { seriesPrompt } from "@/lib/ecommerce-tools";
import { ECOMMERCE_IMAGE_SKILL } from "./agent-skills/ecommerce-image";
import { describe, expect, it } from "vitest";

import type { EcommerceEditPlan } from "./ecommerce-edit-plan";
import { compileEcommerceImageRequest, resolveEcommerceImageProviderProfile } from "./ecommerce-image-compiler";
import type { EcommerceRoleRouteSnapshot } from "./ecommerce-model-routing";
import { resolveImageEditProtocol } from "./image-edit-protocol";

describe("ecommerce image compiler", () => {
    describe.each(["gpt-image-2.6-sunburst", "nano-banana-2"])("creation rules for %s", (model) => {
        const profile = resolveEcommerceImageProviderProfile(snapshot(model, model === "nano-banana-2" ? "gemini" : "openai"))!;
        const continuation: EcommerceEditPlan = {
            ...localEditPlan(),
            planVersion: "ecommerce-edit.v7",
            strategy: "full_image",
            continuity: { parentResultId: "result", branchId: "branch" },
            protection: { scope: "global", protectedObjectIds: [], preserveOutsideMask: false, allowLightingChange: false },
            referenceUses: [
                { assetId: "result", alias: "图片1", purposes: ["edit_target"], usedCueIds: [] },
                { assetId: "product", alias: null, purposes: ["product_identity"], usedCueIds: [] },
            ],
        };
        it.each([
            ["换成白底图", plan(), ["PHOTO_TAG"]],
            ["商品细节特写", plan(), ["PHOTO_TAG"]],
            ["把白底柜放进深色日式客厅", plan(), ["PHOTO_TAG", "SCENE_TAG"]],
            ["整体更换场景为室外", sceneEditPlan(), ["PHOTO_TAG", "SCENE_TAG"]],
            ["仅把墙改成浅灰", localEditPlan(), []],
            ["只修改墙面", sceneEditPlan(), []],
            ["只调整机位，保留原房间", sceneEditPlan(), ["PHOTO_TAG"]],
            [seriesPrompt("露出商品左侧约10°"), continuation, ["PHOTO_TAG"]],
            [seriesPrompt("功能展示"), continuation, ["PHOTO_TAG"]],
            ["将商品放入简约明亮的客厅", continuation, ["PHOTO_TAG", "SCENE_TAG"]],
            ["只把墙面改成浅灰", continuation, []],
        ] as const)("%s", (text, edit, expected) => {
            const prompt = compileEcommerceImageRequest({ ...edit, creationRules: { photography: "PHOTO_TAG", scene: "SCENE_TAG" }, delta: { ...edit.delta, requestedChanges: [text] } }, profile).prompt;
            expect(prompt.match(/(?:PHOTO|SCENE)_TAG/g) || []).toEqual(expected);
        });
    });
    it("drops incompatible styling while retaining compatible photography", () => {
        const edit = plan();
        edit.delta.requestedChanges = ["换成深色日式客厅，不加装饰，保持原机位"];
        edit.creationRules = { photography: "明亮欧美，接触阴影自然", scene: "增加绿植，尺度合理" };
        const prompt = compileEcommerceImageRequest(edit, resolveEcommerceImageProviderProfile(snapshot("nano-banana-2", "gemini"))!).prompt;
        expect(prompt).toContain("深色日式客厅");
        expect(prompt).toContain("接触阴影自然");
        expect(prompt).toContain("尺度合理");
        expect(prompt).not.toMatch(/明亮欧美|增加绿植/);
    });
    it.each(["gpt-image-2.6-sunburst", "nano-banana-2"])("distinguishes source and delivery backgrounds: %s", (model) => {
        const profile = resolveEcommerceImageProviderProfile(snapshot(model, model === "nano-banana-2" ? "gemini" : "openai"))!;
        const edit: EcommerceEditPlan = {
            ...plan(),
            planVersion: "ecommerce-edit.v7",
            strategy: "full_image",
            baseline: { productFacts: plan().baseline.productFacts, sceneFacts: null },
            protection: { scope: "global", protectedObjectIds: [], preserveOutsideMask: false, allowLightingChange: true },
            referenceUses: [
                { assetId: "product", alias: "图片1", purposes: ["edit_target", "product_identity"], usedCueIds: [] },
                { assetId: "scene", alias: "图片2", purposes: ["lighting", "composition"], usedCueIds: ["light", "space"] },
            ],
        };
        edit.delta.requestedChanges = ["把白底边柜放入现代客厅，使用中性光。陈列密度偏好为少量点缀"];
        const prompt = compileEcommerceImageRequest(edit, profile).prompt;
        expect(prompt).toContain("支撑面");
        expect(prompt).toContain("不复制其中商品");
        expect(prompt).toContain("白平衡优先于参考图与风格预设");
        expect(prompt).not.toContain("不添加陈设");
        expect(prompt).not.toContain("靠垫");
        edit.delta.requestedChanges = ["图片1是白底边柜。请把它放入客厅，图片2的白底仅供参考，不要白底。使用中性光"];
        edit.referenceUses![1].purposes = ["lighting"];
        const lighting = compileEcommerceImageRequest(edit, profile).prompt;
        expect(lighting).toContain("重建接触阴影");
        expect(lighting).toContain("清空辅助图中的可移动物件");
        edit.referenceUses![1].purposes = ["composition"];
        const framing = compileEcommerceImageRequest(edit, profile).prompt;
        expect(framing).toContain("不沿用辅助图两侧摆件或窗景");
        expect(framing).not.toContain("光向、光比和阴影关系");
        expect(lighting).toContain("商品本身的暖木色");
        expect(lighting).not.toContain("主体占比与留白，不复制");
        edit.delta.requestedChanges = ["把客厅边柜放到纯白底"];
        expect(compileEcommerceImageRequest(edit, profile).prompt).toContain("不添加陈设");
    });
    it.each(["gpt-image-2.6-sunburst", "nano-banana-2"])("sends visual direction rather than internal skill routing to %s", (model) => {
        const profile = resolveEcommerceImageProviderProfile(snapshot(model, model === "nano-banana-2" ? "gemini" : "openai"))!;
        const edit = plan();
        const unselected = compileEcommerceImageRequest(edit, profile).prompt;
        expect(unselected).toContain("忠实呈现商品材质");
        expect(unselected).not.toMatch(/Codex CLI|device-mockup|VOZEB PRO/);
        expect(compileEcommerceImageRequest(localEditPlan(), profile).prompt).not.toContain("忠实呈现商品材质");
        edit.selectedSkills = [{ ...ECOMMERCE_IMAGE_SKILL, workspaces: ["image"], keywords: [], plannerSummary: "电商生图" }];
        edit.canvas = { mode: "ratio", size: { width: 2, height: 3 }, source: "user_text", allowReframe: true };
        const prompt = compileEcommerceImageRequest(edit, profile).prompt;
        expect(prompt).not.toMatch(/Codex CLI|device-mockup|VOZEB PRO|（ratio）/);
        expect(prompt.match(/忠实呈现商品材质/g)).toHaveLength(1);
        edit.selectedSkills[0].instructions = "使用蓝色剪纸风格";
        expect(compileEcommerceImageRequest(edit, profile).prompt).toContain("使用蓝色剪纸风格");
    });
    it("keeps the frozen route byte shape when rebuilding a pre-family GPT execution", () => {
        const route = snapshot("gpt-image-2.6-sunburst", "openai");
        const execution = compileEcommerceImageRequest(sceneEditPlan(), resolveEcommerceImageProviderProfile(route)!);
        expect(execution.modelSnapshot).toStrictEqual(route);
    });

    it.each(["gpt-image-2.6-sunburst", "nano-banana-2"])("grounds new environments without restaging local edits: %s", (model) => {
        const profile = resolveEcommerceImageProviderProfile(snapshot(model, model === "nano-banana-2" ? "gemini" : "openai"))!;
        expect(compileEcommerceImageRequest(plan(), profile).prompt).toContain("支撑面");
        expect(compileEcommerceImageRequest(localEditPlan(), profile).prompt).not.toContain("支撑面");
    });

    it.each(["gpt-image-2.5-flare", "nano-banana-2"])("successfully compiles only authorized lighting cues for v6 product-to-scene: %s", (model) => {
        const edit: EcommerceEditPlan = {
            ...plan(),
            planVersion: "ecommerce-edit.v6",
            strategy: "integrated_scene",
            baseline: { productFacts: plan().baseline.productFacts, sceneFacts: null },
            referenceUses: [
                { assetId: "product", alias: "图片2", purposes: ["edit_target", "product_identity"], usedCueIds: [] },
                { assetId: "scene", alias: "图片1", purposes: ["lighting"], usedCueIds: ["light"] },
            ],
        };
        const original = structuredClone(edit);
        const compiled = compileEcommerceImageRequest(edit, resolveEcommerceImageProviderProfile(snapshot(model, model === "nano-banana-2" ? "gemini" : "openai"))!);
        expect(compiled.state).toBe("ready");
        expect(compiled.referenceMapping).toEqual([
            { assetId: "product", userAlias: "图片2", providerIndex: 0, purposes: ["edit_target", "product_identity"] },
            { assetId: "scene", userAlias: "图片1", providerIndex: 1, purposes: ["lighting"] },
        ]);
        expect(compiled.prompt).toContain(model === "nano-banana-2" ? "参考图2（图片1）仅提供光线" : "scene=lighting cues=light");
        expect(compiled.prompt).not.toMatch(/场景参考仅决定|用途=(?:style|composition)|scene=(?:style|composition)/);
        if (model !== "nano-banana-2") expect(compiled.prompt).toMatch(/辅助参考只能.*绑定用途.*已选线索.*其他视觉属性不得导入/);
        expect(compiled.prompt).toContain(model === "nano-banana-2" ? "轮廓、品牌文字、颜色、材质、比例、视角" : "outline、brand_text、color、material、scale、view");
        expect(compiled.prompt).toContain("place in a modern room");
        expect(compiled.photography).toBeUndefined();
        expect(edit).toEqual(original);
    });

    it.each(["ecommerce-edit.v1", "ecommerce-edit.v5"] as const)("preserves the original product-to-scene instruction for %s", (planVersion) => {
        const compiled = compileEcommerceImageRequest({ ...plan(), planVersion }, resolveEcommerceImageProviderProfile(snapshot("gpt-image-2.5-flare", "openai"))!);
        expect(compiled.prompt).toContain("商品锚点决定商品身份；场景参考仅决定空间、构图、光线和氛围。");
        expect(compiled.referenceMapping).toBeUndefined();
    });

    it.each(["gpt-image-2.5-flare", "nano-banana-2"])("refuses a v6 reference purpose without any frozen cue before compiling %s", (model) => {
        const edit: EcommerceEditPlan = {
            ...sceneEditPlan(),
            planVersion: "ecommerce-edit.v6",
            source: { productAnchorId: null, currentSceneBaselineId: "scene-original", sceneReferenceIds: ["style"] },
            referenceUses: [
                { assetId: "scene-original", alias: "图片2", purposes: ["edit_target"], usedCueIds: [] },
                { assetId: "style", alias: "图片1", purposes: ["lighting"], usedCueIds: [] },
            ],
        };
        const original = structuredClone(edit);
        expect(() => compileEcommerceImageRequest(edit, resolveEcommerceImageProviderProfile(snapshot(model, model === "nano-banana-2" ? "gemini" : "openai"))!)).toThrow("线索");
        expect(edit).toEqual(original);
    });
    it.each(["gpt-image-2.5-flare", "nano-banana-2"])("compiles bounded photography for %s with real provider mask support", (model) => {
        const photography = {
            materials: [{ objectId: "cabinet", textureDirection: "沿原图木纹方向", textureScale: "保留细木纹尺度", roughness: "保留细哑光", gloss: "保留原有低光泽" }],
            lighting: { keyLight: "保留左侧柔光", fillLight: "保留弱补光", whiteBalance: "保持中性", contactShadow: "仅在允许区域融合花瓶接触阴影" },
            composition: { focalSubject: "柜体明度层次不变", depth: "纵深不变", negativeSpace: "留白不变" },
        };
        const edit: EcommerceEditPlan = { ...sceneEditPlan(), planVersion: "ecommerce-edit.v5", photography, protection: { scope: "local", protectedObjectIds: ["cabinet"], preserveOutsideMask: true, allowLightingChange: false } };
        const compiled = compileEcommerceImageRequest(edit, resolveEcommerceImageProviderProfile(snapshot(model, model === "nano-banana-2" ? "gemini" : "openai"))!);
        expect(compiled.photography).toEqual(photography);
        expect(compiled.prompt).toContain("沿原图木纹方向");
        expect(compiled.prompt).toContain("保留原有低光泽");
        expect(compiled.prompt).toContain("仅在允许区域");
        expect(compiled.prompt).toContain("不得改变全图光照");
        expect(compiled.compilerVersion).toBe(model === "nano-banana-2" ? "ecommerce-nano-banana-2.v3" : "ecommerce-openai-image-2.5.v3");
        expect(compiled.state).toBe(model === "nano-banana-2" ? "needs_review" : "ready");
        edit.photography!.materials[0].gloss = "mutated";
        expect(compiled.photography?.materials[0].gloss).toBe("保留原有低光泽");
    });
    it("requires a real independent mask for local scene protection", () => {
        const localScenePlan = {
            ...sceneEditPlan(),
            delta: { requestedChanges: ["只加柜面花瓶"], targetObjects: ["vase"], targetRegions: ["cabinet top"] },
            protection: { scope: "local" as const, protectedObjectIds: ["cabinet"], preserveOutsideMask: true, allowLightingChange: false },
        };
        const maskedProfile = resolveEcommerceImageProviderProfile(snapshot("gpt-image-2.5-flare", "openai"))!;
        expect(compileEcommerceImageRequest(localScenePlan, maskedProfile).prompt).toContain("杆件中心线");
        expect(compileEcommerceImageRequest(localScenePlan, maskedProfile)).toMatchObject({ state: "ready", compilerVersion: "ecommerce-openai-image-2.5.v2", mask: { mode: "independent", required: true } });
        expect(compileEcommerceImageRequest(localScenePlan, { ...maskedProfile, supportsIndependentMask: false })).toMatchObject({ state: "needs_review", reason: "independent_mask_unsupported" });
    });
    it("never promises unchanged outside pixels for a global lighting edit", () => {
        const globalScenePlan = { ...sceneEditPlan(), protection: { scope: "global" as const, protectedObjectIds: ["cabinet"], preserveOutsideMask: false, allowLightingChange: true } };
        const compiled = compileEcommerceImageRequest(globalScenePlan, resolveEcommerceImageProviderProfile(snapshot("gpt-image-2.5-flare", "openai"))!);
        expect(compiled.mask).toBeUndefined();
        expect(compiled.protection).toEqual(globalScenePlan.protection);
        expect(compiled.prompt).toContain("不承诺选区外像素");
    });
    it("compiles the same deterministic canvas into parameters and the scene task", async () => {
        const { createEcommerceSceneEditTask } = await import("./ecommerce-generation-service");
        const canvas = { mode: "exact" as const, size: { width: 3840, height: 2160 }, source: "user_text" as const, allowReframe: false };
        const edit = { ...sceneEditPlan(), canvas };
        edit.modelRoles.generation = "nano-banana-2";
        edit.delta.requestedChanges.push("planner says portrait");
        const compiled = compileEcommerceImageRequest(edit, resolveEcommerceImageProviderProfile(snapshot("nano-banana-2", "gemini"))!);
        const task = createEcommerceSceneEditTask(
            { id: "run", prompt: "保持原尺寸", generationPreferences: { mode: "image", image: { size: "3:2" } } },
            edit,
            [{ id: "scene-original", type: "image", serverUrl: "/api/reference-assets/scene.png", status: "ready", metadata: {}, userId: "u", conversationId: "c", ordinal: 0, title: "scene", createdAt: 1, updatedAt: 1 }],
            compiled,
        );
        expect(compiled).toMatchObject({ canvas, parameters: { size: "3840x2160" } });
        expect(compiled.prompt).toContain("3840x2160");
        expect(task.ratio).toBe("3840x2160");
        expect(task.ecommerceExecution?.canvas).toEqual(canvas);
    });
    it.each([
        ["gpt-image-2.5-flare", "gpt-image-2.5-flare"],
        ["gpt-image-2.5-sunburst", "gpt-image-2.5-sunburst"],
        ["gpt-image-2.6-sunburst", "gpt-image-2.6-sunburst"],
        ["gpt-image-2.6-flare", "gpt-image-2.6-flare"],
    ])("keeps the %s execution profile distinct while using the OpenAI compiler family", (upstreamModel, profileId) => {
        const profile = resolveEcommerceImageProviderProfile(snapshot(upstreamModel, "openai"));
        const compiled = compileEcommerceImageRequest(plan(), profile!);

        expect(profile).toMatchObject({ profileId, compilerFamily: "openai-image-2.5", supportsIndependentMask: true });
        expect(compiled).toMatchObject({
            state: "ready",
            compilerVersion: "ecommerce-openai-image-2.5.v1",
            providerProfileId: profileId,
            referenceRoles: [
                { assetId: "product", role: "product" },
                { assetId: "scene", role: "scene" },
            ],
            mask: { mode: "independent", required: true },
        });
        expect(compiled.prompt).toContain("strict_product");
        expect(compiled.prompt).toContain("product");
        expect(compiled.prompt).not.toContain("foundation");
        expect(compiled.prompt).not.toContain("model reason");
    });

    it("uses the Nano Banana compiler but fails closed for strict independent-mask editing", () => {
        const profile = resolveEcommerceImageProviderProfile(snapshot("nano-banana-2", "gemini"));
        const compiled = compileEcommerceImageRequest(plan(), profile!);

        expect(profile).toMatchObject({ profileId: "nano-banana-2", compilerFamily: "nano-banana-2", supportsIndependentMask: false });
        expect(compiled).toMatchObject({
            state: "needs_review",
            compilerVersion: "ecommerce-nano-banana-2.v1",
            providerProfileId: "nano-banana-2",
            reason: "independent_mask_unsupported",
        });
        expect(compiled.prompt).toContain("商品锚点");
        expect(compiled).not.toHaveProperty("mask");
    });

    it("orders local-edit references as current scene baseline then immutable product anchor", () => {
        const profile = resolveEcommerceImageProviderProfile(snapshot("gpt-image-2.5-flare", "openai"));
        const compiled = compileEcommerceImageRequest(localEditPlan(), profile!);

        expect(compiled.referenceRoles).toEqual([
            { assetId: "result", role: "scene" },
            { assetId: "product", role: "product" },
        ]);
        expect(compiled.prompt).toContain("coffee table");
        expect(compiled.prompt).toContain("right background");
    });

    it("compiles a scene edit with only the scene baseline and no product mask", () => {
        const profile = resolveEcommerceImageProviderProfile(snapshot("nano-banana-2", "gemini"));
        const compiled = compileEcommerceImageRequest(sceneEditPlan(), profile!);

        expect(compiled).toMatchObject({
            state: "ready",
            referenceRoles: [{ assetId: "scene-original", role: "scene" }],
        });
        expect(compiled).not.toHaveProperty("mask");
        expect(compiled.prompt).toContain("冬日阳光");
        expect(compiled.prompt).toContain("保持房间布局");
    });

    it.each([
        ["gemini-3.1-flash-image", "openai", "banana"],
        ["gemini-nano-banana-3", "openai", "banana"],
        ["models/Nano_Banana_Pro", "openai", "banana"],
        ["gpt-image-3", "gemini", "gpt"],
        ["future-image-model", "openai", "gpt"],
        ["unknown", "gemini", "banana"],
    ] as const)("compiles %s without rewriting its wire identity", (model, format, family) => {
        const profile = resolveEcommerceImageProviderProfile(snapshot(model, format))!;
        const execution = compileEcommerceImageRequest(sceneEditPlan(), profile);
        expect(execution).toMatchObject({ state: "ready", modelSnapshot: { upstreamModel: model, apiFormat: format } });
        expect(execution.compilerVersion).toContain(family === "banana" ? "nano-banana" : "openai-image");
    });
});

function snapshot(upstreamModel: string, apiFormat: "openai" | "gemini"): EcommerceRoleRouteSnapshot {
    return {
        logicalRole: "image_generation",
        capability: "image",
        logicalModelId: upstreamModel,
        channelId: `${apiFormat}-channel`,
        upstreamModel,
        apiFormat,
        imageEdit: resolveImageEditProtocol({ apiFormat, model: upstreamModel }),
    };
}

function plan(): EcommerceEditPlan {
    return {
        planVersion: "ecommerce-edit.v1",
        operation: "product_to_scene",
        source: { productAnchorId: "product", currentSceneBaselineId: null, sceneReferenceIds: ["scene"] },
        baseline: {
            productFacts: { identity: "oak chair", outline: "curved back", color: "oak", material: "wood", brandText: [], view: "front" },
            sceneFacts: { space: "living room", composition: "eye level", lighting: "soft daylight" },
        },
        delta: { requestedChanges: ["place in a modern room"], targetObjects: ["room"], targetRegions: ["background"] },
        preserve: { productCore: ["outline", "brand_text", "color", "material", "scale", "view"], sceneElements: [] },
        strategy: "strict_product",
        modelRoles: { visionAnalysis: "vision", editPlanning: "planner", generation: "image", qualityCheck: "quality" },
        continuity: { parentResultId: null, branchId: "branch" },
        validation: { requiredChecks: ["product_identity"] },
    };
}

function localEditPlan(): EcommerceEditPlan {
    return {
        ...plan(),
        operation: "local_edit",
        source: { productAnchorId: "product", currentSceneBaselineId: "result", sceneReferenceIds: [] },
        delta: { requestedChanges: ["add a coffee table"], targetObjects: ["coffee table"], targetRegions: ["right background"] },
    };
}

function sceneEditPlan(): EcommerceEditPlan {
    return {
        ...plan(),
        operation: "scene_edit",
        source: { productAnchorId: null, currentSceneBaselineId: "scene-original", sceneReferenceIds: [] },
        baseline: {
            productFacts: null,
            sceneFacts: { space: "living room", composition: "eye level", lighting: "soft daylight" },
        },
        delta: {
            requestedChanges: ["改为冬日阳光"],
            targetObjects: ["lighting-main"],
            targetRegions: ["whole-scene"],
        },
        preserve: { productCore: [], sceneElements: ["保持房间布局", "保持家具和机位"] },
        strategy: "integrated_scene",
        validation: { requiredChecks: ["requested_edit", "scene_preservation"] },
    } as EcommerceEditPlan;
}
