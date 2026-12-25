import { backgroundIntent } from "@/lib/ecommerce-rules";
import { resolveEcommerceRoleCandidates } from "@/lib/server/ecommerce-model-routing";
import { resolveConfiguredModelPointCost } from "@/lib/model-point-cost";
import { selectCurrentSceneBaseline } from "@/lib/server/agent-run-store";
import { getCreativeConversation } from "@/lib/server/creative-runtime-store";
import { seriesViews, seriesPrompt } from "@/lib/ecommerce-tools";
import { after, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/session";
import { getAuthSettings } from "@/lib/auth/store";
import { CreativeRuntimeInputError, normalizeCreativeRunRequest, normalizeCreativeSurface } from "@/lib/creative-runtime-contract";
import { readJsonBody } from "@/lib/auth/request";
import { checkRateLimit } from "@/lib/server/security";
import { withGenerationConcurrencyLimit } from "@/lib/server/generation-task-store";
import { createAgentRun, getAgentRunByClientRequestId, listAgentRuns } from "@/lib/server/agent-run-store";
import { CreativeStoreConflict } from "@/lib/server/creative-runtime-store";
import { resolveInternalOrigin } from "@/lib/server/internal-origin";
import { runGenerationTaskRecoveryBatch } from "@/lib/server/generation-task-recovery-service";
import { publicAgentRunForRequest } from "@/lib/server/agent-run-public-selection";

export const maxDuration = 2400;

export async function GET(request: Request) {
    const user = await getCurrentUser(request);
    if (!user) return NextResponse.json({ code: 401, data: null, msg: "请先登录" }, { status: 401 });
    const url = new URL(request.url);
    const surface = normalizeCreativeSurface(url.searchParams.get("surface") ?? "chat");
    if (!surface || url.searchParams.get("projectId")?.trim()) return NextResponse.json({ code: 400, data: null, msg: "创作入口不正确" }, { status: 400 });
    const conversationId = url.searchParams.get("conversationId")?.trim() || "";
    const requestId = url.searchParams.get("seriesRequest");
    if (requestId?.startsWith("series-")) {
        const run = await getAgentRunByClientRequestId(user.id, requestId);
        return NextResponse.json({ code: 0, data: run && run.conversationId === conversationId ? { id: run.id, status: run.status } : null, msg: "OK" });
    }
    const baseline = url.searchParams.get("baseline");
    if (baseline) {
        const conversation = await getCreativeConversation(conversationId, user.id);
        if (conversation?.status !== "active" || !(await selectCurrentSceneBaseline(conversationId, baseline, user.id))) return NextResponse.json({ code: 404, msg: "基准图已失效或不可用，请重新选择" }, { status: 404 });
        if (url.searchParams.get("room") === "1") return NextResponse.json({ code: 0, data: { available: true }, msg: "OK" });
        const settings = await getAuthSettings();
        const model = url.searchParams.get("model");
        const image = resolveEcommerceRoleCandidates(model ? { ...settings, ecommerceModelRoles: { image_generation: [model] } } : settings, "image_generation", "image")[0];
        const roles = [image, resolveEcommerceRoleCandidates(settings, "vision_analysis", "text")[0], resolveEcommerceRoleCandidates(settings, "edit_planning", "text")[0]];
        if (settings.ecommerceVisualQualityCheckEnabled) roles.push(resolveEcommerceRoleCandidates(settings, "quality_check", "text")[0]);
        if (!settings.ecommerceGenerationEnabled || roles.some((r) => !r)) return NextResponse.json({ code: 400, msg: "电商模型不可用，请检查配置" }, { status: 400 });
        const unit = roles.reduce((sum, r) => sum + resolveConfiguredModelPointCost(settings.modelPointCosts, r.logicalModelId, settings.logicalModels), 0);
        return NextResponse.json({ code: 0, data: { unit: Number(unit.toFixed(2)), balance: user.pointsBalance, model: image.logicalModelId }, msg: "OK" });
    }
    const activeOnly = url.searchParams.get("status") === "active";
    const requestedLimit = Number(url.searchParams.get("limit"));
    const limit = Number.isSafeInteger(requestedLimit) && requestedLimit > 0 ? Math.min(50, requestedLimit) : 50;
    const runs = await Promise.all(
        (
            await listAgentRuns({
                userId: user.id,
                conversationId,
                surface,
                statuses: activeOnly ? ["planning", "running", "paused"] : undefined,
                limit,
            })
        ).map((run) => publicAgentRunForRequest(run, request)),
    );
    return NextResponse.json({ code: 0, data: { runs }, msg: "OK" });
}

export async function POST(request: Request) {
    const user = await getCurrentUser(request);
    if (!user) return NextResponse.json({ code: 401, data: null, msg: "请先登录" }, { status: 401 });
    try {
        const input = normalizeCreativeRunRequest(await readJsonBody<unknown>(request));
        const existing = await getAgentRunByClientRequestId(user.id, input.clientRequestId);
        if (existing) return NextResponse.json({ code: 0, data: { run: await publicAgentRunForRequest(existing, request), created: false }, msg: "Agent 任务已存在" });
        if (input.surface === "chat" && (!input.preferences || input.preferences.mode === "image")) {
            const intent = backgroundIntent(input.prompt);
            if (intent.studio && intent.keep) throw new CreativeRuntimeInputError("请选择纯白背景或保留原房间，不能同时使用两种背景");
        }
        if (
            input.clientRequestId.startsWith("series-") &&
            (input.surface !== "chat" ||
                input.skillIds.some((id) => id !== "ecommerce-image") ||
                input.preferences?.mode !== "image" ||
                input.modelIds.length !== 1 ||
                input.assetIds.length !== 1 ||
                input.preferences?.image?.count !== 1 ||
                !seriesViews.some((view) => seriesPrompt(view) === input.prompt) ||
                !(await selectCurrentSceneBaseline(input.conversationId || "", input.assetIds[0], user.id)))
        )
            throw new CreativeRuntimeInputError("系列图选择无效，请重新核对基准和模型");
        const rate = await checkRateLimit(`agent-run:${user.id}`, { maxRequests: 10, windowMs: 60 * 1000 });
        if (!rate.allowed) return NextResponse.json({ code: 429, data: null, msg: "Agent 请求过于频繁，请稍后重试" }, { status: 429 });
        const settings = await getAuthSettings();
        const response = await withGenerationConcurrencyLimit(
            user.id,
            "agent",
            10 * 60 * 1000,
            settings.generationConcurrency.agent,
            async () => {
                const created = await createAgentRun(user.id, input, settings.ecommerceRules);
                if (created.created) {
                    const origin = resolveInternalOrigin(new URL(request.url).origin);
                    after(() => runGenerationTaskRecoveryBatch({ origin, cookie: request.headers.get("cookie") || "", limit: 1, taskIds: [created.run.id] }));
                }
                return NextResponse.json({ code: 0, data: { run: await publicAgentRunForRequest(created.run, request), conversation: created.conversation, created: created.created }, msg: created.created ? "Agent 任务已创建" : "Agent 任务已存在" });
            },
            undefined,
            input.clientRequestId,
        );
        return response || NextResponse.json({ code: 429, data: null, msg: `当前最多同时运行 ${settings.generationConcurrency.agent} 个 Agent 任务` }, { status: 429 });
    } catch (error) {
        if (error instanceof CreativeRuntimeInputError || error instanceof CreativeStoreConflict) return NextResponse.json({ code: error.status, data: null, msg: error.message }, { status: error.status });
        throw error;
    }
}
