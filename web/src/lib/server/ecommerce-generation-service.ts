import sharp from "sharp";

import { CREATIVE_UPLOAD_MAX_BYTES } from "@/lib/creative-upload";
import { extractImageSizeFromPrompt, normalizeImageSizeValue, parseImageDimensions } from "@/lib/image-size";
import { parseImageRatio } from "@/lib/image-generation-size";
import type { CreativeAsset, CreativeGenerationPreferences, CreativeSurface } from "@/lib/creative-runtime-contract";
import { fetchInternalApi } from "@/lib/server/internal-origin";
import { maintenanceWorkerContextHeaders } from "@/lib/server/maintenance-auth";
import { fetchSafeOutbound } from "@/lib/server/safe-outbound-fetch";
import { EcommerceProductSegmentationError } from "../image-processing/core";

import { ecommerceCanvasSize, ecommerceImagePreferences, validateEcommerceDimensions, type EcommerceCanvasInput, type EcommerceDimensions, type EcommerceEditPlan } from "./ecommerce-edit-plan";
import { normalizeGeneratedImageBytes } from "./generated-image-normalizer";
import { ECOMMERCE_IMAGE_MAX_INPUT_PIXELS } from "./ecommerce-vision-image";
import type { EcommerceCompiledImageRequest } from "./ecommerce-image-compiler";
import type { SceneEditProtection, ProductProtectionRegions } from "./ecommerce-product-regions";
import type { AgentRun, AgentRunTask } from "./agent-run-store";
import { assetAccessUrl } from "./agent-run-surface-policy";
import { assertEcommerceReferenceContent, EcommerceReferenceSourceReadError } from "./ecommerce-reference-recovery";

export type EcommerceProgressStage = "identifying_product" | "planning_scene" | "generating_image" | "checking_result";
export type EcommerceRolloutStage = "default" | "shadow" | "internal" | "canary";
export type EcommerceRolloutSettings = { mode?: unknown; canaryUserIds?: unknown };

export { EcommerceProductSegmentationError };

export function isIndependentEcommerceCreation(prompt: string) {
    return (
        /^(?:请|帮我|请帮我)?(?:生成|制作|创作|绘制|新建|设计)(?:一|两|多|几|\d+)张/.test(prompt.trim()) &&
        !/同款|同一|这款|这个|这张|该商品|原图|原来|原有|上[一张次轮]|之前|刚才|参考|基于|沿用|继续|保持|保留|不变|再来|改成|换成|替换|图[一二三\d]/.test(prompt)
    );
}

export function isEcommerceImageRequest(run: { generationPreferences?: CreativeGenerationPreferences }, selectedModelCapabilities: string[] = [], hasReferenceImage = false): boolean {
    const explicitMode = run.generationPreferences?.mode;
    if (explicitMode) return explicitMode === "image";
    if (selectedModelCapabilities.length) return selectedModelCapabilities.every((capability) => capability === "image");
    return hasReferenceImage;
}

export function isEcommerceNoAttachmentContinuation(run: { referencedAssetIds: string[]; generationPreferences?: CreativeGenerationPreferences }, selectedModelCapabilities: string[] = []): boolean {
    return run.referencedAssetIds.length === 0 && !run.generationPreferences?.mode && !selectedModelCapabilities.some((capability) => capability !== "image");
}

export function ecommerceGenerationEnabled(
    value: unknown,
    run: { userId?: string; surface: CreativeSurface; referencedAssetIds: string[]; generationPreferences?: CreativeGenerationPreferences },
    hasContinuityResult = false,
    selectedModelCapabilities: string[] = [],
    hasReferenceImage = false,
): boolean {
    const stage = ecommerceRolloutStage(value, run.userId || "");
    return (
        (stage === "internal" || stage === "canary") &&
        run.surface === "chat" &&
        (isEcommerceImageRequest(run, selectedModelCapabilities, hasReferenceImage) || (hasContinuityResult && isEcommerceNoAttachmentContinuation(run, selectedModelCapabilities))) &&
        ((run.referencedAssetIds.length >= 1 && hasReferenceImage) || hasContinuityResult)
    );
}

export function ecommerceRolloutStage(value: unknown, userId: string): EcommerceRolloutStage {
    const settings = normalizeRolloutSettings(value);
    const mode = typeof settings.mode === "string" ? settings.mode.trim().toLowerCase() : "";
    if (mode === "shadow") return "shadow";
    if (mode === "internal") return "internal";
    if (mode === "enabled") return "canary";
    if (mode !== "canary") return "default";
    const canaryUserIds = Array.isArray(settings.canaryUserIds)
        ? settings.canaryUserIds
              .filter((item): item is string => typeof item === "string")
              .map((item) => item.trim())
              .filter(Boolean)
        : [];
    return userId.trim() && canaryUserIds.includes(userId.trim()) ? "canary" : "default";
}

export function publicEcommerceProgress(stage: EcommerceProgressStage): string {
    return {
        identifying_product: "正在识别商品",
        planning_scene: "正在规划场景",
        generating_image: "正在生成图片",
        checking_result: "正在检查商品细节",
    }[stage];
}

function normalizeRolloutSettings(value: unknown): EcommerceRolloutSettings {
    if (value && typeof value === "object" && !Array.isArray(value)) return value as EcommerceRolloutSettings;
    if (typeof value !== "string") return {};
    const source = value.trim();
    if (!source.startsWith("{")) return { mode: source };
    try {
        const parsed = JSON.parse(source);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as EcommerceRolloutSettings) : {};
    } catch {
        return {};
    }
}

export async function loadEcommercePlanningImage(url: string, origin: string, cookie: string, expectedSha256?: string): Promise<Buffer> {
    const source = url.trim();
    let response: Response | null;
    try {
        response = source.startsWith("/api/")
            ? await fetchInternalApi(`${origin}${source}`, { headers: maintenanceWorkerContextHeaders(cookie) || { cookie }, cache: "no-store" })
            : /^https:\/\//i.test(source)
              ? await fetchSafeOutbound(source, { cache: "no-store" })
              : null;
    } catch {
        throw new EcommerceReferenceSourceReadError();
    }
    if (!response?.ok) throw new EcommerceReferenceSourceReadError(response?.status);
    const mimeType = response.headers.get("content-type")?.split(";")[0].toLowerCase() || "";
    const contentLength = Number(response.headers.get("content-length") || 0);
    if (!mimeType.startsWith("image/") || contentLength > CREATIVE_UPLOAD_MAX_BYTES) {
        throw new EcommerceProductSegmentationError("商品图片无效或过大");
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length || bytes.length > CREATIVE_UPLOAD_MAX_BYTES) {
        throw new EcommerceProductSegmentationError("商品图片无效或过大");
    }
    if (expectedSha256 !== undefined) assertEcommerceReferenceContent(bytes, expectedSha256);
    return bytes;
}

export async function decodeEcommerceCanvasSize(bytes: Buffer): Promise<EcommerceDimensions> {
    const decoded = await normalizeGeneratedImageBytes(bytes, "image/png", undefined, ECOMMERCE_IMAGE_MAX_INPUT_PIXELS);
    const size = { width: decoded.width!, height: decoded.height! };
    validateEcommerceDimensions(size);
    return size;
}

export function ecommerceCanvasInputFromRequest(prompt: string, configuredSize?: string, baselineSize?: EcommerceDimensions): Omit<EcommerceCanvasInput, "operation"> {
    const requested = extractImageSizeFromPrompt(prompt);
    const exact = parseImageDimensions(requested);
    const ratio = !exact && canvasRatioSize(requested);
    const userRequest: EcommerceCanvasInput["userRequest"] = exact
        ? { mode: "exact", size: exact }
        : ratio
          ? { mode: "ratio", size: ratio }
          : /(?:保持|保留|维持|沿用|使用|不改变|不变更).{0,8}(?:原(?:图|始)?(?:的)?尺寸|原(?:图|始)?(?:的)?分辨率)|(?:尺寸|分辨率).{0,4}(?:保持不变|不变)|(?:preserve|keep|retain|maintain)\s+(?:the\s+)?original\s+(?:size|dimensions|resolution)|same\s+(?:size|dimensions|resolution)/i.test(
                  prompt,
              )
            ? { mode: "preserve" }
            : undefined;
    const configured = normalizeImageSizeValue(configuredSize);
    const explicitSize = parseImageDimensions(configured);
    const explicitRatio = !explicitSize && canvasRatioSize(configured);
    return { ...(userRequest ? { userRequest } : {}), ...(explicitSize ? { explicitSize } : {}), ...(explicitRatio ? { explicitRatio } : {}), ...(baselineSize ? { baselineSize } : {}) };
}

function canvasRatioSize(value: string): EcommerceDimensions | undefined {
    if (!value.includes(":")) return;
    const { width, height } = parseImageRatio(value);
    const scale = 10 ** Math.max(...value.split(":").map((part) => part.split(".")[1]?.length || 0));
    return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

export function createEcommerceProductSceneTask(
    run: { id: string; prompt: string; generationPreferences?: CreativeGenerationPreferences },
    plan: EcommerceEditPlan,
    assets: CreativeAsset[],
    productProtectionRegions: ProductProtectionRegions,
    ecommerceExecution: EcommerceCompiledImageRequest,
): AgentRunTask {
    if (plan.operation !== "product_to_scene" || plan.strategy !== "strict_product") {
        throw new Error("首期商品场景生成只允许 product_to_scene + strict_product");
    }
    if (!plan.source.productAnchorId) throw new Error("商品场景生成缺少商品锚点");
    assertReadyEcommerceExecution(plan, ecommerceExecution);
    const byId = new Map(assets.map((asset) => [asset.id, asset]));
    const product = byId.get(plan.source.productAnchorId);
    if (!product || product.type !== "image" || !assetAccessUrl(product)) throw new Error("商品锚点图片不可用");
    const sceneAssets = plan.source.sceneReferenceIds.map((id) => byId.get(id));
    if (sceneAssets.some((asset) => !asset || asset.type !== "image" || !assetAccessUrl(asset))) throw new Error("场景参考图片不可用");
    const references = [product, ...(sceneAssets as CreativeAsset[])].map((asset, index) => ({
        assetId: asset.id,
        url: assetAccessUrl(asset)!,
        type: "image" as const,
        ecommerceRole: index === 0 ? ("product" as const) : ("scene" as const),
        ...(index === 0
            ? {
                  width: productProtectionRegions.sourceSize.width,
                  height: productProtectionRegions.sourceSize.height,
              }
            : {
                  ...(Number.isFinite(asset.width) ? { width: asset.width } : {}),
                  ...(Number.isFinite(asset.height) ? { height: asset.height } : {}),
              }),
    }));
    assertCompiledReferences(references, ecommerceExecution);
    const userPrompt = run.prompt.trim();
    const preferences = ecommerceImagePreferences(plan, run.generationPreferences?.image);
    return {
        id: plan.taskId || "ecommerce-product-scene",
        referenceAssetId: product.id,
        referenceUrl: references[0].url,
        referenceType: "image",
        references,
        productProtectionRegions,
        title: "商品场景图",
        type: "image",
        model: ecommerceExecution.modelSnapshot.logicalModelId,
        ecommerceExecution,
        optimizedPrompt: userPrompt,
        prompt: ecommerceExecution.prompt,
        count: Math.max(1, preferences?.count || 1),
        ...(ecommerceExecution.canvas ? { ratio: ecommerceCanvasSize(ecommerceExecution.canvas) } : preferences?.size ? { ratio: preferences.size } : {}),
        ...(ecommerceExecution.generationInput ? { quality: ecommerceExecution.generationInput.quality } : preferences?.quality ? { quality: preferences.quality } : {}),
        dependencies: [],
        status: "ready",
        attempts: 0,
    };
}

export function createEcommerceLocalEditTask(
    run: { id: string; prompt: string; generationPreferences?: CreativeGenerationPreferences },
    plan: EcommerceEditPlan,
    assets: CreativeAsset[],
    productProtectionRegions: ProductProtectionRegions,
    ecommerceExecution: EcommerceCompiledImageRequest,
): AgentRunTask {
    if (plan.operation !== "local_edit" || plan.strategy !== "strict_product" || !plan.source.currentSceneBaselineId) {
        throw new Error("首期局部编辑只允许有明确场景基线的 local_edit + strict_product");
    }
    if (!plan.source.productAnchorId) throw new Error("商品局部编辑缺少商品锚点");
    if (productProtectionRegions.productAnchorId !== plan.source.productAnchorId || productProtectionRegions.sourceAssetId !== plan.source.currentSceneBaselineId) {
        throw new Error("局部编辑保护区域与商品锚点或当前场景基线不一致");
    }
    assertReadyEcommerceExecution(plan, ecommerceExecution);
    const byId = new Map(assets.map((asset) => [asset.id, asset]));
    const scene = byId.get(plan.source.currentSceneBaselineId);
    const product = byId.get(plan.source.productAnchorId);
    if (!scene || scene.type !== "image" || !assetAccessUrl(scene)) throw new Error("当前场景基线不可用");
    if (!product || product.type !== "image" || !assetAccessUrl(product)) throw new Error("原始商品锚点不可用");
    const references = [
        {
            assetId: scene.id,
            url: assetAccessUrl(scene)!,
            type: "image" as const,
            ecommerceRole: "scene" as const,
            width: productProtectionRegions.sourceSize.width,
            height: productProtectionRegions.sourceSize.height,
        },
        {
            assetId: product.id,
            url: assetAccessUrl(product)!,
            type: "image" as const,
            ecommerceRole: "product" as const,
            ...(Number.isFinite(product.width) ? { width: product.width } : {}),
            ...(Number.isFinite(product.height) ? { height: product.height } : {}),
        },
        ...sceneReferenceAssets(plan, assets).map((asset) => ({
            assetId: asset.id,
            url: assetAccessUrl(asset)!,
            type: "image" as const,
            ecommerceRole: "scene" as const,
            ...(Number.isFinite(asset.width) ? { width: asset.width } : {}),
            ...(Number.isFinite(asset.height) ? { height: asset.height } : {}),
        })),
    ];
    assertCompiledReferences(references, ecommerceExecution);
    const userPrompt = run.prompt.trim();
    const preferences = ecommerceImagePreferences(plan, run.generationPreferences?.image);
    return {
        id: plan.taskId || "ecommerce-local-edit",
        referenceAssetId: scene.id,
        referenceUrl: references[0].url,
        referenceType: "image",
        references,
        productProtectionRegions,
        title: "商品场景局部修改",
        type: "image",
        model: ecommerceExecution.modelSnapshot.logicalModelId,
        ecommerceExecution,
        optimizedPrompt: userPrompt,
        prompt: ecommerceExecution.prompt,
        count: Math.max(1, preferences?.count || 1),
        ...(ecommerceExecution.canvas ? { ratio: ecommerceCanvasSize(ecommerceExecution.canvas) } : preferences?.size ? { ratio: preferences.size } : {}),
        ...(preferences?.quality ? { quality: preferences.quality } : {}),
        dependencies: [],
        status: "ready",
        attempts: 0,
    };
}

export function createEcommerceSceneEditTask(
    run: { id: string; prompt: string; generationPreferences?: CreativeGenerationPreferences },
    plan: EcommerceEditPlan,
    assets: CreativeAsset[],
    ecommerceExecution: EcommerceCompiledImageRequest,
    sceneProtection?: SceneEditProtection,
): AgentRunTask {
    const fullImage = plan.strategy === "full_image";
    if (!fullImage && (plan.operation !== "scene_edit" || plan.strategy !== "integrated_scene" || !plan.source.currentSceneBaselineId || plan.source.productAnchorId)) throw new Error("场景编辑只允许无商品锚点的 scene_edit + integrated_scene");
    assertReadyEcommerceExecution(plan, ecommerceExecution);
    if (fullImage && (plan.planVersion !== "ecommerce-edit.v7" || ecommerceExecution.mask || sceneProtection || plan.protection?.scope !== "global")) throw new Error("整图执行计划不能包含保护蒙版");
    if (plan.protection?.scope === "local" && (!sceneProtection || sceneProtection.sourceAssetId !== plan.source.currentSceneBaselineId)) throw new Error("局部场景编辑缺少用户确认的允许区域");
    const references = ecommerceExecution.referenceRoles.map(({ assetId, role }) => {
        const asset = assets.find((item) => item.id === assetId && item.type === "image" && item.status === "ready");
        const url = asset && assetAccessUrl(asset);
        if (!asset || !url) throw new Error("编辑参考图片不可用");
        return { assetId, url, type: "image" as const, ecommerceRole: role, ...(Number.isFinite(asset.width) ? { width: asset.width } : {}), ...(Number.isFinite(asset.height) ? { height: asset.height } : {}) };
    });
    const scene = assets.find((asset) => asset.id === (plan.source.currentSceneBaselineId || plan.source.productAnchorId));
    if (!scene || references[0]?.assetId !== scene.id) throw new Error("整图编辑目标与参考顺序不一致");
    const sceneUrl = references[0].url;
    assertCompiledReferences(references, ecommerceExecution);
    const preferences = ecommerceImagePreferences(plan, run.generationPreferences?.image);
    return {
        id: plan.taskId || "ecommerce-scene-edit",
        referenceAssetId: scene.id,
        referenceUrl: sceneUrl,
        referenceType: "image",
        references,
        title: "场景图片修改",
        type: "image",
        model: ecommerceExecution.modelSnapshot.logicalModelId,
        ecommerceExecution,
        ...(sceneProtection ? { sceneProtection: structuredClone(sceneProtection) } : {}),
        optimizedPrompt: run.prompt.trim(),
        prompt: ecommerceExecution.prompt,
        count: Math.max(1, preferences?.count || 1),
        ...(ecommerceExecution.canvas ? { ratio: ecommerceCanvasSize(ecommerceExecution.canvas) } : preferences?.size ? { ratio: preferences.size } : {}),
        ...(preferences?.quality ? { quality: preferences.quality } : {}),
        dependencies: [],
        status: "ready",
        attempts: 0,
    };
}

function assertReadyEcommerceExecution(plan: EcommerceEditPlan, execution: EcommerceCompiledImageRequest) {
    if (JSON.stringify(plan.canvas) !== JSON.stringify(execution.canvas)) throw new Error("生图执行快照与编辑计划的画布约束不一致");
    if (JSON.stringify(plan.protection) !== JSON.stringify(execution.protection)) throw new Error("生图执行快照与编辑计划的保护约束不一致");
    if (execution.state !== "ready") throw new Error("当前生图模型不满足电商图片执行要求");
    if (execution.modelSnapshot.logicalRole !== "image_generation" || execution.modelSnapshot.logicalModelId !== plan.modelRoles.generation) {
        throw new Error("生图执行快照与编辑计划的模型角色不一致");
    }
}

function sceneReferenceAssets(plan: EcommerceEditPlan, assets: CreativeAsset[]) {
    return [...new Set(plan.source.sceneReferenceIds)]
        .filter((id) => id !== plan.source.currentSceneBaselineId && id !== plan.source.productAnchorId)
        .map((id) => {
            const asset = assets.find((candidate) => candidate.id === id && candidate.type === "image" && candidate.status === "ready");
            if (!asset || !assetAccessUrl(asset)) throw new Error("辅助参考图片不可用");
            return asset;
        });
}

function assertCompiledReferences(references: NonNullable<AgentRunTask["references"]>, execution: EcommerceCompiledImageRequest) {
    const actual = references.map((reference) => ({ assetId: reference.assetId || "", role: reference.ecommerceRole || "" }));
    if (actual.length !== execution.referenceRoles.length || actual.some((reference, index) => reference.assetId !== execution.referenceRoles[index]?.assetId || reference.role !== execution.referenceRoles[index]?.role)) {
        throw new Error("生图编译器的参考图角色与实际任务不一致");
    }
}
