import { getAuthSettings } from "@/lib/auth/store";
import { CREATIVE_IMAGE_REFERENCE_LIMIT } from "@/lib/creative-upload";
import { creativeImageReferenceLimit, creativeModelProfileForLogicalModel } from "@/lib/creative-model-capabilities";
import { commitAgentImageProcessingFact, repairAgentImageProcessingFacts, type AgentImageProcessingFact, type AgentImageProcessingObservation } from "./agent-run-image-processing-projection";
import type { ReviewFrozenMedia, RunMutation } from "./creative-runtime-repository";
import { reviewContextDigest } from "./ecommerce-visual-review-identity";
import { nanoid } from "nanoid";
import { isDeepStrictEqual } from "node:util";
import type { CreativeFoundation, CreativeReview } from "@/lib/creative-agent-contract";
import { CreativeRuntimeInputError, MAX_SNAPSHOT_BYTES, type CreativeAsset, type CreativeGenerationPreferences, type CreativeProjectHandoffPlan, type CreativeRunRequest, type CreativeSurface } from "@/lib/creative-runtime-contract";
import { extractImageSizeFromPrompt } from "@/lib/image-size";
import { videoFrameAssetIds, type VideoReferenceRole } from "@/lib/video-reference-contract";
import type { ProductProtectionRegions } from "./ecommerce-product-regions";
import type { EcommerceCompiledImageRequest } from "./ecommerce-image-compiler";
import { createCreativeRunBundle, getCreativeAssetsByIds, getCreativeRunByClientRequestId, mutateCreativeRun } from "./creative-runtime-store";
import { getStoredGenerationTask, queryStoredGenerationTasks } from "./generation-task-store";
import { cancelledRunCanvasOps, taskCanvasEventOps } from "./agent-run-canvas-ops";
import { agentRequirementAcknowledgement } from "@/lib/agent-requirement-acknowledgement";
import { agentTaskCompletionMessage } from "./agent-run-messages";
import type { AgentRunPlannerAudit } from "./agent-run-audit";
import { AGENT_REQUEST_SCHEMA } from "./agent-prompt-json";
import { normalizeAgentRunCanvasSnapshot, selectedCanvasNodeIds } from "./agent-run-canvas-snapshot";
import { getDramaProject } from "./drama-project-store";
import { getCanvasProject } from "./canvas-project-store";
import { ECOMMERCE_GENERATION_SNAPSHOT_VERSION, ecommerceRunForTask, type EcommerceGenerationSnapshotRecord } from "./ecommerce-generation-snapshot";
import { toSafeGenerationErrorMessage } from "./generation-errors";
import { getEnhancementJob } from "./database/image-enhancement-job-repository";
import type { ImageTask } from "./image-task-store";
import { enhancementNativeIdentityMatches, imageTaskEnhancementDelivery } from "./image-enhancement-enqueue";

export type AgentRunStatus = "planning" | "running" | "paused" | "completed" | "failed" | "cancelled";
export type AgentRunReviewStatus = "review_pending" | "reviewing" | "review_completed" | "review_unavailable";
export type AgentRunFailureStage = "planning" | "task_execution" | "refund";
export type AgentRunCandidateFailure = { channelId: string; upstreamModel: string; error: string };
export type AgentRunReference = {
    assetId?: string;
    nodeId?: string;
    sourceTaskId?: string;
    url: string;
    type: "image" | "video" | "audio";
    role?: VideoReferenceRole;
    ecommerceRole?: "product" | "scene";
    width?: number;
    height?: number;
};
export type AgentRunChildTask = {
    id: string;
    status: "pending" | "needs_review" | "completed" | "failed" | "cancelled";
    attempt: number;
    imageProcessingFact?: AgentImageProcessingFact;
    result?: unknown;
    error?: string;
};
export type AgentRunTask = {
    id: string;
    targetNodeId?: string;
    referenceAssetId?: string;
    referenceUrl?: string;
    referenceType?: "image" | "video" | "audio";
    references?: AgentRunReference[];
    productProtectionRegions?: ProductProtectionRegions;
    sceneProtection?: import("./ecommerce-product-regions").SceneEditProtection;
    ecommerceExecution?: EcommerceCompiledImageRequest;
    title: string;
    type: "text" | "image" | "video" | "audio";
    model?: string;
    optimizedPrompt?: string;
    prompt: string;
    count: number;
    ratio?: string;
    quality?: string;
    seconds?: number;
    voice?: string;
    format?: string;
    generateAudio?: boolean;
    watermark?: boolean;
    speed?: number;
    dependencies: string[];
    status: "ready" | "running" | "needs_review" | "completed" | "failed" | "cancelled";
    attempts: number;
    taskId?: string;
    taskIds?: string[];
    childTasks?: AgentRunChildTask[];
    assetIds?: string[];
    result?: unknown;
    error?: string;
};
export type AgentRun = {
    id: string;
    userId: string;
    conversationId: string;
    clientRequestId: string;
    surface: CreativeSurface;
    projectId?: string;
    inputMessageId: string;
    assistantMessageId: string;
    prompt: string;
    publicPrompt?: string;
    snapshot?: unknown;
    referencedAssetIds: string[];
    selectedSkillIds?: string[];
    roomAssetId?: string;
    requestedModelIds?: string[];
    requestedImageSize?: string;
    generationPreferences?: CreativeGenerationPreferences;
    assetIds: string[];
    status: AgentRunStatus;
    executionId?: string;
    planningRequestId?: string;
    tasks: AgentRunTask[];
    foundation?: CreativeFoundation;
    projectHandoff?: CreativeProjectHandoffPlan;
    projectHandoffEmitted?: boolean;
    review?: CreativeReview;
    reviewed: boolean;
    reviewStatus?: AgentRunReviewStatus;
    reviewAttempts?: number;
    plannerContext?: AgentRunPlannerContextSummary;
    promptSchemaVersion?: typeof AGENT_REQUEST_SCHEMA;
    promptTransport?: "json" | "legacy";
    contextDigest?: string;
    plannerStreamMode?: "stream" | "complete";
    plannerStreamFallbackReason?: string;
    plannerAudit?: AgentRunPlannerAudit;
    ecommerceSnapshot?: EcommerceGenerationSnapshotRecord;
    ecommerceGenerations?: Array<{ snapshot: EcommerceGenerationSnapshotRecord; task?: AgentRunTask }>;
    cancellation?: AgentRunCancellation;
    failure?: string;
    failureStage?: AgentRunFailureStage;
    candidateFailures?: AgentRunCandidateFailure[];
    timings?: AgentRunTimings;
    createdAt: number;
    updatedAt: number;
};
export type AgentRunCancellation = {
    requestedAt: number;
    pendingChildTaskIds: string[];
    lastError?: string;
};
export type AgentRunPlannerContextSummary = {
    serializedChars: number;
    kept: { modelIds: string[]; skillIds: string[]; assetIds: string[]; recentMessageSequences: number[] };
    omitted: { modelIds: string[]; skillIds: string[]; assetIds: string[]; recentMessageSequences: number[] };
};
export type AgentRunTimings = {
    requestAcceptedAt: number;
    planningStartedAt?: number;
    plannerFirstByteAt?: number;
    planningCompletedAt?: number;
    firstTaskSubmittedAt?: number;
    firstResultReadyAt?: number;
    allResultsReadyAt?: number;
    reviewCompletedAt?: number;
    runCompletedAt?: number;
};
const TTL = 365 * 24 * 60 * 60 * 1000;
export const AGENT_RUN_TTL_MS = TTL;

export async function createAgentRun(userId: string, input: CreativeRunRequest) {
    await assertVideoFrameAssets(userId, input);
    if (input.surface === "chat" && input.assetIds.length) {
        const assets = await getCreativeAssetsByIds(input.assetIds, userId);
        if (input.roomAssetId) {
            const product = assets.find((a) => a.id === input.assetIds[0]);
            if (
                !product ||
                product.type !== "image" ||
                product.status !== "ready" ||
                product.conversationId !== input.conversationId ||
                (product.sourceRunId && product.sourceRunId !== "upload") ||
                !(await selectCurrentSceneBaseline(input.conversationId!, input.roomAssetId, userId))
            )
                throw new CreativeRuntimeInputError("请在原对话重新选择可用房间并上传一个新商品");
        }
        const count = assets.filter((asset) => asset.type === "image").length;
        if (count > CREATIVE_IMAGE_REFERENCE_LIMIT) throw new CreativeRuntimeInputError(`一次最多引用 ${CREATIVE_IMAGE_REFERENCE_LIMIT} 张图片`);
        if (count && input.modelIds.length) {
            const settings = await getAuthSettings();
            const models = settings.logicalModels
                .filter((model) => input.modelIds.includes(model.id) && model.capability === "image")
                .map((model) => ({ id: model.id, name: model.name, capability: "image" as const, capabilityProfile: creativeModelProfileForLogicalModel(model) }));
            const limit = creativeImageReferenceLimit(models);
            if (count > limit) throw new CreativeRuntimeInputError(`所选模型一次最多引用 ${limit} 张图片`);
        }
    }
    const now = Date.now();
    const conversationId = input.conversationId || `conversation-${nanoid()}`;
    const snapshot =
        input.surface === "canvas" && input.projectId
            ? await resolveCanvasRunSnapshot(userId, input.projectId, input.snapshot)
            : input.surface === "drama" && input.projectId
              ? await resolveDramaRunSnapshot(userId, input.projectId, input.snapshot)
              : input.snapshot;
    const run: AgentRun = {
        id: `agent-${nanoid()}`,
        userId,
        conversationId,
        clientRequestId: input.clientRequestId,
        surface: input.surface,
        projectId: input.projectId,
        inputMessageId: `message-${nanoid()}`,
        assistantMessageId: `message-${nanoid()}`,
        prompt: input.prompt,
        promptSchemaVersion: AGENT_REQUEST_SCHEMA,
        promptTransport: "json",
        ...(input.publicPrompt ? { publicPrompt: input.publicPrompt } : {}),
        snapshot,
        ...(input.roomAssetId ? { roomAssetId: input.roomAssetId } : {}),
        referencedAssetIds: input.assetIds,
        selectedSkillIds: input.skillIds,
        ...(input.modelIds.length ? { requestedModelIds: input.modelIds } : {}),
        requestedImageSize: extractImageSizeFromPrompt(input.prompt) || undefined,
        ...(input.preferences ? { generationPreferences: input.preferences } : {}),
        assetIds: [],
        status: "planning",
        tasks: [],
        reviewed: false,
        timings: { requestAcceptedAt: now },
        createdAt: now,
        updatedAt: now,
    };
    const publicPrompt = input.publicPrompt || input.prompt;
    return createCreativeRunBundle(userId, {
        run,
        conversationId: input.conversationId,
        prompt: publicPrompt,
        title: publicPrompt.slice(0, 48),
        assetIds: input.assetIds,
        acknowledgement: agentRequirementAcknowledgement(publicPrompt, input.surface, input.assetIds.length > 0 || (input.surface === "canvas" && selectedCanvasNodeIds(snapshot).length > 0)),
        ttlMs: TTL,
    });
}

async function resolveCanvasRunSnapshot(userId: string, projectId: string, requestSnapshot: unknown) {
    const project = await getCanvasProject(projectId.trim(), userId);
    if (!project) throw new CreativeRuntimeInputError("画布项目不存在", 404);
    const requestBytes = requestSnapshot === undefined ? 0 : new TextEncoder().encode(JSON.stringify(requestSnapshot)).length;
    if (requestBytes <= MAX_SNAPSHOT_BYTES) return normalizeAgentRunCanvasSnapshot(requestSnapshot, projectId);
    const transient = record(requestSnapshot);
    const snapshot = normalizeAgentRunCanvasSnapshot(
        {
            ...project,
            ...(Array.isArray(transient.selectedNodeIds) ? { selectedNodeIds: transient.selectedNodeIds } : {}),
            ...(typeof transient.imageSize === "string" && transient.imageSize.trim() ? { imageSize: transient.imageSize.trim() } : {}),
        },
        project.id,
    );
    if (new TextEncoder().encode(JSON.stringify(snapshot)).length > MAX_SNAPSHOT_BYTES) throw new CreativeRuntimeInputError("当前项目快照过大", 413);
    return snapshot;
}

async function resolveDramaRunSnapshot(userId: string, projectId: string, requestSnapshot: unknown) {
    const project = await getDramaProject(projectId.trim(), userId);
    if (!project) throw new CreativeRuntimeInputError("短剧项目不存在", 404);
    const transient = record(requestSnapshot);
    const activeEpisode = project.episodes.find((episode) => episode.id === project.activeEpisodeId) || project.episodes[0];
    const suppliedEpisode = record(transient.episode);
    const episode = activeEpisode && suppliedEpisode.id === activeEpisode.id ? suppliedEpisode : activeEpisode;
    return {
        ...project,
        ...(typeof transient.currentStage === "string" && transient.currentStage.trim() ? { currentStage: transient.currentStage.trim() } : {}),
        ...(typeof transient.selectedShotId === "string" && transient.selectedShotId.trim() ? { selectedShotId: transient.selectedShotId.trim() } : {}),
        ...(Array.isArray(transient.currentTurnReferences) ? { currentTurnReferences: transient.currentTurnReferences } : {}),
        project: {
            id: project.id,
            title: project.title,
            summary: project.summary,
            style: project.style,
            ratio: project.ratio,
            status: project.status,
            activeEpisodeId: project.activeEpisodeId,
            defaultVideoMode: project.defaultVideoMode,
        },
        ...(episode ? { episode } : {}),
    };
}

async function assertVideoFrameAssets(userId: string, input: CreativeRunRequest) {
    const frameIds = videoFrameAssetIds(input.preferences?.video);
    if (!frameIds.length) return;
    const assets = await getCreativeAssetsByIds(frameIds, userId);
    const byId = new Map(assets.map((asset) => [asset.id, asset]));
    for (const id of frameIds) {
        const asset = byId.get(id);
        if (!asset || asset.userId !== userId || asset.status !== "ready") throw new CreativeRuntimeInputError("视频首尾帧图片不存在或已失效");
        if (asset.type !== "image") throw new CreativeRuntimeInputError("视频首尾帧只能使用图片素材");
    }
}

export const getAgentRun = (id: string) => getStoredGenerationTask<AgentRun>("agent", id);
export const listAgentRuns = (options: { userId: string; conversationId?: string; projectId?: string; surface?: CreativeSurface; statuses?: AgentRunStatus[]; limit?: number }) => queryStoredGenerationTasks<AgentRun>("agent", options);

export async function selectCurrentSceneBaseline(conversationId: string, explicitResultId?: string, userId?: string): Promise<CreativeAsset | null> {
    if (!conversationId.trim() || !userId?.trim()) return null;
    if (explicitResultId) {
        const selected = (await getCreativeAssetsByIds([explicitResultId], userId)).find((asset) => asset.id === explicitResultId);
        if (!selected?.sourceRunId || selected.userId !== userId || selected.conversationId !== conversationId || selected.type !== "image" || selected.status !== "ready") return null;
        const parentRun = await getAgentRun(selected.sourceRunId);
        if (!parentRun || parentRun.userId !== userId || parentRun.conversationId !== conversationId || parentRun.surface !== "chat" || parentRun.status !== "completed") return null;
        if (!parentRun.assetIds.includes(selected.id) || selected.metadata.provenance === "ai_enhanced") return publishedEnhancementBaseline(selected, parentRun);
        const baselineRun = ecommerceBaselineRun(parentRun, selected);
        if (!baselineRun) return null;
        if (baselineRun.ecommerceSnapshot) return validBaselineQuality(baselineRun, true) && (await hasEcommerceResultLineage(selected, baselineRun)) ? baselineWithEvidence(selected, baselineRun) : null;
        return (await savedNativeResult(selected, parentRun)) ? baselineWithEvidence(selected, parentRun, selected.id) : null;
    }

    const runs = (await listAgentRuns({ userId, conversationId, surface: "chat", statuses: ["completed"], limit: 100 }))
        .filter((run) => run.status === "completed" && run.userId === userId && run.conversationId === conversationId)
        .sort((left, right) => right.createdAt - left.createdAt || right.id.localeCompare(left.id));
    const ids = [...new Set(runs.flatMap((run) => [...run.assetIds].reverse()))];
    if (!ids.length) return null;
    const byId = new Map((await getCreativeAssetsByIds(ids, userId)).map((asset) => [asset.id, asset]));
    for (const run of runs) {
        for (const id of [...run.assetIds].reverse()) {
            const asset = byId.get(id);
            const baselineRun = asset && ecommerceBaselineRun(run, asset);
            // A completed text-to-image brief starts its own lineage, not the previous product's.
            if (
                asset &&
                !run.ecommerceSnapshot &&
                !run.ecommerceGenerations &&
                run.selectedSkillIds?.includes("ecommerce-image") &&
                !run.referencedAssetIds.length &&
                asset.sourceRunId === run.id &&
                asset.userId === userId &&
                asset.conversationId === conversationId &&
                asset.type === "image" &&
                asset.status === "ready"
            )
                return (await savedNativeResult(asset, run)) ? baselineWithEvidence(asset, run, asset.id) : null;
            if (
                baselineRun &&
                validBaselineQuality(baselineRun) &&
                asset?.sourceRunId === run.id &&
                asset.userId === userId &&
                asset.conversationId === conversationId &&
                asset.type === "image" &&
                asset.status === "ready" &&
                (await hasEcommerceResultLineage(asset, baselineRun))
            )
                return baselineWithEvidence(asset, baselineRun);
        }
    }
    return null;
}

function ecommerceBaselineRun(run: AgentRun, asset: CreativeAsset): AgentRun | undefined {
    if (!run.ecommerceGenerations) return run;
    const task = run.tasks.find((task) => task.assetIds?.includes(asset.id) || (asset.sourceTaskId && task.taskIds?.includes(asset.sourceTaskId)));
    return task ? ecommerceRunForTask(run, task.id) : undefined;
}

function validBaselineQuality(run: AgentRun, explicit = false) {
    if (run.ecommerceSnapshot?.qualityPolicy) return run.ecommerceSnapshot.mode === "active" && Boolean(run.ecommerceSnapshot.plan) && run.ecommerceSnapshot.technicalCheck?.status === "passed";
    const quality = run.ecommerceSnapshot?.qualityCheck;
    return Boolean(quality && quality.hardFailures.length === 0 && ((quality.status === "passed" && quality.publicStatus === "passed") || (explicit && quality.status === "needs_adjustment" && quality.publicStatus === "needs_adjustment")));
}

function baselineWithEvidence(asset: CreativeAsset, run: AgentRun, ordinarySceneRootAssetId?: string): CreativeAsset {
    return {
        ...asset,
        metadata: {
            ...asset.metadata,
            ecommerceContinuity: {
                ...record(asset.metadata.ecommerceContinuity),
                productAnchorId: run.ecommerceSnapshot?.plan?.source.productAnchorId || null,
                sceneRootAssetId: run.ecommerceSnapshot?.continuity?.sceneRootAssetId || ordinarySceneRootAssetId || null,
                ...(run.ecommerceSnapshot?.qualityCheck ? { parentQualityCheck: structuredClone(run.ecommerceSnapshot.qualityCheck) } : {}),
            },
        },
    };
}

async function savedNativeResult(asset: CreativeAsset, run: AgentRun, sourceTask?: ImageTask | null) {
    if (!asset.sourceTaskId || !run.assetIds.includes(asset.id)) return null;
    const task = sourceTask === undefined ? await getStoredGenerationTask<ImageTask>("image", asset.sourceTaskId) : sourceTask;
    if (!task || task.id !== asset.sourceTaskId || task.userId !== run.userId || task.conversationId !== run.conversationId || task.runId !== run.id || task.status !== "success") return null;
    const result = (task.result?.results?.length ? task.result.results : task.result ? [task.result] : []).find((candidate) => candidate.resultId === asset.metadata.resultId);
    const source = result?.enhancementSource || result?.nativeSource;
    if (!result || !source) return null;
    const delivery = result.enhancementSource ? undefined : imageTaskEnhancementDelivery(task, result);
    if (!result.enhancementSource && (task.enhancementDelivery || result.productEnhancementEvidence || asset.metadata.provenance === "protected_baseline") && !delivery) return null;
    const baseline = delivery?.baseline || source;
    return result.resultId &&
        result.resultId === asset.metadata.resultId &&
        (source.provenance === "provider_native" || source.provenance === "generation_final") &&
        /^[a-f0-9]{64}$/.test(source.sha256) &&
        [source.width, source.height, source.byteLength].every((value) => Number.isSafeInteger(value) && value > 0) &&
        enhancementNativeIdentityMatches(task, result, source, delivery) &&
        baseline.url === (result.serverUrl || result.dataUrl) &&
        baseline.url === asset.serverUrl &&
        baseline.width === result.width &&
        baseline.width === asset.width &&
        baseline.height === result.height &&
        baseline.height === asset.height &&
        baseline.byteLength === result.bytes &&
        baseline.byteLength === asset.bytes &&
        (!asset.metadata.nativeSource || isDeepStrictEqual(asset.metadata.nativeSource, result.nativeSource))
        ? { result, source, delivery, task }
        : null;
}

async function publishedEnhancementBaseline(asset: CreativeAsset, run: AgentRun): Promise<CreativeAsset | null> {
    if (!asset.sourceTaskId || !asset.parentAssetId) return null;
    const job = await getEnhancementJob(asset.sourceTaskId, run.userId);
    const delivered = job?.publication?.delivered;
    if (
        !job ||
        job.id !== asset.sourceTaskId ||
        job.userId !== run.userId ||
        job.status !== "succeeded" ||
        job.decision.status !== "queued" ||
        !delivered ||
        job.publication?.assetId !== asset.id ||
        asset.ordinal !== 0 ||
        asset.serverUrl !== delivered.url ||
        asset.width !== delivered.width ||
        asset.height !== delivered.height ||
        asset.bytes !== delivered.byteLength ||
        asset.metadata.provenance !== "ai_enhanced" ||
        asset.metadata.enhancementId !== job.id ||
        asset.metadata.parentResultId !== job.resultId ||
        asset.metadata.sha256 !== delivered.sha256 ||
        !/^[a-f0-9]{64}$/.test(delivered.sha256) ||
        !isDeepStrictEqual(asset.metadata.parentAssetIds, [asset.parentAssetId])
    )
        return null;
    const parent = (await getCreativeAssetsByIds([asset.parentAssetId], run.userId)).find((candidate) => candidate.id === asset.parentAssetId);
    if (!parent || parent.userId !== run.userId || parent.conversationId !== run.conversationId || parent.sourceRunId !== run.id || parent.sourceTaskId !== job.imageTaskId || parent.type !== "image" || parent.status !== "ready") return null;
    const original = await savedNativeResult(parent, run);
    if (
        !original ||
        original.result.resultId !== job.resultId ||
        original.result.enhancementId !== job.id ||
        !isDeepStrictEqual(original.source, job.decision.source) ||
        !isDeepStrictEqual(original.delivery, job.decision.delivery) ||
        asset.metadata.nativeSha256 !== original.source.sha256
    )
        return null;
    const delivery = original.delivery;
    if (delivery?.contract.scope === "product_background") {
        const proof = job.publication!.protection;
        const contract = delivery.contract;
        const sourceSize = { width: delivery.baseline.width, height: delivery.baseline.height };
        const ai = job.publication!.ai;
        if (
            !proof ||
            !isDeepStrictEqual(asset.metadata.protection, proof) ||
            asset.metadata.deliveryVersion !== contract.version ||
            asset.metadata.scope !== contract.scope ||
            proof.version !== contract.protection.version ||
            proof.version !== "product-enhancement.v2" ||
            proof.normalization !== contract.protection.normalization ||
            proof.productAnchorId !== contract.protection.product.productAnchorId ||
            proof.sourceAssetId !== contract.protection.product.sourceAssetId ||
            proof.sourceSha256 !== delivery.baseline.sha256 ||
            proof.maskSha256 !== contract.protection.maskSha256 ||
            proof.aiSha256 !== ai.sha256 ||
            proof.compositeSha256 !== delivered.sha256 ||
            !isDeepStrictEqual(proof.sourceSize, sourceSize) ||
            !isDeepStrictEqual(proof.aiSize, { width: ai.width, height: ai.height }) ||
            proof.protectedChangedPixels !== 0 ||
            ![proof.protectedPixels, proof.allowedPixels].every((value) => Number.isSafeInteger(value) && value > 0) ||
            proof.protectedPixels + proof.allowedPixels !== sourceSize.width * sourceSize.height ||
            delivered.format !== "png" ||
            !isDeepStrictEqual({ width: delivered.width, height: delivered.height }, sourceSize)
        )
            return null;
    }
    if (delivery?.contract.scope === "local_edit") {
        const proof = job.publication!.protection;
        const contract = delivery.contract;
        const scene = contract.protection.scene;
        const sourceSize = { width: delivery.baseline.width, height: delivery.baseline.height };
        const ai = job.publication!.ai;
        if (
            !proof ||
            proof.version !== "scene-enhancement.v1" ||
            proof.normalization !== contract.protection.normalization ||
            !isDeepStrictEqual(asset.metadata.protection, proof) ||
            asset.metadata.deliveryVersion !== contract.version ||
            asset.metadata.scope !== contract.scope ||
            proof.sourceAssetId !== scene.sourceAssetId ||
            proof.sourceSha256 !== delivery.baseline.sha256 ||
            proof.maskSha256 !== scene.maskDigest ||
            proof.aiSha256 !== ai.sha256 ||
            proof.compositeSha256 !== delivered.sha256 ||
            !/^[a-f0-9]{64}$/.test(ai.sha256) ||
            !isDeepStrictEqual(proof.sourceSize, sourceSize) ||
            !isDeepStrictEqual(proof.aiSize, { width: ai.width, height: ai.height }) ||
            !isDeepStrictEqual(proof.mapping, { context: { x: 0, y: 0, ...sourceSize }, targetRegion: scene.targetRegion }) ||
            proof.protectedChangedPixels !== 0 ||
            ![proof.protectedPixels, proof.allowedPixels].every((value) => Number.isSafeInteger(value) && value > 0) ||
            proof.allowedPixels !== (scene.coverage?.allowedPixels ?? scene.targetRegion.width * scene.targetRegion.height) ||
            proof.protectedPixels + proof.allowedPixels !== sourceSize.width * sourceSize.height ||
            delivered.format !== "png" ||
            ai.format !== "png" ||
            !isDeepStrictEqual({ width: delivered.width, height: delivered.height }, sourceSize) ||
            !isDeepStrictEqual(job.decision.target, sourceSize) ||
            ai.width !== sourceSize.width * job.decision.connection.model.nativeScale ||
            ai.height !== sourceSize.height * job.decision.connection.model.nativeScale
        )
            return null;
    }
    const baselineRun = ecommerceBaselineRun(run, parent);
    if (!baselineRun) return null;
    if (baselineRun.ecommerceSnapshot) return validBaselineQuality(baselineRun, true) && (await hasEcommerceResultLineage(parent, baselineRun, original.task)) ? baselineWithEvidence(asset, baselineRun) : null;
    return baselineWithEvidence(asset, run, parent.id);
}

async function hasEcommerceResultLineage(asset: CreativeAsset, run: AgentRun, sourceTask?: ImageTask | null): Promise<boolean> {
    const task = sourceTask === undefined && asset.sourceTaskId ? await getStoredGenerationTask<ImageTask>("image", asset.sourceTaskId) : sourceTask;
    const result = (task?.result?.results?.length ? task.result.results : task?.result ? [task.result] : []).find((candidate) => candidate.resultId === asset.metadata.resultId);
    if ((task?.enhancementDelivery || result?.productEnhancementEvidence || asset.metadata.provenance === "protected_baseline") && !(await savedNativeResult(asset, run, task || null))) return false;
    const continuity = record(asset.metadata.ecommerceContinuity);
    const recordedAnchorId = typeof continuity.productAnchorId === "string" ? continuity.productAnchorId : undefined;
    const previousAnchorId = run.ecommerceSnapshot?.plan?.source.productAnchorId;
    const sceneRootAssetId = run.ecommerceSnapshot?.continuity?.sceneRootAssetId;
    const rootId = previousAnchorId || recordedAnchorId || sceneRootAssetId;
    if (!rootId || asset.parentAssetId !== rootId) return false;
    if (
        !previousAnchorId &&
        !recordedAnchorId &&
        (run.ecommerceSnapshot?.plan?.operation !== "scene_edit" ||
            continuity.sceneRootAssetId !== sceneRootAssetId ||
            continuity.branchId !== run.ecommerceSnapshot?.continuity?.branchId ||
            continuity.parentResultId !== run.ecommerceSnapshot?.continuity?.parentResultId)
    )
        return false;
    const requiredIds = [...new Set([rootId, run.ecommerceSnapshot?.plan?.source.currentSceneBaselineId, run.ecommerceSnapshot?.continuity?.parentResultId].filter((id): id is string => Boolean(id)))];
    const sources = await getCreativeAssetsByIds(requiredIds, run.userId);
    return requiredIds.every((id) => sources.some((source) => source.id === id && source.userId === run.userId && source.conversationId === run.conversationId && source.type === "image" && source.status === "ready"));
}

export async function createEditBranch(parentResultId: string, run: AgentRun, expectedExecutionId?: string) {
    const parentId = parentResultId.trim();
    if (!parentId) throw new CreativeRuntimeInputError("父结果 ID 无效");
    const parent = await selectCurrentSceneBaseline(run.conversationId, parentId, run.userId);
    if (!parent) throw new CreativeRuntimeInputError("父结果不存在或不可用于继续编辑");
    const evidence = record(parent.metadata.ecommerceContinuity);
    const continuity = {
        parentResultId: parentId,
        branchId: `ecommerce-${run.id}`,
        sceneRootAssetId: typeof evidence.sceneRootAssetId === "string" ? evidence.sceneRootAssetId : null,
        ...(evidence.parentQualityCheck ? { parentQualityCheck: structuredClone(evidence.parentQualityCheck) as NonNullable<EcommerceGenerationSnapshotRecord["qualityCheck"]> } : {}),
    };
    const updated = await mutateCreativeRun<AgentRun>(
        run.id,
        TTL,
        (current) => {
            if (current.userId !== run.userId || current.conversationId !== run.conversationId) return null;
            const ecommerceSnapshot: EcommerceGenerationSnapshotRecord = {
                ...(current.ecommerceSnapshot || {
                    version: ECOMMERCE_GENERATION_SNAPSHOT_VERSION,
                    mode: "active",
                    input: { userRequest: current.prompt, assetIds: [...current.referencedAssetIds], conversationId: current.conversationId, surface: current.surface },
                    createdAt: Date.now(),
                    runId: current.id,
                    userId: current.userId,
                }),
                continuity,
            };
            return { run: { ...current, ecommerceSnapshot } };
        },
        ["running"],
        expectedExecutionId,
    );
    return updated?.ecommerceSnapshot?.continuity || null;
}
export async function getAgentRunByClientRequestId(userId: string, clientRequestId: string) {
    return getCreativeRunByClientRequestId<AgentRun>(userId, clientRequestId);
}

export async function setAgentRunStatus(run: AgentRun, status: AgentRunStatus) {
    return mutateCreativeRun<AgentRun>(
        run.id,
        TTL,
        (current) => {
            if (current.userId !== run.userId || current.status !== run.status) return null;
            const tasks = status === "cancelled" ? cancelActiveTasks(current.tasks) : current.tasks;
            const ops = status === "cancelled" && current.surface === "canvas" ? cancelledRunCanvasOps(current.id, tasks) : [];
            const next = { ...current, status, tasks, executionId: undefined, ...(status === "cancelled" ? { cancellation: undefined } : {}) };
            applyAgentRunStatusTimings(current, next);
            return {
                run: next,
                requestLog: next,
                event: { type: `run.${status}`, ...(ops.length ? { data: { ops } } : {}) },
                assistant: terminalAssistant(status),
            };
        },
        [run.status],
    );
}

function cancelActiveTasks(tasks: AgentRunTask[]) {
    return tasks.map((task): AgentRunTask =>
        task.status === "ready" || task.status === "running" || task.status === "needs_review"
            ? {
                  ...task,
                  status: "cancelled",
                  error: "任务已取消",
                  childTasks: task.childTasks?.map((child) => (child.status === "pending" || child.status === "needs_review" ? { ...child, status: "cancelled" as const, error: "任务已取消" } : child)),
              }
            : task,
    );
}

function record(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export async function updateAgentRunById(
    id: string,
    patch: Partial<
        Pick<
            AgentRun,
            | "status"
            | "executionId"
            | "planningRequestId"
            | "tasks"
            | "foundation"
            | "projectHandoff"
            | "projectHandoffEmitted"
            | "review"
            | "reviewed"
            | "reviewStatus"
            | "reviewAttempts"
            | "plannerContext"
            | "promptSchemaVersion"
            | "promptTransport"
            | "contextDigest"
            | "plannerStreamMode"
            | "plannerStreamFallbackReason"
            | "plannerAudit"
            | "ecommerceSnapshot"
            | "ecommerceGenerations"
            | "cancellation"
            | "failure"
            | "failureStage"
            | "candidateFailures"
            | "assetIds"
            | "timings"
        >
    >,
    event?: { type: string; data?: unknown },
    allowedStatuses?: AgentRunStatus[],
    expectedExecutionId?: string,
    expectedTasks?: AgentRunTask[],
    expectedReview?: { attempts: number; reviewed: boolean; contextDigest?: string; currentContextDigest?: string; sources?: ReviewFrozenMedia[]; claim?: { workerId: string; executionId: string } },
) {
    return mutateCreativeRun<AgentRun>(
        id,
        TTL,
        (current, context) => {
            if (expectedTasks && !isDeepStrictEqual(current.tasks, expectedTasks)) return null;
            if (expectedReview && ((current.reviewAttempts || 0) !== expectedReview.attempts || Boolean(current.reviewed) !== expectedReview.reviewed)) return null;
            if (expectedReview?.contextDigest && current.ecommerceSnapshot?.visualReview?.contextDigest !== expectedReview.contextDigest) return null;
            if (
                expectedReview?.currentContextDigest &&
                expectedReview.claim &&
                reviewContextDigest(
                    current,
                    context.persistedChildren.filter((child) => child.type === "image").map((child) => child.payload as ImageTask),
                ) !== expectedReview.currentContextDigest
            )
                return null;
            const next = { ...current, ...patch, status: patch.status || current.status };
            applyAgentRunStatusTimings(current, next);
            if (patch.ecommerceSnapshot && next.ecommerceGenerations) {
                const snapshot = patch.ecommerceSnapshot;
                next.ecommerceGenerations = next.ecommerceGenerations.map((generation) => (generation.snapshot.modelRoles?.generation === snapshot.modelRoles?.generation ? { ...generation, snapshot } : generation));
            }
            return {
                run: next,
                requestLog: next,
                event,
                assistant: assistantUpdate(next, event),
                ...(patch.status === "completed" && next.reviewStatus === "review_pending" && !next.reviewed ? { schedule: { executionPhase: "review_pending" as const, nextPollAt: Date.now(), lastUpstreamStatus: "review_pending" } } : {}),
            };
        },
        allowedStatuses,
        expectedExecutionId,
        expectedReview?.claim ? { reviewClaim: expectedReview.claim, ...(expectedReview.sources ? { reviewSources: expectedReview.sources } : {}) } : undefined,
    );
}

function applyAgentRunStatusTimings(current: AgentRun, next: AgentRun) {
    if (next.status === current.status) return;
    if ((next.status === "planning" || next.status === "running") && (current.status === "completed" || current.status === "failed" || current.status === "cancelled")) {
        if (next.timings) next.timings = { ...next.timings, runCompletedAt: undefined };
        return;
    }
    if (next.status === "completed" || next.status === "failed" || next.status === "cancelled") next.timings = { ...(next.timings || { requestAcceptedAt: current.createdAt }), runCompletedAt: next.timings?.runCompletedAt ?? Date.now() };
}

export async function updateAgentRunTaskById(id: string, taskId: string, patch: Partial<AgentRunTask>, eventType: string, expectedExecutionId: string, observed?: AgentImageProcessingObservation) {
    if (observed) {
        if (!observed.fact || observed.runId !== id || observed.taskId !== taskId || observed.fact.eventType !== eventType) return null;
        const updated = await commitAgentImageProcessingFact(
            id,
            { observation: observed, executionId: expectedExecutionId, ttlMs: TTL, mutate: (current) => agentTaskMutation(current, taskId, patch, eventType)?.run || null },
            projectAgentImageProcessingFact,
        );
        return updated ? reconcileAgentRunImageProcessingFacts(updated) : null;
    }
    return mutateCreativeRun<AgentRun>(id, TTL, (current) => agentTaskMutation(current, taskId, patch, eventType), ["running"], expectedExecutionId);
}

export function reconcileAgentRunImageProcessingFacts(run: AgentRun) {
    return repairAgentImageProcessingFacts(run, projectAgentImageProcessingFact);
}

function projectAgentImageProcessingFact(run: AgentRun, observed: AgentImageProcessingObservation & { fact: AgentImageProcessingFact }) {
    const taskIndex = run.tasks.findIndex((task) => task.id === observed.taskId);
    const event = agentTaskEvent(run, taskIndex, run.tasks[taskIndex], observed.fact.eventType, observed.imageId);
    const metadata = { assetIds: run.assetIds, taskIds: Array.from(new Set(run.tasks.flatMap((task) => task.taskIds || (task.taskId ? [task.taskId] : [])))) };
    const assistant = run.status === "completed" ? { status: "completed" as const, metadata } : assistantUpdate(run, event) || { status: "running" as const, metadata };
    return { run, event, assistant };
}

function agentTaskMutation(current: AgentRun, taskId: string, patch: Partial<AgentRunTask>, eventType: string): RunMutation<AgentRun> | null {
    const now = Date.now();
    const tasks = current.tasks.map((task) => (task.id === taskId ? mergeAgentTaskPatch(task, patch) : task));
    const taskIndex = tasks.findIndex((item) => item.id === taskId);
    const task = tasks[taskIndex];
    if (!task) return null;
    const assetIds = Array.from(new Set([...current.assetIds, ...(task.assetIds || [])]));
    const completed = tasks.filter((item) => item.status === "completed");
    const timings: AgentRunTimings = {
        ...(current.timings || { requestAcceptedAt: current.createdAt }),
        ...(eventType === "task.created" && current.timings?.firstTaskSubmittedAt === undefined ? { firstTaskSubmittedAt: now } : {}),
        ...((eventType === "task.completed" || eventType === "task.child.completed") && current.timings?.firstResultReadyAt === undefined ? { firstResultReadyAt: now } : {}),
        ...(eventType === "task.completed" && completed.length === tasks.length && current.timings?.allResultsReadyAt === undefined ? { allResultsReadyAt: now } : {}),
    };
    const run = { ...current, tasks, assetIds, timings };
    return { run, requestLog: run, event: agentTaskEvent(run, taskIndex, task, eventType, patch.childTasks?.[0]?.id) };
}

function agentTaskEvent(run: AgentRun, taskIndex: number, task: AgentRunTask, eventType: string, childId?: string) {
    const output = run.surface === "canvas" ? taskCanvasEventOps(run.id, taskIndex, task, eventType, childId) : null;
    const completedChildren = task.childTasks?.filter((child) => child.status === "completed").length || 0;
    const failedChildren = task.childTasks?.filter((child) => child.status === "failed").length || 0;
    const totalChildren = Math.max(resolveAgentTaskCountForEvent(task), task.childTasks?.length || 0);
    return {
        type: eventType,
        data: {
            taskId: task.id,
            taskNodeId: `task-${run.id}-${taskIndex}`,
            outputNodeIds: output?.nodeIds,
            ops: output?.ops,
            assetIds: task.assetIds,
            title: task.title,
            type: task.type,
            status: task.status,
            attempts: task.attempts,
            error: task.error,
            completedCount: completedChildren,
            failedCount: failedChildren,
            totalCount: totalChildren,
            message: eventType === "task.completed" ? agentTaskCompletionMessage(task, run.surface) : undefined,
        },
    };
}

function resolveAgentTaskCountForEvent(task: AgentRunTask) {
    const count = Number(task.count);
    return Number.isSafeInteger(count) && count > 0 ? Math.floor(count) : 1;
}

function mergeAgentTaskPatch(task: AgentRunTask, patch: Partial<AgentRunTask>): AgentRunTask {
    const childTasks = patch.childTasks ? mergeChildTasks(task.childTasks || [], patch.childTasks) : task.childTasks;
    return {
        ...task,
        ...patch,
        ...(childTasks ? { childTasks } : {}),
        ...(patch.taskIds ? { taskIds: Array.from(new Set([...(task.taskIds || []), ...patch.taskIds])) } : {}),
        ...(patch.assetIds ? { assetIds: Array.from(new Set([...(task.assetIds || []), ...patch.assetIds])) } : {}),
    };
}

function mergeChildTasks(current: AgentRunChildTask[], incoming: AgentRunChildTask[]) {
    const merged = new Map(current.map((child) => [child.id, child]));
    for (const child of incoming) {
        const existing = merged.get(child.id);
        if (!existing || existing.status === "pending" || child.status !== "pending") merged.set(child.id, child);
    }
    return Array.from(merged.values());
}

function assistantUpdate(run: AgentRun, event?: { type: string; data?: unknown }) {
    const data = event?.data && typeof event.data === "object" ? (event.data as Record<string, unknown>) : {};
    if (event?.type.startsWith("run.review.")) return undefined;
    if (run.status === "completed" && event?.type === "ecommerce.quality") return undefined;
    if (event?.type === "run.paused") {
        const reviewText = run.tasks.find((task) => task.status === "needs_review" && task.error?.trim())?.error?.trim();
        if (reviewText) return { status: "running" as const, content: toSafeGenerationErrorMessage(reviewText, "任务已暂停等待复核") };
    }
    if (event?.type === "task.needs_review") {
        const reviewText = (typeof data.error === "string" ? data.error : run.tasks.find((task) => task.status === "needs_review")?.error)?.trim();
        if (reviewText) return { status: "running" as const, content: reviewText };
    }
    if (run.status === "running" && event?.type === "ecommerce.progress" && typeof data.text === "string") return { status: "running" as const, content: data.text };
    if (event?.type === "run.retry.requested") return { status: "running" as const, content: "正在重新分析并执行这次请求…" };
    if (run.status === "running" && event?.type === "task.retry.requested") return { status: "running" as const, content: "正在重新生成失败任务…" };
    if (run.status === "completed") {
        return {
            status: "completed" as const,
            content: typeof data.reply === "string" && data.reply.trim() ? data.reply.trim() : "创作任务已完成。",
            metadata: {
                assetIds: run.assetIds,
                taskIds: Array.from(new Set(run.tasks.flatMap((task) => task.taskIds || (task.taskId ? [task.taskId] : [])))),
                projectHandoff: data.projectHandoff,
            },
        };
    }
    if (run.status === "failed") return { status: "failed" as const, content: typeof data.message === "string" ? data.message : "Agent 执行失败" };
    if (run.status === "cancelled") return { status: "cancelled" as const, content: "Agent 任务已取消。" };
    return undefined;
}

function terminalAssistant(status: AgentRunStatus) {
    if (status === "cancelled") return { status: "cancelled" as const, content: "Agent 任务已取消。" };
    return undefined;
}
