"use client";

import { useState } from "react";
import { getAdminGenerationLog } from "@/services/api/admin-generation-logs";

import { Button, Checkbox, Popconfirm, Tag } from "antd";
import { Eye, Film, Image as ImageIcon, ListChecks, ScanSearch, ShieldCheck, Trash2 } from "lucide-react";

import { browserReadableMediaUrl } from "@/lib/browser-media-url";
import { AdminAccountId } from "@/components/admin/admin-user-identity";
import { GenerationLogMediaResult, generationLogAssetAccessUrl } from "./admin-generation-log-media";
import { GenerationLogEvaluationSection } from "./admin-generation-log-evaluation";
import { imagePreviewUrl } from "@/lib/media-image-url";
import type { StoredGenerationLog } from "@/lib/server/generation-log-store";
import type { EcommerceGenerationTrace, EcommerceGenerationTraceStage } from "@/lib/server/ecommerce-generation-trace";
import { generationLogEnhancementReasonLabels, generationLogEnhancementStageLabels, type GenerationLogAsset } from "@/lib/server/generation-log-types";
import type { GenerationLogReferenceSnapshot, GenerationLogSlotSnapshot } from "@/lib/generation-log-snapshot";

export function GenerationLogAssetPreview({ log }: { log: StoredGenerationLog }) {
    const asset = log.assets[0];
    const assetUrl = asset ? generationLogAssetAccessUrl(asset) : "";
    if (!assetUrl) {
        return (
            <div className="flex size-12 items-center justify-center rounded-lg border border-stone-200 bg-stone-100 text-stone-400 dark:border-stone-800 dark:bg-stone-900">
                {log.kind === "video" ? <Film className="size-4" /> : <ImageIcon className="size-4" />}
            </div>
        );
    }
    if (asset.type === "video") {
        return <video className="size-12 rounded-lg border border-stone-200 bg-stone-100 object-cover dark:border-stone-800 dark:bg-stone-900" src={assetUrl} muted playsInline preload="metadata" />;
    }
    return <img className="size-12 rounded-lg border border-stone-200 bg-stone-100 object-cover dark:border-stone-800 dark:bg-stone-900" src={imagePreviewUrl(assetUrl, 256)} alt="" loading="lazy" referrerPolicy="no-referrer" />;
}

export function GenerationLogMobileCard({ log, selected, onSelectedChange, onView, onDelete }: { log: StoredGenerationLog; selected: boolean; onSelectedChange: (checked: boolean) => void; onView: () => void; onDelete: () => void }) {
    return (
        <div className="rounded-lg border border-stone-200 bg-white p-3 dark:border-stone-800 dark:bg-stone-950">
            <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] gap-3">
                <Checkbox checked={selected} onChange={(event) => onSelectedChange(event.target.checked)} />
                <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                        <Tag className="m-0" color={log.kind === "video" ? "purple" : "blue"}>
                            {generationKindLabel(log.kind)}
                        </Tag>
                        <span className={generationStatusClass(generationLogDisplayStatus(log))}>{generationStatusLabel(generationLogDisplayStatus(log))}</span>
                        <span className="text-xs text-stone-500">{generationSourceLabel(log.source)}</span>
                    </div>
                    <div className="mt-2 truncate text-sm font-semibold text-stone-950 dark:text-stone-100">{log.title}</div>
                    <div className="mt-1 line-clamp-2 text-xs leading-5 text-stone-500 dark:text-stone-400">{log.prompt || log.summary}</div>
                    <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-stone-500 dark:text-stone-400">
                        <span>{formatAdminLogTime(log.createdAt)}</span>
                        <span>{log.displayName || log.username}</span>
                        <AdminAccountId accountId={log.accountId} />
                        <span>{formatAdminLogDuration(log.durationMs)}</span>
                    </div>
                </div>
                <GenerationLogAssetPreview log={log} />
            </div>
            <div className="mt-3 flex justify-end gap-2">
                <Button size="small" icon={<Eye className="size-3.5" />} onClick={onView}>
                    详情
                </Button>
                <Popconfirm title="删除这条生成日志？" okText="删除" cancelText="取消" onConfirm={onDelete}>
                    <Button size="small" danger icon={<Trash2 className="size-3.5" />}>
                        删除
                    </Button>
                </Popconfirm>
            </div>
        </div>
    );
}

export function GenerationLogDetail({ log: initialLog, canManage = false }: { log: StoredGenerationLog; canManage?: boolean }) {
    const [refreshed, setRefreshed] = useState<{ source: StoredGenerationLog; log: StoredGenerationLog }>();
    const log = refreshed?.source === initialLog ? refreshed.log : initialLog;
    const [refreshing, setRefreshing] = useState(false);
    const [refreshVersion, setRefreshVersion] = useState(0);
    const [refreshError, setRefreshError] = useState("");
    async function refresh() {
        setRefreshing(true);
        setRefreshError("");
        try {
            setRefreshed({ source: initialLog, log: await getAdminGenerationLog(log.id) });
            setRefreshVersion((value) => value + 1);
        } catch (error) {
            setRefreshError(error instanceof Error ? error.message : "刷新详情失败");
        } finally {
            setRefreshing(false);
        }
    }
    const snapshot = log.requestSnapshot;
    const preGeneration = snapshot?.run?.recordType === "pre-generation";
    const executionPrompts = [...new Map(snapshot?.slots.filter((slot) => slot.prompt).map((slot) => [slot.taskId || slot.id, slot]) || []).values()];
    return (
        <div className="space-y-4">
            <div className="flex justify-end">
                <Button size="small" loading={refreshing} onClick={() => void refresh()}>
                    刷新详情
                </Button>
            </div>
            {refreshError ? (
                <div role="alert" className="text-sm text-red-600 dark:text-red-300">
                    {refreshError}
                </div>
            ) : null}
            <section>
                <div className="mb-1 text-sm font-semibold text-stone-950 dark:text-stone-100">用户原话</div>
                <div className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-lg border border-stone-200 bg-stone-50 p-3 text-sm leading-6 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-200">
                    {snapshot?.userPrompt || "原始需求未记录"}
                </div>
                {snapshot?.run ? (
                    <details className="mt-2 space-y-1 break-all text-xs text-stone-500 dark:text-stone-400">
                        <summary className="cursor-pointer">请求关联信息</summary>
                        <div>Run：{snapshot.run.id}</div>
                        <div>原消息：{snapshot.run.inputMessageId}</div>
                        {snapshot.run.childTaskIds.length ? <div>关联任务：{snapshot.run.childTaskIds.join("、")}</div> : null}
                    </details>
                ) : null}
            </section>
            <div className="grid gap-3 sm:grid-cols-2">
                <InfoBox label="用户" value={`${log.displayName || log.username} / ${log.username || "-"}${log.accountId ? ` / ID：${log.accountId}` : ""}`} />
                <InfoBox label="入口" value={generationSourceLabel(log.source)} />
                <InfoBox label="类型" value={generationKindLabel(log.kind)} />
                <InfoBox label="状态" value={generationStatusLabel(generationLogDisplayStatus(log))} />
                <InfoBox label="时间" value={formatAdminLogTime(log.createdAt)} />
                <InfoBox label="请求总耗时" value={measuredDuration(snapshot?.run?.timings?.requestAcceptedAt, snapshot?.run?.timings?.runCompletedAt)} />
                <InfoBox label="模型" value={formatGenerationLogModel(log.model)} />
                <InfoBox label="数量" value={preGeneration ? "前置流程记录" : `成功 ${log.successCount} / 失败 ${log.failCount} / 共 ${log.count}`} />
            </div>
            {snapshot?.references.length ? <GenerationLogReferences references={snapshot.references} /> : null}
            <GenerationLogOutcomeSummary log={log} />
            {preGeneration ? (
                <div className="rounded-lg border border-stone-200 bg-stone-50 p-3 text-sm dark:border-stone-800 dark:bg-stone-900">
                    <div>{snapshot.run?.reason}</div>
                    <div className="mt-1 text-stone-500 dark:text-stone-400">{snapshot.run?.childTaskIds.length ? "前置流程已继续，后续生图见关联任务的调用记录。" : "尚未创建生图任务"}</div>
                </div>
            ) : null}
            <GenerationLogRequestTimings log={log} />
            {log.ecommerceTrace ? <EcommerceGenerationTraceSection trace={log.ecommerceTrace} /> : null}
            {!preGeneration ? <GenerationLogResultSection log={log} /> : null}
            <GenerationLogEvaluationSection
                canCompare={log.kind === "image" && log.status === "success" && log.assets.length > 0 && Boolean(log.requestSnapshot?.userPrompt)}
                key={log.id}
                logId={log.id}
                canManage={canManage}
                refreshVersion={refreshVersion}
            />
            {snapshot?.slots.some((slot) => slot.attempts?.length) ? (
                <details>
                    <summary className="cursor-pointer text-sm font-semibold">渠道尝试与计费</summary>
                    <GenerationLogAttempts slots={snapshot.slots} />
                </details>
            ) : null}
            {!preGeneration ? (
                <details>
                    <summary className="mb-1 cursor-pointer text-sm font-semibold text-stone-950 dark:text-stone-100">{log.kind === "video" ? "实际视频提示词" : "实际生图提示词"}</summary>
                    {executionPrompts.length ? (
                        executionPrompts.map((slot) => (
                            <div key={slot.taskId || slot.id} className="mb-2">
                                <div className="mb-1 break-all text-xs text-stone-500 dark:text-stone-400">
                                    {slot.taskModel || log.model} · {slot.taskId || slot.id}
                                </div>
                                <div className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-lg border border-stone-200 bg-stone-50 p-3 text-sm leading-6 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-200">
                                    {slot.prompt}
                                </div>
                            </div>
                        ))
                    ) : (
                        <div className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-lg border border-stone-200 bg-stone-50 p-3 text-sm leading-6 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-200">{log.prompt || "-"}</div>
                    )}
                </details>
            ) : null}
            {log.error ? (
                <div>
                    <div className="mb-1 text-sm font-semibold text-red-600 dark:text-red-300">错误信息</div>
                    <div className="whitespace-pre-wrap rounded-lg border border-red-200 bg-red-50 p-3 text-sm leading-6 text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">{log.error}</div>
                </div>
            ) : null}
        </div>
    );
}

function traceOutput(stage?: EcommerceGenerationTraceStage): Record<string, unknown> {
    return stage?.output && typeof stage.output === "object" && !Array.isArray(stage.output) ? stage.output : {};
}

function technicalStatus(log: StoredGenerationLog) {
    const output = traceOutput(log.ecommerceTrace?.stages.find((stage) => stage.key === "image_generation"));
    const check = output.technicalCheck;
    return check && typeof check === "object" && "status" in check ? String(check.status) : "unknown";
}

function GenerationLogOutcomeSummary({ log }: { log: StoredGenerationLog }) {
    const technical = technicalStatus(log);
    const visual = log.ecommerceTrace?.stages.find((stage) => stage.key === "quality_check");
    return (
        <section className="grid gap-3 rounded-lg border border-stone-200 p-3 dark:border-stone-800 sm:grid-cols-3" aria-label="交付与评价摘要">
            <InfoBox label="交付" value={`${generationStatusLabel(generationLogDisplayStatus(log))} · 已保存 ${log.assets.length} 项产物`} />
            <InfoBox label="技术检查" value={technical === "passed" ? "通过" : technical === "blocked" ? "未通过" : "未知，未取得检查记录"} />
            <InfoBox label="视觉评价" value={!visual || visual.status === "not_run" ? "未执行" : traceStatusLabel(visual.status)} />
            <p className="text-xs text-stone-500 dark:text-stone-400 sm:col-span-3">交付、技术检查与视觉评价分别记录；用户满意程度以独立反馈为准。</p>
        </section>
    );
}

function measuredDuration(start?: number, end?: number) {
    if (start === undefined || end === undefined || end < start) return "未知（缺少完整时间记录）";
    return end === start ? "0ms" : formatAdminLogDuration(end - start);
}

function GenerationLogRequestTimings({ log }: { log: StoredGenerationLog }) {
    const timing = log.requestSnapshot?.run?.timings;
    const stages = log.ecommerceTrace?.stages;
    const vision = stages?.find((item) => item.key === "visual_analysis");
    const planning = stages?.find((item) => item.key === "edit_planning");
    const image = stages?.find((item) => item.key === "image_generation");
    const facts = traceOutput(vision);
    const duration = (ms: unknown) => (typeof ms === "number" && ms >= 0 ? measuredDuration(0, ms) : "未知");
    const milestones = timing
        ? ([
              ["接收请求", timing.requestAcceptedAt],
              ["开始规划", timing.planningStartedAt],
              ["规划首字节", timing.plannerFirstByteAt],
              ["规划完成", timing.planningCompletedAt],
              ["首个任务提交", timing.firstTaskSubmittedAt],
              ["首个结果就绪", timing.firstResultReadyAt],
              ["全部结果就绪", timing.allResultsReadyAt],
              ["视觉复核结束", timing.reviewCompletedAt],
              ["请求结束", timing.runCompletedAt],
          ] as const)
        : [];
    return (
        <section className="space-y-2">
            <h3 className="text-sm font-semibold">请求时间线</h3>
            <div className="text-xs">规划耗时：{measuredDuration(timing?.planningStartedAt, timing?.planningCompletedAt)}</div>
            <div className="text-xs text-stone-500 dark:text-stone-400">请求总耗时从接收请求到 Run 结束；生成及增强分别记录，未结束或缺失时间保持未知。</div>
            {vision && (
                <div className="grid grid-cols-2 gap-1 text-xs">
                    <span>首次排队 {duration(facts.queueMs)}</span>
                    <span>视觉分析 {measuredDuration(vision.startedAt, vision.completedAt)}</span>
                    <span>复核等待 {duration(facts.reviewWaitMs)}</span>
                    <span>恢复排队 {duration(facts.resumeQueueMs)}</span>
                    <span>编辑规划 {measuredDuration(planning?.startedAt, planning?.completedAt)}</span>
                    <span>提示词编译 {duration(facts.compileMs)}</span>
                    <span>前置总计（含等待） {measuredDuration(timing?.requestAcceptedAt, image?.startedAt)}</span>
                    <span>图片生成 {measuredDuration(image?.startedAt, image?.completedAt)}</span>
                    {typeof facts.sceneAlias === "string" && typeof facts.productAlias === "string" && (
                        <span>
                            场景取{facts.sceneAlias}，商品取{facts.productAlias}
                        </span>
                    )}
                </div>
            )}
            {timing ? (
                <details>
                    <summary className="cursor-pointer text-xs">查看实际时间点</summary>
                    <dl className="mt-2 grid gap-1 text-xs sm:grid-cols-2">
                        {milestones.map(([label, at]) => (
                            <div key={label}>
                                <dt className="inline">{label}：</dt>
                                <dd className="inline">{at === undefined ? "未知" : formatTraceTime(at)}</dd>
                            </div>
                        ))}
                    </dl>
                </details>
            ) : (
                <div className="text-xs text-stone-500 dark:text-stone-400">此记录没有请求级时间数据。</div>
            )}
        </section>
    );
}

function GenerationLogReferences({ references }: { references: GenerationLogReferenceSnapshot[] }) {
    const purposeLabels: Record<string, string> = { edit_target: "编辑目标", product_identity: "商品身份", style: "风格参考", lighting: "光线参考", composition: "构图参考", structure: "商品结构", opening_state: "开合状态", camera_angle: "拍摄角度" };
    return (
        <section>
            <div className="mb-2 text-sm font-semibold text-stone-950 dark:text-stone-100">参考素材与用途</div>
            <div className="space-y-2">
                {references.map((reference) => {
                    const url = browserReadableMediaUrl(reference.serverUrl || reference.url || reference.remoteUrl || "");
                    return (
                        <div key={reference.id} className="flex min-w-0 items-start gap-3 rounded-lg border border-stone-200 p-3 dark:border-stone-800">
                            {url ? (
                                <a href={url} target="_blank" rel="noreferrer" className="shrink-0" aria-label={`查看参考素材 ${reference.name}`}>
                                    {reference.kind === "image" ? <img src={imagePreviewUrl(url, 256)} alt={reference.name} className="h-20 w-24 rounded object-contain" loading="lazy" /> : <span>查看{reference.kind === "video" ? "视频" : "音频"}</span>}
                                </a>
                            ) : null}
                            <div className="min-w-0 space-y-1 break-all text-xs text-stone-500 dark:text-stone-400">
                                <div className="text-sm font-medium text-stone-900 dark:text-stone-100">
                                    {reference.alias || "附加参考"} · {reference.name}
                                </div>
                                <div>
                                    {reference.purposes?.map((purpose) => purposeLabels[purpose] || purpose).join("、") || "用途未记录"}
                                    {reference.providerIndex !== undefined ? ` · 上游第 ${reference.providerIndex + 1} 张` : ""}
                                </div>
                                <div>素材：{reference.id}</div>
                                {reference.submittedUrl ? (
                                    <a href={browserReadableMediaUrl(reference.submittedUrl)} target="_blank" rel="noreferrer">
                                        查看实际提交的输入副本
                                    </a>
                                ) : null}
                                {reference.sourceRunId ? <div>来源 Run：{reference.sourceRunId}</div> : null}
                                {reference.parentAssetId ? <div>父素材：{reference.parentAssetId}</div> : null}
                                {reference.assetVersion || reference.sha256 ? (
                                    <details>
                                        <summary className="cursor-pointer">素材版本与校验</summary>
                                        {reference.assetVersion ? <div>版本：{reference.assetVersion}</div> : null}
                                        {reference.sha256 ? <div>SHA256：{reference.sha256}</div> : null}
                                    </details>
                                ) : null}
                            </div>
                        </div>
                    );
                })}
            </div>
        </section>
    );
}

function ImageChannelDetails({ data }: { data: NonNullable<import("@/lib/generation-log-snapshot").GenerationLogAttemptSnapshot["channelEvidence"]> }) {
    const missing = "未回传";
    const mismatch = new Set([data.requestModel, data.responseModel, data.imageModel].filter(Boolean)).size > 1;
    return (
        <div>
            <div>
                请求模型 {data.requestModel || missing} · 顶层 {data.responseModel || missing} · 单图 {data.imageModel || missing}
                {mismatch ? " · 模型待核对" : ""}
            </div>
            <div>
                质量（请求 → 返回） {data.requestQuality || missing} → {data.responseQuality || missing}
            </div>
            <div>
                尺寸（请求 → 原生 → 存储） {data.requestSize || missing} → {data.nativeSize || missing} → {data.storedSize || missing}
            </div>
        </div>
    );
}
function GenerationLogAttempts({ slots }: { slots: GenerationLogSlotSnapshot[] }) {
    return (
        <section>
            <div className="mb-2 text-sm font-semibold text-stone-950 dark:text-stone-100">渠道尝试</div>
            <div className="space-y-2">
                {slots.map((slot) => {
                    if (!slot.attempts?.length) return null;
                    return (
                        <div key={slot.id} className="space-y-2 rounded-lg border border-stone-200 p-3 text-xs dark:border-stone-800">
                            <div className="break-all text-stone-500 dark:text-stone-400">
                                任务：{slot.taskId || slot.id}
                                {slot.upstreamTaskId ? ` · 上游任务：${slot.upstreamTaskId}` : ""}
                            </div>
                            {slot.attempts.map((attempt) => (
                                <div key={attempt.attemptNo} className="space-y-1 break-all">
                                    <div className="font-medium">
                                        第 {attempt.attemptNo} 次尝试 · {attempt.model} · {attempt.status === "succeeded" ? "成功" : attempt.status === "failed" ? "失败" : "执行中"}
                                    </div>
                                    {attempt.channelEvidence && <ImageChannelDetails data={attempt.channelEvidence} />} {attempt.channelId ? <div>渠道：{attempt.channelId}</div> : null}
                                    <div>
                                        {formatTraceTime(attempt.startedAt)}
                                        {attempt.completedAt !== undefined ? ` → ${formatTraceTime(attempt.completedAt)} · ${formatAdminLogDuration(attempt.completedAt - attempt.startedAt)}` : ""}
                                    </div>
                                    {attempt.pointsCost !== undefined ? (
                                        <div>
                                            {attempt.pointsCost} 积分{attempt.pointsRecordId ? ` · 消费流水：${attempt.pointsRecordId}` : ""}
                                        </div>
                                    ) : null}
                                    {attempt.error ? <div className="whitespace-pre-wrap text-red-600 dark:text-red-300">{attempt.error}</div> : null}
                                </div>
                            ))}
                            {slot.billing ? (
                                <div>
                                    计费状态：{slot.billing.refunded ? "已退款" : "未退款"} · {slot.billing.pointsCost} 积分{slot.billing.pointsRecordId ? ` · 流水：${slot.billing.pointsRecordId}` : ""}
                                </div>
                            ) : null}
                        </div>
                    );
                })}
            </div>
        </section>
    );
}

export function generationLogDisplayStatus(log: StoredGenerationLog) {
    if (log.requestSnapshot?.run?.recordType === "pre-generation") return log.requestSnapshot.run.status;
    return log.status === "pending" && log.requestSnapshot?.slots.some((slot) => slot.executionPhase === "needs_review") ? "needs_review" : log.status;
}

function EcommerceGenerationTraceSection({ trace }: { trace: EcommerceGenerationTrace }) {
    return (
        <section>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-semibold text-stone-950 dark:text-stone-100">电商执行流水</div>
                <Tag className="m-0" color={trace.finalStatus === "passed" ? "success" : trace.finalStatus === "needs_adjustment" ? "warning" : "error"}>
                    {traceStatusLabel(trace.finalStatus)}
                </Tag>
            </div>
            <div className="mb-3 grid gap-x-4 gap-y-1 text-xs text-stone-500 dark:text-stone-400 sm:grid-cols-2">
                <span className="min-w-0 break-all">Run：{trace.runId}</span>
                <span className="min-w-0 break-all">图片任务：{trace.imageTaskIds.join("、") || "-"}</span>
            </div>
            <div className="divide-y divide-stone-200 border-y border-stone-200 dark:divide-stone-800 dark:border-stone-800">
                {trace.stages.map((stage) => (
                    <TraceStage key={stage.key} stage={stage} />
                ))}
            </div>
        </section>
    );
}

function TraceStage({ stage }: { stage: EcommerceGenerationTraceStage }) {
    const Icon = stage.key === "visual_analysis" ? ScanSearch : stage.key === "edit_planning" ? ListChecks : stage.key === "image_generation" ? ImageIcon : ShieldCheck;
    const model = [stage.model?.logicalModelId, stage.model?.upstreamModel].filter(Boolean).join(" → ") || "未执行";
    return (
        <div className="py-3">
            <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                <div className="flex min-w-0 items-start gap-2.5">
                    <Icon className="mt-0.5 size-4 shrink-0 text-stone-500 dark:text-stone-400" />
                    <div className="min-w-0">
                        <div className="text-sm font-medium text-stone-900 dark:text-stone-100">{traceStageLabel(stage.key)}</div>
                        <div className="mt-1 whitespace-pre-wrap text-xs text-stone-600 dark:text-stone-300">{traceStageSummary(stage)}</div>
                        <div className="mt-1 break-all text-xs text-stone-500 dark:text-stone-400">{model}</div>
                        {stage.model?.channelId ? <div className="mt-0.5 break-all text-xs text-stone-400 dark:text-stone-500">渠道：{stage.model.channelId}</div> : null}
                    </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                    {stage.completedAt !== undefined ? <span className="text-xs tabular-nums text-stone-400">{formatTraceTime(stage.completedAt)}</span> : null}
                    <Tag className="m-0" color={traceStatusTone(stage.status)}>
                        {traceStatusLabel(stage.status)}
                    </Tag>
                </div>
            </div>
            <div className="mt-2 pl-6 text-xs text-stone-500 dark:text-stone-400">
                开始：{stage.startedAt === undefined ? "未知" : formatTraceTime(stage.startedAt)} · 结束：{stage.completedAt === undefined ? "未知" : formatTraceTime(stage.completedAt)} · 耗时：{measuredDuration(stage.startedAt, stage.completedAt)}
            </div>
            {stage.attempts?.map((attempt, index) => (
                <div key={index} className="mt-1 pl-6 text-xs tabular-nums text-stone-500 dark:text-stone-400">
                    第 {index + 1} 次 · {attempt.variant === "repair" ? "结构修复" : attempt.variant} · {formatTraceTime(attempt.startedAt)} – {formatTraceTime(attempt.completedAt)} · {measuredDuration(attempt.startedAt, attempt.completedAt)} ·{" "}
                    {{ success: "成功", failed: "失败", http: "接口错误", transport: "传输错误", "invalid-structure": "结构校验失败", "request-budget": "请求超限" }[attempt.outcome]}
                </div>
            ))}
            <details className="mt-2 pl-6">
                <summary className="cursor-pointer select-none text-xs font-medium text-stone-600 dark:text-stone-300">结构化输出</summary>
                <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-all border-l-2 border-stone-200 bg-stone-50 px-3 py-2 text-xs leading-5 text-stone-700 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200">
                    {JSON.stringify(stage.output, null, 2)}
                </pre>
            </details>
        </div>
    );
}

function traceStageSummary(stage: EcommerceGenerationTraceStage) {
    const output = traceOutput(stage);
    if (stage.key === "quality_check")
        return stage.status === "not_run" ? (output.policy === "disabled" ? "本轮未开启视觉评价，结果按技术检查交付。" : "本轮尚未执行视觉评价，不能据此判断画面效果。") : "这是模型对画面的评价，具体结论和依据见结构化输出；不代表用户反馈。";
    if (stage.status === "not_run") return "本轮未执行此阶段。";
    if (stage.key === "visual_analysis" && typeof output.analyzedImages === "number" && typeof output.reusedProducts === "number")
        return `本轮分析 ${output.analyzedImages} 张，复用 ${output.reusedProducts} 张商品图。${typeof output.reuseReason === "string" ? output.reuseReason : ""}`;
    if (stage.key === "visual_analysis") return stage.status === "failed" ? "参考图分析失败，详细原因保留在原始证据中。" : `分析参考图的主体、用途与可编辑范围${Array.isArray(output.references) ? `，记录 ${output.references.length} 项参考分析` : ""}。`;
    if (stage.key === "edit_planning")
        return `将用户需求与参考用途转为编辑方案${typeof output.operation === "string" ? `：${({ product_to_scene: "商品入景", local_edit: "局部修改", scene_edit: "场景修改" } as Record<string, string>)[output.operation] || output.operation}` : ""}。`;
    return stage.status === "completed" ? "上游生成与结果保存阶段已结束；技术检查和交付产物分别列出。" : `图片任务${traceStatusLabel(stage.status)}，以渠道尝试和实际产物为准。`;
}

function traceStageLabel(key: EcommerceGenerationTraceStage["key"]) {
    if (key === "visual_analysis") return "视觉分析";
    if (key === "edit_planning") return "编辑规划";
    if (key === "image_generation") return "图片生成";
    return "结果验收";
}

function traceStatusLabel(status: string) {
    if (status === "completed") return "已完成";
    if (status === "passed") return "通过";
    if (status === "needs_adjustment") return "待调整";
    if (status === "blocked" || status === "needs_review") return "待复核";
    if (status === "unavailable") return "不可用";
    if (status === "failed") return "失败";
    if (status === "not_run") return "未执行";
    return status || "-";
}

function traceStatusTone(status: string) {
    if (status === "completed" || status === "passed") return "success";
    if (status === "needs_adjustment") return "warning";
    if (status === "not_run") return "default";
    return "error";
}

function formatTraceTime(value: number) {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toLocaleString("zh-CN", { hour12: false }) : "-";
}

function GenerationLogResultSection({ log }: { log: StoredGenerationLog }) {
    const assets = (log.assets || []).filter((asset) => Boolean(generationLogAssetAccessUrl(asset)));
    if (!assets.length) {
        return (
            <div className="rounded-lg border border-dashed border-stone-300 bg-stone-50 p-4 dark:border-stone-700 dark:bg-stone-900/70">
                <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-stone-950 dark:text-stone-100">
                    {log.kind === "video" ? <Film className="size-4" /> : <ImageIcon className="size-4" />}
                    生成结果
                </div>
                <div className="text-sm leading-6 text-stone-500 dark:text-stone-400">{log.status === "success" ? "这条日志没有可访问的媒体文件。" : "这条日志没有成功结果，暂无可预览的图片或视频。"}</div>
            </div>
        );
    }

    return (
        <div className="rounded-lg border border-stone-200 p-3 dark:border-stone-800">
            <div className="mb-3 flex items-center justify-between gap-3">
                <div className="text-sm font-semibold text-stone-950 dark:text-stone-100">生成结果</div>
                <Tag className="m-0" color={log.kind === "video" ? "purple" : "blue"}>
                    {assets.length} 个结果
                </Tag>
            </div>
            <div className="space-y-3">
                {assets.map((asset, index) => {
                    return (
                        <div key={asset.resultId || generationLogAssetAccessUrl(asset)} className="min-w-0 rounded-lg border border-stone-200 bg-white p-3 dark:border-stone-800 dark:bg-stone-950/60">
                            <GenerationLogMediaResult asset={asset} index={index} />
                            {asset.type === "image" ? <GenerationLogEnhancementSection asset={asset} /> : null}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

function GenerationLogEnhancementSection({ asset }: { asset: GenerationLogAsset }) {
    const enhancement = asset.enhancement;
    const skip = asset.enhancementSkip;
    const status = enhancement?.status || skip?.status;
    const native = enhancement?.native || asset.nativeSource || asset;
    const reason = enhancement?.reason || skip?.reason;
    const noEncoding =
        enhancement?.status === "succeeded" &&
        enhancement.ai &&
        enhancement.enhanced &&
        formatEnhancementSize(enhancement.ai) !== "未取得" &&
        enhancement.ai.width === enhancement.target.width &&
        enhancement.ai.height === enhancement.target.height &&
        enhancement.ai.width === enhancement.enhanced.width &&
        enhancement.ai.height === enhancement.enhanced.height;
    return (
        <section className="mt-3 space-y-3" data-testid="generation-log-enhancement" data-result-id={asset.resultId}>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-semibold text-stone-950 dark:text-stone-100">AI高清增强</span>
                <Tag className="m-0" color={status === "succeeded" ? "success" : status === "failed" ? "error" : status === "running" || status === "queued" ? "processing" : "default"}>
                    <span role="status">{enhancementStatusLabel(status)}</span>
                </Tag>
            </div>
            {reason ? <div className="text-xs">{enhancementReasonLabel(reason)}</div> : null}
            {enhancement ? (
                <details>
                    <summary className="cursor-pointer text-xs font-medium">增强诊断与版本</summary>
                    <div className="grid gap-2 sm:grid-cols-2">
                        <InfoBox label="原生实际尺寸" value={formatEnhancementSize(native)} />
                        <InfoBox label="完整 AI 实际尺寸" value={formatEnhancementSize(enhancement?.ai)} />
                        <InfoBox label="实际交付尺寸" value={formatEnhancementSize(enhancement?.enhanced)} />
                        {enhancement?.plannedInference ? <InfoBox label="AI 预期尺寸" value={formatEnhancementSize(enhancement.plannedInference)} /> : null}
                        {enhancement?.target ? <InfoBox label="交付目标尺寸" value={formatEnhancementSize(enhancement.target)} /> : null}
                        <InfoBox label="模型 ID" value={enhancement?.model?.id || "未取得"} />
                        <InfoBox label="引擎版本" value={enhancement?.model?.binaryVersion || "未取得"} />
                        <InfoBox label="模型版本" value={enhancement?.model?.modelVersion || "未取得"} />
                        <InfoBox label="精细增强（TTA）" value={typeof enhancement?.model?.tta === "boolean" ? (enhancement.model.tta ? "开启" : "关闭") : "未取得"} />
                        <InfoBox label="尝试" value={formatEnhancementAttempt(enhancement?.attempt)} />
                        <InfoBox label="当前阶段" value={enhancement ? enhancementStageLabel(enhancement.phase) : "未取得"} />
                        <InfoBox label="原因" value={reason ? enhancementReasonLabel(reason) : "未取得"} />
                        <InfoBox label="Worker 排队" value={formatEnhancementTiming(enhancement?.timings?.workerQueueMs)} />
                        <InfoBox label="引擎执行（含启动与写出）" value={formatEnhancementTiming(enhancement?.timings?.workerExecutionMs)} />
                        <InfoBox label="交付缩小与 PNG 编码" value={formatEnhancementTiming(enhancement?.timings?.deliveryEncodingMs, noEncoding ? "无需重新编码" : "未取得")} />
                    </div>
                    <div>
                        <div className="mb-1 text-xs font-medium text-stone-600 dark:text-stone-300">已发生阶段</div>
                        {enhancement?.events.length ? (
                            <ol className="space-y-1 text-xs leading-5" aria-label="已发生的增强阶段">
                                {enhancement.events.map((event, index) => (
                                    <li key={`${event.at}-${index}`} className="flex flex-wrap gap-x-2">
                                        <span>{enhancementStageLabel(event.stage)}</span>
                                        <span>{formatEnhancementAttempt(event.attempt)}</span>
                                        <span>{formatTraceTime(event.at)}</span>
                                        {event.reason ? <span>{enhancementReasonLabel(event.reason)}</span> : null}
                                    </li>
                                ))}
                            </ol>
                        ) : (
                            <span className="text-xs">未取得</span>
                        )}
                    </div>
                </details>
            ) : null}
        </section>
    );
}

function enhancementStatusLabel(status?: string) {
    if (status === "queued") return "排队中";
    if (status === "running") return "增强中";
    if (status === "succeeded") return "增强成功";
    if (status === "failed") return "增强失败";
    if (status === "skipped") return "已跳过";
    if (status === "cancelled") return "已取消";
    return "增强记录暂未取得";
}

function enhancementStageLabel(stage: string) {
    return Object.hasOwn(generationLogEnhancementStageLabels, stage) ? generationLogEnhancementStageLabels[stage] : "其他阶段";
}

function enhancementReasonLabel(reason: string) {
    return Object.hasOwn(generationLogEnhancementReasonLabels, reason) ? generationLogEnhancementReasonLabels[reason] : "未分类原因";
}

function formatEnhancementSize(size?: { width?: number; height?: number }) {
    return size && Number.isSafeInteger(size.width) && Number.isSafeInteger(size.height) && size.width! > 0 && size.height! > 0 ? `${size.width} × ${size.height}` : "未取得";
}

function formatEnhancementAttempt(attempt?: number) {
    return Number.isSafeInteger(attempt) && attempt! > 0 ? `第 ${attempt} 次尝试` : "未取得";
}

function formatEnhancementTiming(value?: number, fallback = "未取得") {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? `${value} ms` : fallback;
}

export function formatGenerationLogModel(model: string) {
    const value = (model || "").trim();
    if (!value) return "-";
    const separatorIndex = value.indexOf("::");
    return separatorIndex >= 0 ? value.slice(separatorIndex + 2).trim() || value : value;
}

export function formatAdminLogTime(value: string) {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return "-";
    return date.toLocaleString("zh-CN", { hour12: false });
}

export function formatAdminLogDuration(value: number) {
    if (!value) return "-";
    if (value < 1000) return `${Math.round(value)}ms`;
    return `${(value / 1000).toFixed(2)}s`;
}

export function generationKindLabel(value: string) {
    return value === "video" ? "视频" : "图片";
}

export function generationSourceLabel(value: string) {
    if (value === "agent") return "Agent 工作台";
    if (value === "canvas") return "画布";
    if (value === "drama") return "短剧";
    if (value === "video-workbench") return "视频生成";
    if (value === "image-workbench") return "图片生成";
    return "未知入口";
}

export function generationStatusLabel(value: string) {
    if (value === "needs_review") return "待复核";
    if (value === "paused") return "待确认";
    if (value === "cancelled") return "已取消";
    if (value === "planning") return "规划中";
    if (value === "running") return "处理中";
    if (value === "completed") return "已继续";
    if (value === "success") return "成功";
    if (value === "failed") return "失败";
    if (value === "pending") return "生成中";
    return value || "-";
}

export function generationStatusClass(value: string) {
    if (value === "success") return "inline-flex h-6 items-center rounded-md bg-emerald-50 px-2 text-xs font-medium text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-200 dark:ring-emerald-500/25";
    if (value === "failed") return "inline-flex h-6 items-center rounded-md bg-rose-50 px-2 text-xs font-medium text-rose-700 ring-1 ring-rose-200 dark:bg-rose-500/15 dark:text-rose-200 dark:ring-rose-500/25";
    return "inline-flex h-6 items-center rounded-md bg-sky-50 px-2 text-xs font-medium text-sky-700 ring-1 ring-sky-200 dark:bg-sky-500/15 dark:text-sky-200 dark:ring-sky-500/25";
}

function InfoBox({ label, value }: { label: string; value: string }) {
    return (
        <div className="min-w-0 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 dark:border-stone-800 dark:bg-stone-900">
            <div className="text-xs text-stone-500 dark:text-stone-400">{label}</div>
            <div className="mt-1 truncate text-sm font-medium text-stone-900 dark:text-stone-100" title={value}>
                {value}
            </div>
        </div>
    );
}
