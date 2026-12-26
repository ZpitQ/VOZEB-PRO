import { isIndependentEcommerceCreation, strictMaskIntent } from "@/lib/ecommerce-tools";
import { resolveImageStrategy } from "@/lib/ecommerce-image-family";
import { CREATIVE_IMAGE_REFERENCE_LIMIT } from "@/lib/creative-upload";
import { getAuthSettings } from "@/lib/auth/store";
import { nanoid } from "nanoid";
import { randomUUID } from "node:crypto";
import { resolveLogicalModelCandidates } from "@/lib/server/logical-model-router";
import { systemAiIdempotencyKey } from "@/lib/server/system-ai-billing";
import { createEditBranch, getAgentRun, selectCurrentSceneBaseline, updateAgentRunById, type AgentRun } from "@/lib/server/agent-run-store";
import { agentPlannerSystemPrompt, agentPlanReply, buildAgentPlannerInput, conversationFallbackReply, prioritizeAgentPlannerModels, taskPlanSummary } from "@/lib/server/agent-run-surface-policy";
import { getCreativeAssetsByIds, getCreativeConversationContext, listRecentCreativeMediaAssets } from "@/lib/server/creative-runtime-store";
import { toSafeGenerationErrorMessage } from "@/lib/server/generation-errors";
import { parseAgentPlanCall, type AgentFunctionCallResult } from "./agent-function-call";
import {
    agentModelOptions,
    agentPlanFallbackExample,
    agentPlanToolForMode,
    canContinue,
    directAgentPlan,
    directGenerationPreferences,
    directModelAllocations,
    executeTasks,
    normalizeTasks,
    refundFunctionCall,
    requestFunctionCall,
} from "./agent-run-execution";
import { GenerationSubmissionUncertainError } from "@/lib/server/generation-submission-error";
import { rankTextPlanningCandidates } from "@/lib/server/text-planning-runtime";
import { filterAgentPlannerModels } from "@/lib/server/agent-run-planning-profile";
import { buildAgentRunPlannerAudit } from "@/lib/server/agent-run-audit";
import { agentRequestDigest, buildAgentRequest, serializeAgentRequest } from "@/lib/server/agent-prompt-json";
import { orderCreativeAssetsByIds } from "@/lib/creative-asset-references";
import { withDirectAgentExecutionContext } from "./agent-run-direct-context";
import { buildEcommercePlanningInput, legacyPlanFallback, recordEcommerceGenerationSnapshot } from "./ecommerce-generation-snapshot";
import {
    createEcommerceSceneEditTask,
    ecommerceCanvasInputFromRequest,
    ecommerceGenerationEnabled,
    ecommerceRolloutStage,
    placesUploadedProductInNewScene,
    isEcommerceImageRequest,
    isEcommerceNoAttachmentContinuation,
    publicEcommerceProgress,
} from "./ecommerce-generation-service";
import { prepareEcommerceReferences, verifyPreparedEcommerceReferenceSource, type PreparedEcommerceReference } from "./ecommerce-reference-preparation";
import { prepareEcommerceFullImageTask, prepareEcommerceProtectionTask, prepareEcommerceSceneProtectionTask } from "./ecommerce-protection-preparation";
import { planEcommerceEdit, resolveLocalEditTarget, unsupportedEcommerceProductEditMessage } from "./ecommerce-edit-planner";
import { ECOMMERCE_EDIT_PLAN_V6_VERSION, ECOMMERCE_EDIT_PLAN_V7_VERSION, ecommerceImagePreferences, resolveEcommerceCanvasConstraint } from "./ecommerce-edit-plan";
import { classifyReferenceRoles, resolveDualBaseline, resolveSourcesFromEcommerceReferenceDecision, toLegacyEcommerceVisualAnalysis, type EcommerceSources } from "./ecommerce-reference-roles";
import { analyzeEcommerceReferences, EcommerceVisualAnalysisError, type EcommerceVisualAnalysis, type EcommerceVisualAnalysisV4 } from "./ecommerce-visual-analysis";
import { ecommerceReferenceReviewMessage, resolveEcommerceReferenceDecision } from "./ecommerce-reference-purpose";
import { compileEcommerceImageCandidates, compileEcommerceImageRequest, resolveEcommerceImageProviderProfile, type EcommerceCompiledImageRequest } from "./ecommerce-image-compiler";
import { resolveEcommerceRoleCandidates, routeEcommerceRole, type EcommerceRoleCandidate } from "./ecommerce-model-routing";
import { createEcommerceReferenceCheckpoint, referenceSourcesLoaded, REFERENCE_CHECKPOINT_REASONS, EcommerceReferenceSourceChangedError, EcommerceReferenceSourceReadError, type EcommerceReferenceCheckpoint } from "./ecommerce-reference-recovery";

const globalAgentExecutors = globalThis as typeof globalThis & { __vozebProAgentRunControllers?: Map<string, AbortController> };
const controllers = (globalAgentExecutors.__vozebProAgentRunControllers ??= new Map<string, AbortController>());

export function abortAgentRun(id: string) {
    controllers.get(id)?.abort();
}

export async function executeAgentRun(run: AgentRun, origin: string, cookie: string) {
    abortAgentRun(run.id);
    const controller = new AbortController();
    const executionId = nanoid();
    let acceptedPlan: { userId: string; model: string; channelId: string; upstreamModel: string; call: AgentFunctionCallResult } | undefined;
    let planningPersisted = false;
    const planningAttempts: import("./text-planning-runtime").PlanningAttempt[] = [];
    let failureStage: NonNullable<AgentRun["failureStage"]> = run.tasks.length ? "task_execution" : "planning";
    const candidateFailures: NonNullable<AgentRun["candidateFailures"]> = [];
    const refundAcceptedPlan = async () => {
        if (!acceptedPlan || planningPersisted) return;
        await refundFunctionCall(acceptedPlan.userId, acceptedPlan.model, acceptedPlan.call);
        acceptedPlan = undefined;
    };
    controllers.set(run.id, controller);
    try {
        const claimed = await updateAgentRunById(
            run.id,
            { status: "running", executionId, timings: { ...(run.timings || { requestAcceptedAt: run.createdAt }), ...(run.tasks.length || run.ecommerceSnapshot?.plan ? {} : { planningStartedAt: Date.now() }) } },
            { type: run.tasks.length || run.ecommerceSnapshot?.plan ? "run.resumed" : "run.planning" },
            ["planning", "running"],
        );
        if (!claimed) return;
        const frozenPlan = claimed.ecommerceSnapshot;
        if (frozenPlan?.processing?.waitingFor) return;
        // A materialized child task has a frozen execution. Do not re-plan or recompile an old selection without its original rules.
        const checkpointInput = frozenPlan?.referenceCheckpoint?.planningInput;
        const legacySelection = [
            checkpointInput && "selectedSkills" in checkpointInput && checkpointInput.selectedSkills,
            "selectedSkillIds" in claimed && claimed.selectedSkillIds,
            frozenPlan?.input && "selectedSkills" in frozenPlan.input && frozenPlan.input.selectedSkills,
            frozenPlan?.plan && "selectedSkills" in frozenPlan.plan && frozenPlan.plan.selectedSkills,
        ].some((value) => Array.isArray(value) && value.length > 0);
        const pendingAssembly = claimed.ecommerceGenerations?.some((generation) => !generation.task || !claimed.tasks.some((task) => task.id === generation.task!.id));
        const pendingMask = frozenPlan?.processing?.sceneSelection && claimed.tasks.every((task) => !task.sceneProtection);
        if (legacySelection && (!claimed.tasks.length || pendingAssembly || frozenPlan?.fallback || pendingMask)) {
            const failure = "旧版任务缺少可复用的执行依据，请人工核对后再处理";
            await updateAgentRunById(run.id, { status: "paused", executionId: undefined, failure }, { type: "task.needs_review", data: { error: failure } }, ["running"], executionId);
            return;
        }
        // Old name-gated checkpoints never reached image submission. Reuse the saved plan only on the original binding.
        if (
            frozenPlan?.fallback?.reason === "unsupported_image_provider_profile" &&
            frozenPlan.plan?.strategy === "full_image" &&
            frozenPlan.referenceCheckpoint &&
            claimed.tasks.length === 1 &&
            claimed.tasks[0].attempts === 0 &&
            !claimed.tasks[0].taskId &&
            !claimed.tasks[0].taskIds?.length &&
            !claimed.tasks[0].childTasks?.length &&
            !claimed.ecommerceGenerations
        ) {
            const settings = await getAuthSettings();
            const saved = frozenPlan.modelRouteSnapshots?.image_generation;
            const candidate = saved && routeEcommerceRole(settings, "image_generation", saved);
            if (!candidate) throw new Error("原任务的模型绑定已不可用，请恢复原绑定或另建任务。");
            // Unlike a replay, this checkpoint has never had a compiled execution.
            candidate.snapshot.imageStrategy ??= resolveImageStrategy(
                settings.logicalModels.find((model) => model.id === candidate.logicalModelId),
                candidate.upstreamModel,
                candidate.snapshot.apiFormat,
            );
            const result = compileEcommerceImageCandidates(frozenPlan.plan, [candidate]);
            if (!result || result.execution.state !== "ready") throw new Error("原渠道无法处理本次参考图，请检查图片模型配置。");
            const resumed = await updateAgentRunById(
                run.id,
                {
                    tasks: [],
                    reviewed: frozenPlan.qualityPolicy === "disabled",
                    ecommerceSnapshot: { ...frozenPlan, fallback: undefined, compilerVersion: result.execution.compilerVersion, modelRouteSnapshots: { ...frozenPlan.modelRouteSnapshots, image_generation: candidate.snapshot } },
                },
                undefined,
                ["running"],
                executionId,
                claimed.tasks,
            );
            if (resumed) await executeEcommerceFullImage(resumed, executionId, origin, cookie, settings);
            return;
        }
        if (pendingAssembly) {
            failureStage = "task_execution";
            await prepareEcommerceGenerations(claimed, executionId, origin, cookie, await getAuthSettings());
            return;
        }
        if (pendingMask) {
            failureStage = "task_execution";
            const task = await prepareEcommerceSceneProtectionTask(claimed, executionId, origin, cookie);
            if (!task) return;
            if (
                !(await updateAgentRunById(
                    claimed.id,
                    { tasks: [task], ecommerceSnapshot: { ...frozenPlan, fallback: undefined } },
                    { type: "ecommerce.progress", data: { stage: "generating_image", text: publicEcommerceProgress("generating_image") } },
                    ["running"],
                    executionId,
                    claimed.tasks,
                ))
            )
                return;
            const prepared = await getAgentRun(claimed.id);
            if (prepared) await executeEcommerceTasks(prepared, task, executionId, origin, cookie, await getAuthSettings());
            return;
        }
        if (!claimed.tasks.length && frozenPlan?.mode === "active" && frozenPlan.plan?.strategy === "full_image" && !frozenPlan.fallback) {
            await executeEcommerceFullImage(claimed, executionId, origin, cookie, await getAuthSettings());
            return;
        }
        if (!claimed.tasks.length && frozenPlan?.mode === "active" && frozenPlan.plan && !frozenPlan.fallback && (frozenPlan.plan.operation === "product_to_scene" || frozenPlan.plan.operation === "local_edit")) {
            failureStage = "task_execution";
            await executeEcommerceProtection(claimed, executionId, origin, cookie, await getAuthSettings());
            return;
        }
        if (claimed.tasks.length) {
            if (isUnresolvedEcommerceCheckpoint(claimed.ecommerceSnapshot?.fallback?.reason) && claimed.tasks.every((task) => !task.taskId && !task.taskIds?.length && !task.childTasks?.length && !task.sceneProtection)) {
                const reviewTask = claimed.tasks[0];
                await updateAgentRunById(
                    run.id,
                    { status: "paused", executionId: undefined, tasks: claimed.tasks.map((task) => ({ ...task, status: "needs_review" as const })) },
                    { type: "task.needs_review", data: { taskId: reviewTask.id, title: reviewTask.title, error: reviewTask.error } },
                    ["running"],
                    executionId,
                );
                return;
            }
            failureStage = "task_execution";
            const settings = await getAuthSettings();
            if (claimed.ecommerceSnapshot?.qualityPolicy && claimed.reviewed !== (claimed.ecommerceSnapshot.qualityPolicy === "disabled")) {
                if (!(await updateAgentRunById(run.id, { reviewed: claimed.ecommerceSnapshot.qualityPolicy === "disabled" }, undefined, ["running"], executionId, claimed.tasks))) return;
            }
            await executeTasks(run.id, origin, cookie, executionId, settings);
            return;
        }
        const directModelSelection = Boolean(claimed.requestedModelIds?.length && claimed.surface !== "chat");
        const frozenReference = claimed.ecommerceSnapshot?.referenceCheckpoint;
        const referenceContinuation = frozenReference?.version === "ecommerce-reference-checkpoint.v1" && ["consumed", "analyzing", "resolved"].includes(frozenReference.state) ? structuredClone(frozenReference) : undefined;
        const independentCreation = !referenceContinuation && claimed.surface === "chat" && !claimed.referencedAssetIds.length && claimed.generationPreferences?.mode === "image" && isIndependentEcommerceCreation(claimed.prompt);
        const usesMemoryCandidates = !independentCreation && !directModelSelection && claimed.surface === "chat" && claimed.referencedAssetIds.length === 0;
        const [settings, loadedExplicitAssets, loadedContext, memoryAssets] = await Promise.all([
            getAuthSettings(),
            referenceContinuation ? Promise.resolve(referenceContinuation.assets.map((item) => item.asset)) : getCreativeAssetsByIds(claimed.referencedAssetIds, claimed.userId),
            referenceContinuation || independentCreation || claimed.roomAssetId || claimed.clientRequestId.startsWith("series-")
                ? Promise.resolve({ summary: referenceContinuation?.planningInput.conversationContext.summary ?? "", summaryThroughSequence: 0, recentMessages: [] })
                : getCreativeConversationContext(claimed.conversationId, claimed.userId, claimed.id),
            usesMemoryCandidates && !referenceContinuation ? listRecentCreativeMediaAssets(claimed.conversationId, claimed.userId, 6) : Promise.resolve([]),
        ]);
        const explicitAssets = orderCreativeAssetsByIds(
            loadedExplicitAssets.filter((asset) => claimed.referencedAssetIds.includes(asset.id) && asset.userId === claimed.userId && asset.conversationId === claimed.conversationId && asset.status === "ready"),
            claimed.referencedAssetIds,
        );
        if (explicitAssets.length !== new Set(claimed.referencedAssetIds).size) throw new Error("参考素材不存在或不属于当前对话");
        if (claimed.roomAssetId) {
            const room = explicitAssets[1];
            if (room?.id !== claimed.roomAssetId || !(await selectCurrentSceneBaseline(claimed.conversationId, room.id, claimed.userId))) throw new Error("房间已失效，请重新选择");
            explicitAssets[1] = { ...room, title: "房间场景", metadata: {} };
        }
        const allModels = agentModelOptions(settings);
        const plannerModels = prioritizeAgentPlannerModels(filterAgentPlannerModels(allModels, claimed), claimed, settings);
        const requestedModelOptions = claimed.generationPreferences?.mode ? plannerModels : allModels;
        const requestedModels = (claimed.requestedModelIds || []).map((id) => requestedModelOptions.find((item) => item.id === id && item.capability !== "text")).filter((item): item is ReturnType<typeof agentModelOptions>[number] => Boolean(item));
        if (requestedModels.length !== (claimed.requestedModelIds || []).length) throw new Error("部分所选模型当前不可用，请重新选择");
        const requestedModelCapabilities = requestedModels.map((model) => model.capability);
        const hasExplicitImageReference = explicitAssets.some((asset) => asset.type === "image");
        const ecommerceImageRequest = isEcommerceImageRequest(claimed, requestedModelCapabilities, hasExplicitImageReference);
        const availableModels = claimed.surface === "chat" && requestedModels.length ? requestedModels : plannerModels;
        if (!(await canContinue(run.id, executionId))) return;
        // Uploaded references carry the sentinel sourceRunId "upload"; only
        // assets linked to a real Agent Run are historical generated results.
        const isHistoricalGeneratedAsset = (asset: { type?: string; sourceRunId?: string }) => asset.type === "image" && Boolean(asset.sourceRunId && asset.sourceRunId !== "upload");
        const explicitHistory = explicitAssets.filter(isHistoricalGeneratedAsset);
        const ecommerceOrchestrationEnabled = settings.ecommerceGenerationEnabled === true;
        const ecommerceRollout = ecommerceRolloutStage(process.env.ECOMMERCE_GENERATION_ROLLOUT, claimed.userId);
        const newProduct = !referenceContinuation && claimed.surface === "chat" && ecommerceImageRequest && explicitAssets.length === 1 && hasExplicitImageReference && !explicitHistory.length && placesUploadedProductInNewScene(claimed.prompt);
        const conversationContext = newProduct ? { summary: "", summaryThroughSequence: 0, recentMessages: [] } : loadedContext;
        const explicitBindings = buildEcommercePlanningInput(claimed, explicitAssets, conversationContext).explicitReferenceBindings || [];
        const explicitTarget = explicitBindings.find((binding) => binding.purposes.includes("edit_target")) || explicitBindings.find((binding) => binding.purposes.includes("product_identity"));
        const primaryReference = explicitTarget ? explicitAssets.find((asset) => asset.id === explicitTarget.assetId) : explicitAssets.find((asset) => asset.type === "image" && !explicitBindings.some((binding) => binding.assetId === asset.id));
        const historicalTargetId = claimed.roomAssetId || (primaryReference && isHistoricalGeneratedAsset(primaryReference) ? primaryReference.id : undefined);
        const usesLatestBaseline = !independentCreation && !newProduct && !explicitTarget && !explicitHistory.length;
        const continuityResult = referenceContinuation
            ? referenceContinuation.assets.find((item) => item.asset.id === referenceContinuation.planningInput.inheritedReferences?.editTargetId)?.asset || null
            : (ecommerceOrchestrationEnabled || ecommerceRollout === "shadow") && claimed.surface === "chat" && (ecommerceImageRequest || isEcommerceNoAttachmentContinuation(claimed, requestedModelCapabilities))
              ? historicalTargetId || usesLatestBaseline
                  ? await selectCurrentSceneBaseline(claimed.conversationId, historicalTargetId, claimed.userId)
                  : null
              : null;
        const ecommerceAssets = (usesMemoryCandidates ? (continuityResult ? [continuityResult] : memoryAssets) : explicitAssets).filter((asset) => asset.type === "image");
        if (ecommerceRollout === "shadow" && claimed.surface === "chat" && ecommerceAssets.length) {
            const planningInput = buildEcommercePlanningInput(claimed, ecommerceAssets, conversationContext);
            const fallback = legacyPlanFallback({
                userRequest: planningInput.userRequest,
                assetIds: planningInput.assetCandidates.map((asset) => asset.id),
                conversationId: planningInput.conversationId,
                surface: planningInput.surface,
            });
            const shadowSnapshot = recordEcommerceGenerationSnapshot(claimed, {
                version: "ecommerce-generation.v1",
                mode: "shadow",
                input: fallback.input,
                compilerVersion: "legacy-shadow.v1",
                fallback: { reason: fallback.reason },
                createdAt: Date.now(),
            });
            if (!(await updateAgentRunById(run.id, { ecommerceSnapshot: shadowSnapshot }, undefined, ["running"], executionId))) return;
        }
        const strict = claimed.surface === "chat" && strictMaskIntent(claimed.prompt) === true;
        const useEcommerce = referenceContinuation || (ecommerceOrchestrationEnabled && ecommerceGenerationEnabled("internal", claimed, Boolean(continuityResult), requestedModelCapabilities, hasExplicitImageReference));
        if (strict && !useEcommerce) throw new Error("当前无法执行严格蒙版，已停止生图。请确认电商编排已开启并选择场景底图。");
        if (useEcommerce) {
            let planningAssets = referenceContinuation ? referenceContinuation.assets.map((item) => item.asset) : [...ecommerceAssets];
            let planningInput = referenceContinuation ? structuredClone(referenceContinuation.planningInput) : buildEcommercePlanningInput(claimed, planningAssets, conversationContext);
            let referenceCheckpoint: EcommerceReferenceCheckpoint | undefined = referenceContinuation;
            const processing = claimed.ecommerceSnapshot?.processing;
            let snapshotInput = ecommerceSnapshotInput(planningInput);
            let visionCandidates = resolveEcommerceRoleCandidates(settings, "vision_analysis", "text");
            const editPlanningCandidates = resolveEcommerceRoleCandidates(settings, "edit_planning", "text");
            const imageGenerationCandidates = resolveEcommerceRoleCandidates(
                {
                    ...settings,
                    ...(requestedModels.length ? { ecommerceModelRoles: { image_generation: requestedModels.map((model) => model.id) } } : {}),
                },
                "image_generation",
                "image",
            );
            let imageGenerationRole = imageGenerationCandidates[0];
            const qualityPolicy = claimed.ecommerceSnapshot?.qualityPolicy ?? (settings.ecommerceVisualQualityCheckEnabled ? "advisory" : "disabled");
            const qualityCheckRole = qualityPolicy === "advisory" ? resolveEcommerceRoleCandidates(settings, "quality_check", "text")[0] : undefined;
            const unavailableRole = [
                ["vision_analysis", visionCandidates],
                ["edit_planning", editPlanningCandidates],
            ].find(([, candidates]) => !candidates.length)?.[0];
            if (unavailableRole) throw new Error(`后台尚未配置可用的 ${unavailableRole} 模型角色`);
            if (!imageGenerationRole) throw new Error("电商生图没有可用渠道，请检查模型绑定、启用状态和参考图支持。");

            let branchContinuity: NonNullable<AgentRun["ecommerceSnapshot"]>["continuity"] | null = referenceContinuation?.continuity || null;
            const pauseForReview = async (
                reason: string,
                message: string,
                localEdit = false,
                ecommerceExecution?: EcommerceCompiledImageRequest,
                planningEvidence: Partial<Pick<NonNullable<AgentRun["ecommerceSnapshot"]>, "visualAnalysis" | "visualAnalysisFailure" | "referenceDecision" | "plan" | "modelRoles" | "modelRouteSnapshots" | "stageTimings">> = {},
            ) => {
                if (referenceCheckpoint && (REFERENCE_CHECKPOINT_REASONS.has(reason) || reason === "reference_source_changed"))
                    referenceCheckpoint = { ...referenceCheckpoint, state: "needs_review", reviewStartedAt: Date.now(), reviewId: randomUUID(), ...(branchContinuity ? { continuity: branchContinuity } : {}) };
                const preferences = ecommerceImagePreferences(claimed.generationPreferences?.image);
                const reviewTask = {
                    id: planningEvidence.plan?.operation === "scene_edit" ? "ecommerce-scene-edit" : localEdit ? "ecommerce-local-edit" : "ecommerce-product-scene",
                    title: planningEvidence.plan?.operation === "scene_edit" ? "场景修改" : localEdit ? "商品场景局部修改" : "商品场景图",
                    type: "image" as const,
                    model: imageGenerationRole.logicalModelId,
                    ...(ecommerceExecution ? { ecommerceExecution } : {}),
                    optimizedPrompt: claimed.prompt,
                    prompt: ecommerceExecution?.prompt || claimed.prompt,
                    count: preferences.count,
                    ...(preferences.size ? { ratio: preferences.size } : {}),
                    ...(preferences.quality ? { quality: preferences.quality } : {}),
                    dependencies: [],
                    status: "needs_review" as const,
                    attempts: 0,
                    error: message,
                };
                const ecommerceSnapshot = recordEcommerceGenerationSnapshot(claimed, {
                    version: "ecommerce-generation.v1",
                    mode: "active",
                    qualityPolicy,
                    input: snapshotInput,
                    ...(branchContinuity ? { continuity: branchContinuity } : {}),
                    modelRouteSnapshots: { image_generation: imageGenerationRole.snapshot },
                    ...planningEvidence,
                    ...(referenceCheckpoint ? { referenceCheckpoint } : {}),
                    processing,
                    compilerVersion: ecommerceExecution?.compilerVersion || (planningEvidence.plan?.operation === "scene_edit" ? "scene-edit-needs-review.v1" : "strict-product.v1"),
                    fallback: reason === "scene_selection_required" ? { reason, confirmSelection: true } : { reason },
                    createdAt: Date.now(),
                });
                await updateAgentRunById(
                    run.id,
                    {
                        status: "paused",
                        executionId: undefined,
                        tasks: [reviewTask],
                        reviewed: true,
                        ecommerceSnapshot,
                        timings: { ...(claimed.timings || { requestAcceptedAt: claimed.createdAt }), planningCompletedAt: Date.now() },
                    },
                    { type: "task.needs_review", data: { taskId: reviewTask.id, title: reviewTask.title, error: message } },
                    ["running"],
                    executionId,
                );
            };

            if (/(?:仅|只)(?:允许|支持)?(?:修改|更改|调整|改)(?:环境|非商品区域|背景)/u.test(claimed.prompt)) {
                const conflict = unsupportedEcommerceProductEditMessage(claimed.prompt, continuityResult?.id || explicitAssets[0]?.id || null);
                if (conflict) {
                    await pauseForReview("product_edit_not_supported", conflict, true);
                    return;
                }
            }
            const explicitNewImages = explicitAssets.filter((asset) => asset.type === "image" && !isHistoricalGeneratedAsset(asset));
            if (!referenceContinuation && explicitHistory.length + explicitNewImages.length > CREATIVE_IMAGE_REFERENCE_LIMIT) {
                await pauseForReview("invalid_reference_selection", `一次最多引用 ${CREATIVE_IMAGE_REFERENCE_LIMIT} 张图片。`, true);
                return;
            }
            if (!referenceContinuation && primaryReference && isHistoricalGeneratedAsset(primaryReference) && !continuityResult) {
                await pauseForReview("invalid_reference_selection", "无法读取选择的历史结果，请重新选择。", true);
                return;
            }
            if (!referenceContinuation && continuityResult && !claimed.roomAssetId) {
                const preliminary = resolveDualBaseline(claimed, { assets: [], decision: classifyReferenceRoles([], []), results: [continuityResult] });
                if (preliminary.status !== "resolved" && !explicitNewImages.length) {
                    await pauseForReview(preliminary.ambiguityReason || "missing_product_anchor", preliminary.clarificationQuestion || "无法确认历史结果对应的原始商品图。", true);
                    return;
                }
                const rootId = preliminary.productAnchorId || preliminary.sceneRootAssetId;
                const loadedAnchors = rootId && !planningAssets.some((asset) => asset.id === rootId) ? await getCreativeAssetsByIds([rootId], claimed.userId) : [];
                const root = [...planningAssets, ...loadedAnchors].find((asset) => asset.id === rootId && asset.userId === claimed.userId && asset.conversationId === claimed.conversationId && asset.type === "image" && asset.status === "ready");
                // A strict mask edits the selected pixels, not the original product photo. Keep the parent identity on the branch only.
                const maskSelectedScene = strict && ecommerceAssets.length === 1 && ecommerceAssets[0].id === continuityResult.id;
                const productAnchor = preliminary.productAnchorId && !maskSelectedScene ? root : undefined;
                if (!root && !explicitNewImages.length) {
                    await pauseForReview("missing_product_anchor", "无法读取历史结果对应的原始商品图，请重新提供商品图。", true);
                    return;
                }
                planningAssets =
                    explicitNewImages.length >= 2 && !explicitHistory.length ? ecommerceAssets : Array.from(new Map([continuityResult, ...ecommerceAssets, ...(productAnchor ? [productAnchor] : [])].map((asset) => [asset.id, asset])).values());
                planningInput = buildEcommercePlanningInput(claimed, planningAssets, conversationContext);
                if (planningAssets.some((asset) => asset.id === continuityResult.id))
                    planningInput.inheritedReferences = {
                        editTargetId: continuityResult.id,
                        productAnchorId: maskSelectedScene ? null : preliminary.productAnchorId || null,
                    };
                snapshotInput = ecommerceSnapshotInput(planningInput);
            }

            const referenceCount = planningAssets.length;
            if (referenceCount > CREATIVE_IMAGE_REFERENCE_LIMIT) {
                await pauseForReview("invalid_reference_selection", `连续编辑还需要原始商品图，一次最多发送 ${CREATIVE_IMAGE_REFERENCE_LIMIT} 张图片，请减少参考图。`, true);
                return;
            }
            const supportsReferences = (candidate: (typeof imageGenerationCandidates)[number]) => candidate.capabilityProfile?.maxReferenceImages === undefined || candidate.capabilityProfile.maxReferenceImages >= referenceCount;
            visionCandidates = visionCandidates.filter(supportsReferences);
            // Generation receives only the references selected by the plan; check those after compilation.
            if (!visionCandidates.length || !imageGenerationCandidates.length || requestedModels.some((model) => !imageGenerationCandidates.some((candidate) => candidate.logicalModelId === model.id)))
                throw new Error("当前模型无法处理本次参考图数量，请减少参考图或选择其他模型");
            imageGenerationRole = imageGenerationCandidates[0];

            referenceCheckpoint ||= createEcommerceReferenceCheckpoint(claimed, planningInput, planningAssets);

            const referenceRun = await updateAgentRunById(
                run.id,
                {
                    ecommerceSnapshot: recordEcommerceGenerationSnapshot(claimed, {
                        version: "ecommerce-generation.v1",
                        mode: "active",
                        input: snapshotInput,
                        referenceCheckpoint,
                        processing,
                        stageTimings: claimed.ecommerceSnapshot?.stageTimings,
                        createdAt: Date.now(),
                    }),
                },
                {
                    type: "ecommerce.progress",
                    data: { stage: "identifying_product", text: publicEcommerceProgress("identifying_product") },
                },
                ["running"],
                executionId,
            );
            if (!referenceRun) return;
            let analysis: EcommerceVisualAnalysis | EcommerceVisualAnalysisV4;
            let reusedCompletedAnalysis = false;
            const analysisAttempts = [...(claimed.ecommerceSnapshot?.stageTimings?.analysisAttempts ?? [])];
            let analysisStartedAt = claimed.ecommerceSnapshot?.stageTimings?.analysisStartedAt;
            let analysisCompletedAt = claimed.ecommerceSnapshot?.stageTimings?.analysisCompletedAt;
            const planningTimings: NonNullable<NonNullable<AgentRun["ecommerceSnapshot"]>["stageTimings"]> = {
                acceptedAt: claimed.timings?.requestAcceptedAt ?? claimed.createdAt,
                claimedAt: claimed.ecommerceSnapshot?.stageTimings?.claimedAt ?? claimed.timings?.planningStartedAt,
                ...(referenceCheckpoint.consumption ? { resumeClaimedAt: claimed.timings?.planningStartedAt } : {}),
            };
            let preparedReferences: PreparedEcommerceReference[];
            try {
                const prepared = await prepareEcommerceReferences(referenceRun, executionId);
                if (!prepared) return;
                preparedReferences = prepared;
                if (referenceCheckpoint.analysis?.analysisVersion === "ecommerce-visual-analysis.v4" && referenceCheckpoint.analysisStage.state === "completed") {
                    const analyzedIds = new Set(referenceCheckpoint.analysis.references.map((reference) => reference.assetId));
                    if (analyzedIds.size !== referenceCheckpoint.assets.length || referenceCheckpoint.assets.some((item) => !analyzedIds.has(item.asset.id))) throw new EcommerceReferenceSourceChangedError();
                    for (const reference of preparedReferences) await verifyPreparedEcommerceReferenceSource(reference, origin, cookie);
                    analysis = referenceCheckpoint.analysis;
                    reusedCompletedAnalysis = true;
                } else {
                    analysisStartedAt = Date.now();
                    analysisCompletedAt = undefined;
                    if (!(await updateAgentRunById(run.id, { ecommerceSnapshot: { ...referenceRun.ecommerceSnapshot!, stageTimings: { ...planningTimings, analysisStartedAt } } }, undefined, ["running"], executionId))) return;
                    const anchorId = planningInput.inheritedReferences?.productAnchorId;
                    const parent = !claimed.roomAssetId && anchorId && continuityResult?.sourceRunId && planningAssets.length >= 2 ? await getAgentRun(continuityResult.sourceRunId) : undefined;
                    const prior = parent?.status === "completed" && parent.userId === claimed.userId && parent.conversationId === claimed.conversationId && parent.surface === "chat" ? parent.ecommerceSnapshot?.referenceCheckpoint : undefined;
                    const original = prior?.assets.find((item) => item.asset.id === anchorId);
                    const previous = prior?.analysisStage.state === "completed" && prior.decision?.state === "resolved" && prior.decision.productAnchorId === anchorId ? prior.analysis : undefined;
                    const reference = previous?.references.find((item) => item.assetId === anchorId);
                    analysis = await analyzeEcommerceReferences(
                        {
                            origin,
                            cookie,
                            userId: claimed.userId,
                            attempts: analysisAttempts,
                            requestId: referenceCheckpoint.analysisStage.requestId,
                            planningInput,
                            preparedReferences,
                            previousAnchor: previous && original?.contentSha256 && reference ? { reference, contentSha256: original.contentSha256, width: original.asset.width, height: original.asset.height, modelRole: previous.modelRole } : undefined,
                            analysisVersion: "ecommerce-visual-analysis.v4",
                            onSourcesLoaded: async (sources) => {
                                const current = await getAgentRun(run.id);
                                const persisted = current?.ecommerceSnapshot?.referenceCheckpoint;
                                if (
                                    !current ||
                                    current.userId !== claimed.userId ||
                                    current.executionId !== executionId ||
                                    current.status !== "running" ||
                                    persisted?.inputId !== referenceCheckpoint!.inputId ||
                                    persisted.decisionId !== referenceCheckpoint!.decisionId ||
                                    persisted.analysisStage.requestId !== referenceCheckpoint!.analysisStage.requestId
                                )
                                    throw new Error("参考分析身份已失效");
                                const loaded = referenceSourcesLoaded(referenceCheckpoint!, sources);
                                if (!(await updateAgentRunById(run.id, { ecommerceSnapshot: { ...current.ecommerceSnapshot!, referenceCheckpoint: loaded } }, undefined, ["running"], executionId))) throw new Error("参考原图身份未持久化");
                                referenceCheckpoint = loaded;
                            },
                        },
                        visionCandidates,
                    );
                }
            } catch (error) {
                const sourceChanged = error instanceof EcommerceReferenceSourceChangedError;
                const completedAnalysis = referenceCheckpoint.analysis?.analysisVersion === "ecommerce-visual-analysis.v4" && referenceCheckpoint.analysisStage.state === "completed";
                if (!sourceChanged && completedAnalysis) {
                    const sourceReadFailure = { kind: "source_read" as const, ...(error instanceof EcommerceReferenceSourceReadError ? { status: error.status } : {}), message: toSafeGenerationErrorMessage(error, "参考图片暂时无法读取") };
                    referenceCheckpoint = { ...referenceCheckpoint, sourceReadFailure, sourceReadHistory: [...(referenceCheckpoint.sourceReadHistory || []), sourceReadFailure] };
                } else if (!sourceChanged)
                    referenceCheckpoint = { ...referenceCheckpoint, analysisStage: { ...referenceCheckpoint.analysisStage, state: "failed" }, ...(error instanceof EcommerceVisualAnalysisError && error.failure ? { failure: error.failure } : {}) };
                await pauseForReview(
                    sourceChanged ? "reference_source_changed" : completedAnalysis ? "reference_source_unavailable" : "visual_analysis_unavailable",
                    sourceChanged ? error.message : completedAnalysis ? "参考图片暂时无法读取，可重试后继续这次创作。" : "无法可靠分析参考图，任务已暂停等待复核。",
                    false,
                    undefined,
                    error instanceof EcommerceVisualAnalysisError && error.failure
                        ? { visualAnalysisFailure: error.failure, stageTimings: { ...planningTimings, analysisAttempts, planningAttempts, analysisStartedAt, analysisCompletedAt: Date.now() } }
                        : {},
                );
                return;
            }
            if (!reusedCompletedAnalysis) analysisCompletedAt = Date.now();
            if (!(await canContinue(run.id, executionId))) return;
            const purposeDecision =
                analysis.analysisVersion === "ecommerce-visual-analysis.v4"
                    ? resolveEcommerceReferenceDecision({ planningInput, analysis, ...(referenceCheckpoint.confirmedBindings ? { confirmedBindings: referenceCheckpoint.confirmedBindings } : {}) })
                    : undefined;
            const visionRouteSnapshot = (reusedCompletedAnalysis ? referenceCheckpoint.route : undefined) || executedEcommerceRouteSnapshot(visionCandidates, analysis.modelRole);
            referenceCheckpoint = {
                ...referenceCheckpoint,
                state: purposeDecision?.state === "resolved" ? "resolved" : "analyzing",
                analysisStage: { ...referenceCheckpoint.analysisStage, state: "completed" },
                ...(analysis.analysisVersion === "ecommerce-visual-analysis.v4" ? { analysis } : {}),
                decision: purposeDecision,
                route: visionRouteSnapshot,
                failure: undefined,
                sourceReadFailure: undefined,
            };
            const planningEvidence = () => ({
                visualAnalysis: analysis,
                referenceCheckpoint,
                ...(purposeDecision ? { referenceDecision: purposeDecision } : {}),
                modelRouteSnapshots: { vision_analysis: visionRouteSnapshot, image_generation: imageGenerationRole.snapshot, quality_check: qualityCheckRole?.snapshot },
                stageTimings: { analysisAttempts, planningAttempts, analysisStartedAt, analysisCompletedAt, ...planningTimings },
            });
            if (
                !(await updateAgentRunById(
                    run.id,
                    { ecommerceSnapshot: recordEcommerceGenerationSnapshot(claimed, { version: "ecommerce-generation.v1", mode: "active", qualityPolicy, input: snapshotInput, ...planningEvidence(), processing, createdAt: Date.now() }) },
                    undefined,
                    ["running"],
                    executionId,
                ))
            )
                return;
            const legacyAnalysis = toLegacyEcommerceVisualAnalysis(analysis, purposeDecision?.currentSceneBaselineId);
            if (purposeDecision && purposeDecision.state !== "resolved") {
                await pauseForReview(
                    purposeDecision.issues.some((issue) => issue.code === "reference_cue_unreliable") ? "reference_cue_unreliable" : "reference_purpose_confirmation_required",
                    ecommerceReferenceReviewMessage(purposeDecision),
                    false,
                    undefined,
                    planningEvidence(),
                );
                return;
            }
            const decision = classifyReferenceRoles(
                explicitNewImages,
                legacyAnalysis.references.map((reference) => ({
                    assetId: reference.assetId,
                    confidence: reference.confidence,
                    ...reference.visualEvidence,
                })),
            );
            let sources: EcommerceSources = purposeDecision
                ? resolveSourcesFromEcommerceReferenceDecision(purposeDecision, planningAssets, continuityResult ? [continuityResult] : explicitHistory)
                : resolveDualBaseline(claimed, { assets: explicitNewImages, decision, results: continuityResult ? [continuityResult] : [] });
            if (purposeDecision && sources.status === "resolved" && continuityResult && !explicitHistory.length && explicitNewImages.length >= 2 && usesLatestBaseline) sources = { ...sources, parentResultId: continuityResult.id, createsBranch: true };
            if (sources.status !== "resolved" || (!sources.productAnchorId && !sources.currentSceneBaselineId)) {
                await pauseForReview(sources.ambiguityReason || "reference_roles_need_review", sources.clarificationQuestion || "无法可靠区分商品图和场景参考图，请确认图片角色。", false, undefined, planningEvidence());
                return;
            }

            if (claimed.roomAssetId) {
                if (sources.productAnchorId !== claimed.referencedAssetIds[0] || sources.currentSceneBaselineId !== claimed.roomAssetId) {
                    await pauseForReview("invalid_reference_selection", "请明确图片1为新商品、图片2为房间。", false, undefined, planningEvidence());
                    return;
                }
                sources = { ...sources, sceneRootAssetId: claimed.roomAssetId, startsNewProductAnchor: true };
            }
            if (!purposeDecision && sources.productAnchorId && sources.currentSceneBaselineId) {
                const product = legacyAnalysis.references.find((reference) => reference.assetId === sources.productAnchorId && reference.role === "product" && reference.confidence === "high");
                const scene = legacyAnalysis.references.find((reference) => reference.assetId === sources.currentSceneBaselineId && reference.role === "scene" && reference.confidence === "high");
                if (!product?.productFacts || !scene?.sceneFacts) {
                    await pauseForReview("local_edit_visual_ambiguity", "无法可靠确认场景中的商品位置，请重新选择清晰的图片。", true, undefined, planningEvidence());
                    return;
                }
            }

            if (!(await updateAgentRunById(run.id, {}, { type: "ecommerce.progress", data: { stage: "planning_scene", text: publicEcommerceProgress("planning_scene") } }, ["running"], executionId))) return;
            const branch = sources.parentResultId ? await createEditBranch(sources.parentResultId, claimed, executionId) : null;
            if (sources.parentResultId && !branch) return;
            branchContinuity = { ...(branch || { parentResultId: null, branchId: `ecommerce-${claimed.id}` }), sceneRootAssetId: sources.sceneRootAssetId || null };
            referenceCheckpoint = { ...referenceCheckpoint, continuity: branchContinuity };
            const baselineId = sources.currentSceneBaselineId || sources.productAnchorId;
            const baselineUrl = planningAssets.find((asset) => asset.id === baselineId)?.serverUrl || planningInput.assetCandidates.find((asset) => asset.id === baselineId)?.url;
            let canvasInput;
            let baseline: PreparedEcommerceReference;
            try {
                if (!baselineUrl) throw new Error("主基线图片不可用");
                const preparedBaseline = preparedReferences.find((reference) => reference.assetId === baselineId);
                if (!preparedBaseline) throw new EcommerceReferenceSourceChangedError();
                baseline = preparedBaseline;
                const baselineSize = baseline.sourceSize;
                canvasInput = ecommerceCanvasInputFromRequest(claimed.prompt, ecommerceImagePreferences(claimed.generationPreferences?.image).size, baselineSize);
            } catch (error) {
                const sourceChanged = error instanceof EcommerceReferenceSourceChangedError;
                const sourceUnavailable = error instanceof EcommerceReferenceSourceReadError;
                if (sourceUnavailable) {
                    const sourceReadFailure = { kind: "source_read" as const, status: error.status, message: error.message };
                    referenceCheckpoint = { ...referenceCheckpoint, sourceReadFailure, sourceReadHistory: [...(referenceCheckpoint.sourceReadHistory || []), sourceReadFailure] };
                }
                await pauseForReview(
                    sourceChanged ? "reference_source_changed" : sourceUnavailable ? "reference_source_unavailable" : "canvas_baseline_unavailable",
                    sourceChanged ? error.message : sourceUnavailable ? "参考图片暂时无法读取，可重试后继续这次创作。" : "无法确认原图尺寸，任务已暂停等待复核。",
                    Boolean(sources.currentSceneBaselineId),
                    undefined,
                    planningEvidence(),
                );
                return;
            }
            planningTimings.planningStartedAt = Date.now();
            const planningRun = await getAgentRun(run.id);
            if (
                !planningRun ||
                !(await updateAgentRunById(
                    run.id,
                    { ecommerceSnapshot: { ...planningRun.ecommerceSnapshot!, stageTimings: { analysisAttempts, planningAttempts, analysisStartedAt, analysisCompletedAt, ...planningTimings } } },
                    undefined,
                    ["running"],
                    executionId,
                ))
            )
                return;
            const planning = await planEcommerceEdit(
                {
                    origin,
                    cookie,
                    userId: claimed.userId,
                    attempts: planningAttempts,
                    requestId: claimed.planningRequestId || claimed.id,
                    planningInput,
                    sources,
                    branchId: branch?.branchId || `ecommerce-${claimed.id}`,
                    generationModelRole: imageGenerationRole.logicalModelId,
                    qualityCheckModelRole: qualityCheckRole?.logicalModelId || null,
                    canvasInput,
                    ...(purposeDecision ? { referenceDecision: purposeDecision } : {}),
                },
                analysis,
                editPlanningCandidates,
            );
            const planningCompletedAt = Date.now();
            planningTimings.planningCompletedAt = planningCompletedAt;
            if (planning.plan.operation === "local_edit" && planning.plan.strategy !== "full_image") {
                const target = resolveLocalEditTarget(planning.plan, analysis);
                const conflict = target.state === "rejected" ? target.clarificationQuestion : unsupportedEcommerceProductEditMessage(claimed.prompt, sources.productAnchorId);
                if (conflict) {
                    await pauseForReview("product_edit_not_supported", conflict, true, undefined, planningEvidence());
                    return;
                }
            }
            if (strict && (planning.plan.operation !== "scene_edit" || !purposeDecision || (claimed.requestedModelIds?.length || 0) > 1)) {
                await pauseForReview("image_provider_needs_review", "严格蒙版需要一张场景底图和一个生图模型，请调整后重新发送。", true, undefined, planningEvidence());
                return;
            }
            const canvas = resolveEcommerceCanvasConstraint({ ...canvasInput, operation: planning.plan.operation, strategy: strict ? "integrated_scene" : planning.plan.strategy });
            if (strict && (canvas?.mode !== "exact" || canvas.size.width !== baseline.sourceSize.width || canvas.size.height !== baseline.sourceSize.height)) {
                await pauseForReview("canvas_baseline_unavailable", "严格蒙版需要保持原图尺寸，请取消自定义画幅或指定保持原尺寸。", true, undefined, planningEvidence());
                return;
            }
            if (strict) {
                const subject = analysis.references.find((reference) => reference.assetId === planning.plan.source.currentSceneBaselineId && reference.confidence === "high")?.productFacts;
                if (subject) planning.plan.delta.requestedChanges.push(`底图中${subject.identity}的原始轮廓：${subject.outline}；原视角：${subject.view}。除明确要求的变化外，按此轮廓还原，轮廓与矩形选区之间仍是原背景，不要用目标材质填满整个选区。`);
            }
            planning.plan = {
                ...planning.plan,
                ...(strict
                    ? {
                          planVersion: ECOMMERCE_EDIT_PLAN_V6_VERSION,
                          strategy: "integrated_scene",
                          protection: { scope: "local", preserveOutsideMask: true, allowLightingChange: false, protectedObjectIds: [] },
                      }
                    : { planVersion: ECOMMERCE_EDIT_PLAN_V7_VERSION }),
                ...(canvas ? { canvas } : {}),
                ...(claimed.creationRules ? { creationRules: claimed.creationRules } : {}),
            };
            if (!(await canContinue(run.id, executionId))) return;
            const editPlanningRouteSnapshot = executedEcommerceRouteSnapshot(editPlanningCandidates, planning.modelRole);
            planningTimings.compileStartedAt = Date.now();
            const compilation = compileEcommerceImageCandidates(planning.plan, imageGenerationCandidates);
            planningTimings.compileCompletedAt = Date.now();
            if (!compilation) {
                await pauseForReview("image_provider_needs_review", "当前渠道无法处理本次参考图，请检查图片模型绑定和参考图数量。", Boolean(sources.currentSceneBaselineId), undefined, { ...planningEvidence(), plan: planning.plan });
                return;
            }
            imageGenerationRole = compilation.candidate;
            planning.plan.modelRoles.generation = imageGenerationRole.logicalModelId;
            const ecommerceExecution = compilation.execution;
            if (ecommerceExecution.state !== "ready") {
                await pauseForReview(ecommerceExecution.reason || "image_provider_needs_review", "本次需要精确保护选区外内容，请切换到支持独立蒙版编辑的渠道。", Boolean(sources.currentSceneBaselineId), ecommerceExecution, {
                    ...planningEvidence(),
                    plan: planning.plan,
                });
                return;
            }
            if (strict) {
                const evidence = planningEvidence();
                await pauseForReview("scene_selection_required", "请框选允许修改的区域，选区外将保留原图像素。", true, ecommerceExecution, {
                    ...evidence,
                    plan: planning.plan,
                    modelRoles: planning.plan.modelRoles,
                    modelRouteSnapshots: { ...evidence.modelRouteSnapshots, edit_planning: editPlanningRouteSnapshot },
                });
                return;
            }
            const ecommerceSnapshot = recordEcommerceGenerationSnapshot(claimed, {
                version: "ecommerce-generation.v1",
                mode: "active",
                qualityPolicy,
                input: snapshotInput,
                continuity: branchContinuity,
                visualAnalysis: analysis,
                referenceCheckpoint,
                processing,
                plan: planning.plan,
                modelRoles: {
                    visionAnalysis: analysis.modelRole.logicalModelId,
                    editPlanning: planning.modelRole.logicalModelId,
                    generation: imageGenerationRole.logicalModelId,
                    qualityCheck: qualityCheckRole?.logicalModelId || null,
                },
                modelRouteSnapshots: {
                    vision_analysis: visionRouteSnapshot,
                    edit_planning: editPlanningRouteSnapshot,
                    image_generation: imageGenerationRole.snapshot,
                    quality_check: qualityCheckRole?.snapshot,
                },
                compilerVersion: ecommerceExecution.compilerVersion,
                ...(purposeDecision ? { referenceDecision: purposeDecision } : {}),
                stageTimings: { analysisAttempts, planningAttempts, analysisStartedAt, analysisCompletedAt, ...planningTimings },
                createdAt: Date.now(),
            });
            const planned = await updateAgentRunById(
                run.id,
                {
                    reviewed: qualityPolicy === "disabled",
                    ecommerceSnapshot,
                    timings: { ...(claimed.timings || { requestAcceptedAt: claimed.createdAt }), planningCompletedAt },
                },
                undefined,
                ["running"],
                executionId,
            );
            if (!planned) return;
            failureStage = "task_execution";
            await executeEcommerceFullImage(planned, executionId, origin, cookie, settings);
            return;
        }
        if (directModelSelection) {
            const plan = directAgentPlan(requestedModels, claimed.prompt, claimed.referencedAssetIds, claimed.generationPreferences);
            const tasks = withDirectAgentExecutionContext(normalizeTasks(plan, settings, claimed.prompt, explicitAssets, claimed.requestedImageSize, directGenerationPreferences(claimed.generationPreferences)), conversationContext);
            const event = { type: "run.planned", data: { reply: plan.reply, tasks: tasks.map(taskPlanSummary) } };
            await updateAgentRunById(
                run.id,
                { tasks, foundation: plan.foundation, reviewed: false, plannerAudit: buildAgentRunPlannerAudit({ mode: "direct" }), timings: { ...(claimed.timings || { requestAcceptedAt: claimed.createdAt }), planningCompletedAt: Date.now() } },
                event,
                ["running"],
                executionId,
            );
            await executeTasks(run.id, origin, cookie, executionId, settings);
            return;
        }
        const referencedAssets = usesMemoryCandidates ? memoryAssets : explicitAssets;
        const referenceSource = claimed.referencedAssetIds.length ? "current-turn-explicit" : usesMemoryCandidates && referencedAssets.length ? "conversation-memory-candidates" : "none";
        const model = settings.defaultModels.textModel;
        const candidates = resolveLogicalModelCandidates(settings, "text", model);
        if (!model || !candidates.length) throw new Error("后台尚未配置可用的默认文本模型");
        const fallbackExample = agentPlanFallbackExample(availableModels);
        const plannerContext = buildAgentPlannerInput(claimed, conversationContext, referencedAssets, referenceSource, availableModels, settings);
        if (!(await updateAgentRunById(run.id, { plannerContext: plannerContext.summary }, undefined, ["running"], executionId))) return;
        const plannerRequest = buildAgentRequest(claimed, plannerContext.input);
        const planningInput = [
            {
                role: "system",
                content: agentPlannerSystemPrompt(fallbackExample, settings.site.title),
            },
            {
                role: "user",
                content: serializeAgentRequest(plannerRequest),
            },
        ];
        if (
            !(await updateAgentRunById(
                run.id,
                {
                    promptSchemaVersion: plannerRequest.schema,
                    promptTransport: "json",
                    contextDigest: agentRequestDigest(plannerRequest),
                    plannerStreamMode: undefined,
                    plannerStreamFallbackReason: undefined,
                },
                { type: "run.planning.context_ready" },
                ["running"],
                executionId,
            ))
        )
            return;
        let plan: Awaited<ReturnType<typeof parseAgentPlanCall>> | undefined;
        let latestPlanningError: unknown;
        for (const candidate of rankTextPlanningCandidates(candidates.map((candidate) => ({ ...candidate, channelId: candidate.channel.id })))) {
            try {
                const planCall = await requestFunctionCall(
                    origin,
                    cookie,
                    candidate,
                    planningInput,
                    agentPlanToolForMode(claimed.generationPreferences?.mode),
                    "create_agent_plan",
                    controller.signal,
                    run.userId,
                    model,
                    false,
                    systemAiIdempotencyKey("agent-plan", run.userId, claimed.planningRequestId || run.id, candidate.channel.id, candidate.upstreamModel),
                    true,
                    () =>
                        updateAgentRunById(run.id, { timings: { ...(claimed.timings || { requestAcceptedAt: claimed.createdAt }), plannerFirstByteAt: Date.now() } }, { type: "run.planning.model_connected" }, ["running"], executionId).then(
                            () => undefined,
                        ),
                );
                await updateAgentRunById(
                    run.id,
                    {
                        plannerStreamMode: planCall.transport || "complete",
                        ...(planCall.fallbackReason ? { plannerStreamFallbackReason: planCall.fallbackReason } : {}),
                    },
                    { type: "run.planning.validating" },
                    ["running"],
                    executionId,
                );
                plan = await parseAgentPlanCall(planCall, () => refundFunctionCall(claimed.userId, model, planCall), undefined, {
                    requiredGenerationMode: claimed.generationPreferences?.mode,
                    requestedModelIds: claimed.requestedModelIds,
                    requestedImageCount: claimed.generationPreferences?.image?.count,
                });
                if (plan) acceptedPlan = { userId: claimed.userId, model, channelId: candidate.channel.id, upstreamModel: candidate.upstreamModel, call: planCall };
                break;
            } catch (error) {
                if (controller.signal.aborted) throw error;
                if (error instanceof GenerationSubmissionUncertainError) throw error;
                latestPlanningError = error;
                candidateFailures.push({ channelId: candidate.channel.id, upstreamModel: candidate.upstreamModel, error: toSafeGenerationErrorMessage(error, "规划渠道调用失败") });
            }
        }
        if (!plan) throw latestPlanningError instanceof Error ? latestPlanningError : new Error("没有可用的文本模型渠道");
        const plannerAudit = buildAgentRunPlannerAudit({
            mode: "model",
            logicalModelId: model,
            channelId: acceptedPlan?.channelId,
            upstreamModel: acceptedPlan?.upstreamModel,
            protocol: acceptedPlan?.call.protocol,
            elapsedMs: acceptedPlan?.call.elapsedMs,
            pointsCost: acceptedPlan?.call.pointsCost,
            pointsRecordId: acceptedPlan?.call.pointsRecordId,
        });
        if (!(await canContinue(run.id, executionId))) {
            await refundAcceptedPlan();
            return;
        }
        if (plan.intent === "conversation") {
            const completed = await updateAgentRunById(
                run.id,
                {
                    status: "completed",
                    tasks: [],
                    reviewed: true,
                    plannerAudit,
                    executionId: undefined,
                    timings: { ...(claimed.timings || { requestAcceptedAt: claimed.createdAt }), planningCompletedAt: Date.now(), allResultsReadyAt: Date.now(), runCompletedAt: Date.now() },
                },
                { type: "run.completed", data: { completed: 0, reply: plan.reply?.trim() || conversationFallbackReply() } },
                ["running"],
                executionId,
            );
            if (!completed) {
                await refundAcceptedPlan();
                return;
            }
            planningPersisted = true;
            return;
        }
        const tasks = normalizeTasks(plan, settings, claimed.prompt, referencedAssets, claimed.requestedImageSize, claimed.generationPreferences);
        const reply = agentPlanReply(tasks);
        const event = { type: "run.planned", data: { reply, tasks: tasks.map(taskPlanSummary) } };
        const planned = await updateAgentRunById(
            run.id,
            { tasks, foundation: plan.foundation, reviewed: tasks.length ? claimed.reviewed : true, plannerAudit, timings: { ...(claimed.timings || { requestAcceptedAt: claimed.createdAt }), planningCompletedAt: Date.now() } },
            event,
            ["running"],
            executionId,
        );
        if (!planned) {
            await refundAcceptedPlan();
            return;
        }
        planningPersisted = true;
        failureStage = "task_execution";
        await executeTasks(run.id, origin, cookie, executionId, settings);
    } catch (error) {
        let failure = error;
        try {
            await refundAcceptedPlan();
        } catch (refundError) {
            console.error("Agent planning refund failed", refundError instanceof Error ? refundError.message : refundError);
            failure = refundError;
            failureStage = "refund";
        }
        const latest = await getAgentRun(run.id);
        if (latest && !["paused", "cancelled"].includes(latest.status))
            await updateAgentRunById(
                run.id,
                {
                    status: "failed",
                    executionId: undefined,
                    failure: toSafeGenerationErrorMessage(failure, "Agent 执行失败"),
                    failureStage,
                    ...(planningAttempts.length && latest.ecommerceSnapshot && !latest.ecommerceSnapshot.stageTimings?.planningCompletedAt
                        ? { ecommerceSnapshot: { ...latest.ecommerceSnapshot, stageTimings: { ...latest.ecommerceSnapshot.stageTimings, planningAttempts, planningCompletedAt: Date.now() } } }
                        : {}),
                    candidateFailures: candidateFailures.length ? candidateFailures : undefined,
                    timings: { ...(latest.timings || { requestAcceptedAt: latest.createdAt }), runCompletedAt: Date.now() },
                },
                { type: "run.failed", data: { message: toSafeGenerationErrorMessage(failure, "Agent 执行失败") } },
                ["planning", "running"],
                executionId,
            );
    } finally {
        if (controllers.get(run.id) === controller) controllers.delete(run.id);
    }
}

async function executeEcommerceFullImage(run: AgentRun, executionId: string, origin: string, cookie: string, settings: Awaited<ReturnType<typeof getAuthSettings>>) {
    const task = await prepareEcommerceFullImageTask(run, executionId, settings.generationDefaults);
    if (!task) return;
    const prepared = await updateAgentRunById(run.id, { tasks: [task] }, { type: "ecommerce.progress", data: { stage: "generating_image", text: publicEcommerceProgress("generating_image") } }, ["running"], executionId, run.tasks);
    if (prepared) await executeEcommerceTasks(prepared, task, executionId, origin, cookie, settings);
}

async function executeEcommerceProtection(run: AgentRun, executionId: string, origin: string, cookie: string, settings: Awaited<ReturnType<typeof getAuthSettings>>) {
    const analysis = run.ecommerceSnapshot?.visualAnalysis;
    if (!analysis) throw new Error("已保存的商品保护计划缺少视觉事实");
    const task = await prepareEcommerceProtectionTask(run, executionId, toLegacyEcommerceVisualAnalysis(analysis, run.ecommerceSnapshot?.plan?.source.currentSceneBaselineId), settings.generationDefaults);
    if (!task) return;
    const prepared = await updateAgentRunById(run.id, { tasks: [task] }, { type: "ecommerce.progress", data: { stage: "generating_image", text: publicEcommerceProgress("generating_image") } }, ["running"], executionId);
    if (prepared) await executeEcommerceTasks(prepared, task, executionId, origin, cookie, settings);
}

async function executeEcommerceTasks(run: AgentRun, task: import("./agent-run-store").AgentRunTask, executionId: string, origin: string, cookie: string, settings: Awaited<ReturnType<typeof getAuthSettings>>) {
    if ((run.requestedModelIds?.length || 0) <= 1) return executeTasks(run.id, origin, cookie, executionId, settings);
    const snapshot = run.ecommerceSnapshot!;
    const candidates = resolveEcommerceRoleCandidates({ ...settings, ecommerceModelRoles: { image_generation: run.requestedModelIds! } }, "image_generation", "image");
    const counts = snapshot.plan!.planVersion === ECOMMERCE_EDIT_PLAN_V7_VERSION ? ecommerceModelCounts(run, settings) : undefined;
    const generations: NonNullable<AgentRun["ecommerceGenerations"]> = run.requestedModelIds!.map((model) => {
        const count = counts ? counts.get(model)! : task.count;
        if (model === task.model) return { snapshot, task: { ...task, count } };
        const plan = { ...snapshot.plan!, taskId: `${task.id}:${model}`, modelRoles: { ...snapshot.plan!.modelRoles, generation: model } };
        const modelCandidates = candidates.filter((candidate) => candidate.logicalModelId === model);
        const compiled = compileEcommerceImageCandidates(plan, modelCandidates);
        const unsupported = !compiled || compiled.execution.state !== "ready";
        const processing = snapshot.processing;
        return {
            snapshot: {
                ...snapshot,
                plan,
                compilerVersion: compiled?.execution.compilerVersion || snapshot.compilerVersion,
                modelRoles: { ...snapshot.modelRoles, generation: model },
                modelRouteSnapshots: { ...snapshot.modelRouteSnapshots, image_generation: compiled?.candidate.snapshot || modelCandidates[0]?.snapshot },
                processing: processing && { version: processing.version, prepareReferences: processing.prepareReferences, ...(processing.sceneSelection ? { sceneSelection: { ...processing.sceneSelection, parentTaskId: plan.taskId } } : {}) },
            },
            ...(unsupported
                ? {
                      task: {
                          ...task,
                          id: plan.taskId,
                          model,
                          count,
                          ecommerceExecution: compiled?.execution,
                          status: "failed" as const,
                          error: compiled ? `所选图片模型 ${model} 的渠道不支持独立蒙版编辑` : `所选图片模型 ${model} 没有可处理本次参考图的渠道`,
                          taskId: undefined,
                          taskIds: [],
                          childTasks: [],
                          assetIds: [],
                      },
                  }
                : {}),
        };
    });
    const prepared = await updateAgentRunById(run.id, { ecommerceGenerations: generations }, undefined, ["running"], executionId);
    if (prepared) await prepareEcommerceGenerations(prepared, executionId, origin, cookie, settings);
}

function ecommerceModelCounts(run: AgentRun, settings: Awaited<ReturnType<typeof getAuthSettings>>) {
    const models = agentModelOptions(settings);
    const selected = run.requestedModelIds!.map((id) => models.find((model) => model.id === id)!);
    const image = ecommerceImagePreferences(run.generationPreferences?.image);
    return new Map(directModelAllocations(selected, { ...run.generationPreferences, image }).map(({ model, count }) => [model.id, count]));
}

async function prepareEcommerceGenerations(run: AgentRun, executionId: string, origin: string, cookie: string, settings: Awaited<ReturnType<typeof getAuthSettings>>) {
    const generations = run.ecommerceGenerations!;
    const index = generations.findIndex((generation) => !generation.task);
    if (index < 0) {
        const ready = await updateAgentRunById(run.id, { tasks: generations.map((generation) => generation.task!), ecommerceSnapshot: generations.find((generation) => generation.task!.status !== "failed")!.snapshot }, undefined, ["running"], executionId);
        if (ready) await executeTasks(run.id, origin, cookie, executionId, settings);
        return;
    }
    const generation = generations[index];
    const profile = resolveEcommerceImageProviderProfile(generation.snapshot.modelRouteSnapshots!.image_generation!);
    if (!profile) throw new Error("已保存的图片模型不支持本轮编辑");
    const execution = compileEcommerceImageRequest(generation.snapshot.plan!, profile);
    if (execution.state !== "ready") throw new Error("已保存的图片模型不支持本轮编辑");
    if (run.ecommerceSnapshot!.plan!.taskId !== generation.snapshot.plan!.taskId) {
        const snapshot = generation.snapshot;
        const plan = snapshot.plan!;
        const primary = generations.find((item) => item.task)!.task!;
        const tasks = snapshot.processing?.sceneSelection ? [{ ...primary, id: plan.taskId!, model: plan.modelRoles.generation, prompt: execution.prompt, ecommerceExecution: execution, sceneProtection: undefined, status: "needs_review" as const }] : [];
        const active = await updateAgentRunById(run.id, { tasks, ecommerceSnapshot: snapshot }, undefined, ["running"], executionId);
        if (!active) return;
        run = active;
    }
    const snapshot = run.ecommerceSnapshot!;
    const plan = snapshot.plan!;
    let task: import("./agent-run-store").AgentRunTask | undefined;
    if (snapshot.processing?.sceneSelection) task = await prepareEcommerceSceneProtectionTask(run, executionId, origin, cookie);
    else if (plan.strategy === "full_image") task = await prepareEcommerceFullImageTask(run, executionId, settings.generationDefaults);
    else if (plan.operation === "scene_edit") {
        task = createEcommerceSceneEditTask(
            run,
            plan,
            snapshot.referenceCheckpoint!.assets.map((reference) => reference.asset),
            execution,
        );
    } else {
        task = await prepareEcommerceProtectionTask(run, executionId, toLegacyEcommerceVisualAnalysis(snapshot.visualAnalysis!, plan.source.currentSceneBaselineId), settings.generationDefaults);
    }
    if (!task) return;
    if (plan.planVersion === ECOMMERCE_EDIT_PLAN_V7_VERSION) task = { ...task, count: ecommerceModelCounts(run, settings).get(plan.modelRoles.generation)! };
    const next = generations.map((item, position) => (position === index ? { snapshot, task } : item));
    const saved = await updateAgentRunById(run.id, { ecommerceGenerations: next }, undefined, ["running"], executionId);
    if (saved) await prepareEcommerceGenerations(saved, executionId, origin, cookie, settings);
}

function executedEcommerceRouteSnapshot(candidates: EcommerceRoleCandidate[], actual: { logicalRole: string; logicalModelId: string; channelId: string; upstreamModel: string }) {
    const matched = candidates.find((candidate) => candidate.logicalRole === actual.logicalRole && candidate.logicalModelId === actual.logicalModelId && candidate.channelId === actual.channelId && candidate.upstreamModel === actual.upstreamModel);
    if (!matched) throw new Error(`电商 ${actual.logicalRole} 模型执行结果与候选快照不一致`);
    return matched.snapshot;
}

function ecommerceSnapshotInput(input: ReturnType<typeof buildEcommercePlanningInput>) {
    return {
        userRequest: input.userRequest,
        assetIds: input.assetCandidates.map((asset) => asset.id),
        conversationId: input.conversationId,
        surface: input.surface,
        ...(input.referenceAliases ? { referenceAliases: structuredClone(input.referenceAliases) } : {}),
        ...(input.inheritedReferences ? { inheritedReferences: structuredClone(input.inheritedReferences) } : {}),
    };
}

function isUnresolvedEcommerceCheckpoint(reason: string | undefined) {
    return [
        "scene_style_reference_unsupported",
        "scene_selection_required",
        "reference_purpose_confirmation_required",
        "reference_cue_unreliable",
        "visual_analysis_unavailable",
        "reference_source_changed",
        "reference_roles_need_review",
        "product_edit_not_supported",
        "missing_product_anchor",
        "invalid_reference_selection",
        "canvas_baseline_unavailable",
        "unsupported_image_provider_profile",
        "image_provider_needs_review",
    ].includes(reason || "");
}
